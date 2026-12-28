import { Hono } from 'hono';
import { z } from 'zod';
import { randomId } from '../auth.ts';
import {
  computeSetSolvencyMetrics,
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeUserForClient,
} from '../db.ts';
import { AppError, enforceRateLimit, parseBody, type AppContext, type AppEnv } from '../security.ts';
import {
  getPublicPlansList,
  HOSTED_INITIAL_RESERVE_CENTS,
  HOSTED_PACK_PRICE_CENTS,
  HOSTED_TARGET_MAX_EV_PCT,
  isValidStoreSlug,
  PACK_ARTWORK_PRESETS,
  SAAS_PLANS,
  sanitizeArtworkUrl,
  sanitizeCustomDomain,
  sanitizeHexColor,
  sanitizeSlug,
} from '../plans.ts';
import { createSubscriptionCheckout, devPreviewSessionId, getStripe } from '../stripe.ts';
import { applySubscriptionToStore, verifySubscriptionSession } from '../stripe-fulfillment.ts';
import { listPokemonSets } from '../tcgplayer.ts';
import type { PlanTier, RipStore } from '../types.ts';
import { requireDevMode, requireMerchant } from './helpers.ts';

export const merchantRoutes = new Hono<AppEnv>();

const subscriptionSessionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  planTier: z.enum(['free', 'starter', 'growth', 'scale']),
  userId: z.string().min(1).optional(),
  status: z.string().optional(),
});

/** Browser return from Stripe Checkout establishes the paid subscription session. */
merchantRoutes.post('/api/merchant/subscription-session', async (c) => {
  await requireMerchant(c);
  const body = await parseBody(c, subscriptionSessionSchema);
  const config = c.get('config');
  const auth = await requireMerchant(c);
  if (body.userId && body.userId !== auth.sub) {
    throw new AppError(403, 'Subscription session belongs to a different account.', 'FORBIDDEN');
  }
  const plan = SAAS_PLANS[body.planTier];
  if (!plan) throw new AppError(400, 'Invalid plan tier.', 'INVALID_PLAN');
  if (body.sessionId.startsWith('cs_dev_')) {
    requireDevMode(c);
    return c.json({
      mode: 'preview_checkout',
      sessionId: body.sessionId,
      verified: true,
      plan,
    });
  }
  const verified = await verifySubscriptionSession(config, body.sessionId, auth.sub, body.planTier);
  if (!verified) {
    throw new AppError(402, 'Subscription payment could not be verified.', 'PAYMENT_UNVERIFIED');
  }
  return c.json({ mode: 'live_stripe', verified: true, plan });
});

merchantRoutes.get('/api/merchant/stores', async (c) => {
  const auth = await requireMerchant(c);
  const isAdmin = auth.role === 'admin';
  const payload = await readStore(c.env.DB, (store) => {
    const owned = store.stores.filter((s) => isAdmin || s.ownerId === auth.sub);
    const summaries = owned.map((s) => ({
      ...redactStoreSecrets(s),
      solvency: computeStoreSolvencyMetrics(store, s.id),
      stats: {
        totalRips: s.monthlyHistory.reduce((acc, m) => acc + m.ripsCount, 0),
        monthlyRevenueCents: s.monthlyHistory[s.monthlyHistory.length - 1]?.grossSalesCents || 0,
        activeShipments: store.shipments.filter(
          (sh) => sh.storeId === s.id && sh.status !== 'delivered'
        ).length,
      },
    }));
    const invoices = store.invoices
      .filter((inv) => isAdmin || inv.ownerId === auth.sub)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { stores: summaries, invoices, plans: getPublicPlansList() };
  });
  return c.json(payload);
});

merchantRoutes.post('/api/merchant/subscription-checkout', async (c) => {
  await enforceRateLimit(c, 'subscription_checkout', 12);
  const auth = await requireMerchant(c);
  const body = await parseBody(
    c,
    z.object({
      planTier: z.enum(['free', 'starter', 'growth', 'scale']).default('starter'),
      storeName: z.string().trim().max(60).optional(),
    })
  );
  const plan = SAAS_PLANS[body.planTier];
  if (!plan) throw new AppError(400, 'Please select a valid monthly plan.', 'INVALID_PLAN');
  const config = c.get('config');
  const user = await readStore(c.env.DB, (s) => s.users.find((u) => u.id === auth.sub));
  if (!user) throw new AppError(404, 'Merchant account not found.', 'USER_NOT_FOUND');

  if (plan.monthlyPriceCents === 0) {
    return c.json({ mode: 'free_plan', sessionId: 'free_instant', plan });
  }
  if (config.devMode && !config.stripeSecretKey) {
    const sessionId = devPreviewSessionId('subscription');
    await c.env.DB.prepare(
      `INSERT INTO dev_checkout_sessions
       (id, user_id, kind, amount_cents, purpose, group_id, plan_tier, stripe_subscription_id, used, created_at)
       VALUES (?, ?, 'subscription', ?, NULL, NULL, ?, ?, 0, ?)`
    )
      .bind(
        sessionId,
        auth.sub,
        plan.monthlyPriceCents,
        plan.id,
        `sub_dev_${randomId('')}`,
        new Date().toISOString()
      )
      .run();
    return c.json({ mode: 'preview_checkout', sessionId, plan });
  }
  if (!config.stripeSecretKey) {
    throw new AppError(503, 'Stripe subscriptions are not configured.', 'STRIPE_NOT_CONFIGURED');
  }
  const checkout = await createSubscriptionCheckout({
    config,
    userEmail: user.email,
    userId: user.id,
    planTier: plan.id,
    planName: plan.name,
    monthlyPriceCents: plan.monthlyPriceCents,
    storeName: body.storeName || 'New Rip Store',
  });
  return c.json({ ...checkout, plan });
});

/** Verify a DEV preview subscription checkout session and consume it exactly once. */
async function consumeDevSubscription(
  c: AppContext,
  sessionId: string,
  userId: string,
  planTier: PlanTier
): Promise<string> {
  requireDevMode(c);
  const updated = await c.env.DB.prepare(
    `UPDATE dev_checkout_sessions SET used = 1
     WHERE id = ? AND user_id = ? AND kind = 'subscription' AND plan_tier = ? AND used = 0`
  )
    .bind(sessionId, userId, planTier)
    .run();
  if ((updated.meta?.changes ?? 0) !== 1) {
    throw new AppError(409, 'This subscription checkout has already been used or does not match your plan.', 'SESSION_REDEEMED');
  }
  const row = await c.env.DB.prepare('SELECT stripe_subscription_id FROM dev_checkout_sessions WHERE id = ?')
    .bind(sessionId)
    .first<{ stripe_subscription_id: string }>();
  return row?.stripe_subscription_id || `sub_dev_${randomId('')}`;
}

function assertStoreOwner(c: AppContext, store: RipStore, auth: { sub: string; role: string }) {
  if (store.ownerId !== auth.sub && auth.role !== 'admin') {
    throw new AppError(403, 'Not authorized to manage this storefront.', 'FORBIDDEN');
  }
}

function redactStoreSecrets<T extends Partial<RipStore>>(s: T): T {
  const { stripeSecretKey, stripeWebhookSecret, ...rest } = s as T & {
    stripeSecretKey?: string;
    stripeWebhookSecret?: string;
  };
  void stripeSecretKey;
  void stripeWebhookSecret;
  return {
    ...(rest as T),
    hasStripeSecret: Boolean(s.stripeSecretKey),
    hasStripeWebhookSecret: Boolean(s.stripeWebhookSecret),
  } as T;
}

function redactStoreInPayload<T>(payload: T): T {
  if (payload && typeof payload === 'object' && 'store' in (payload as Record<string, unknown>)) {
    const rec = payload as Record<string, unknown>;
    if (rec.store && typeof rec.store === 'object') {
      return { ...rec, store: redactStoreSecrets(rec.store as Partial<RipStore>) } as T;
    }
  }
  return payload;
}

merchantRoutes.post('/api/merchant/stores', async (c) => {
  await enforceRateLimit(c, 'create_store', 8);
  const auth = await requireMerchant(c);
  const body = await parseBody(
    c,
    z.object({
      name: z.string().trim().min(2).max(48),
      slug: z.string().optional(),
      tagline: z.string().trim().max(120).optional(),
      planTier: z.enum(['free', 'starter', 'growth', 'scale']).default('starter'),
      subscriptionSessionId: z.string().max(200).optional(),
      accentColor: z.string().optional(),
      packArtworkUrl: z.string().optional(),
      packPriceCents: z.number().int().min(100).max(5000).default(100),
      initialReserveCents: z.number().int().min(25000).max(10_000_000).default(100000),
      customDomain: z.string().optional(),
      enabledSetIds: z.array(z.number().int().positive()).optional(),
    })
  );
  const config = c.get('config');
  const plan = SAAS_PLANS[body.planTier];
  const rawSlug = sanitizeSlug(body.slug || body.name);
  if (!isValidStoreSlug(rawSlug)) {
    throw new AppError(400, 'Store URL slug must be 3-32 lowercase letters, numbers, or hyphens.', 'INVALID_SLUG');
  }

  let subscriptionId: string;
  let stripeInvoiceId = `in_${randomId('')}`;
  if (plan.monthlyPriceCents === 0) {
    subscriptionId = `sub_free_${randomId('')}`;
  } else if (body.subscriptionSessionId?.startsWith('cs_dev_')) {
    subscriptionId = await consumeDevSubscription(c, body.subscriptionSessionId, auth.sub, plan.id);
  } else {
    if (!body.subscriptionSessionId) {
      throw new AppError(400, 'Subscription checkout confirmation is required.', 'MISSING_SESSION');
    }
    if (!body.subscriptionSessionId) {
      throw new AppError(400, 'Subscription checkout confirmation is required.', 'MISSING_SESSION');
    }
    const verified = await verifySubscriptionSession(
      config,
      body.subscriptionSessionId,
      auth.sub,
      plan.id
    );
    if (!verified) {
      throw new AppError(402, 'Monthly plan subscription payment has not been completed.', 'PAYMENT_UNVERIFIED');
    }
    subscriptionId = verified.subscriptionId;
    stripeInvoiceId = verified.stripeInvoiceId;
  }

  const isHostedAffiliate = plan.id === 'free';
  const customDomain = plan.customDomainEnabled
    ? sanitizeCustomDomain(body.customDomain)
    : '';
  const enabledSetIds = (body.enabledSetIds || [23237, 23286, 23381])
    .slice(0, plan.maxSetsPerStore);
  const accentColor = sanitizeHexColor(body.accentColor || '', '#e11d48');
  const packArtworkUrl = sanitizeArtworkUrl(body.packArtworkUrl || PACK_ARTWORK_PRESETS[0].url);
  // The $0 tier is a hosted affiliate: GrailRip owns pricing, odds, and reserve policy.
  const packPriceCents = isHostedAffiliate
    ? HOSTED_PACK_PRICE_CENTS
    : body.packPriceCents;
  const initialReserveCents = isHostedAffiliate
    ? HOSTED_INITIAL_RESERVE_CENTS
    : body.initialReserveCents;

  const created = await mutateStore(c.env.DB, (store) => {
    if (store.stores.some((s) => s.slug === rawSlug)) {
      throw new AppError(409, 'That storefront URL slug is already in use.', 'SLUG_TAKEN');
    }
    if (customDomain && store.stores.some((s) => s.customDomain === customDomain)) {
      throw new AppError(409, 'That custom domain is already mapped to another storefront.', 'DOMAIN_TAKEN');
    }
    const ownedCount = store.stores.filter((s) => s.ownerId === auth.sub).length;
    const hasScalePlan = store.stores.some(
      (s) => s.ownerId === auth.sub && s.planTier === 'scale'
    );
    const maxAllowed = plan.id === 'scale' || hasScalePlan ? SAAS_PLANS.scale.maxStores : 1;
    if (ownedCount >= maxAllowed && auth.role !== 'admin') {
      throw new AppError(403, 'Upgrade to Scale ($399/mo) to launch up to 5 storefronts.', 'PLAN_STORE_LIMIT');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const periodEnd = new Date(now.getTime() + 86400000 * 30).toISOString();
    const newStore: RipStore = {
      id: `store_${randomId('')}`,
      slug: rawSlug,
      ownerId: auth.sub,
      name: body.name,
      tagline: body.tagline || `Verified digital packs by ${body.name}.`,
      accentColor,
      packArtworkUrl,
      packPriceCents,
      enabledSetIds: enabledSetIds.length > 0 ? enabledSetIds : [23237],
      customDomain,
      status: 'live',
      planTier: plan.id,
      subscriptionStatus: 'active',
      stripeSubscriptionId: subscriptionId,
      currentPeriodEnd: periodEnd,
      liquidity: {
        treasuryReserveCents: initialReserveCents,
        safetyBufferCents: Math.round(initialReserveCents * 0.2),
        targetMaxEvCents: Math.round(
          packPriceCents *
            ((isHostedAffiliate ? HOSTED_TARGET_MAX_EV_PCT : 78) / 100)
        ),
        totalRevenueCents: Math.round(initialReserveCents * 0.5),
        totalPayoutsCents: 0,
        totalFulfillmentSpendCents: 0,
        lastUpdatedAt: nowIso,
      },
      monthlyHistory: [
        {
          month: nowIso.slice(0, 7),
          label: now.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
          grossSalesCents: 0,
          buybackAndFulfillmentCents: 0,
          netProfitCents: 0,
          ripsCount: 0,
          shipmentsCount: 0,
        },
      ],
      createdAt: nowIso,
      updatedAt: nowIso,
      stripeSecretKey: '',
      stripeWebhookSecret: '',
      stripePublishableKey: '',
      supportEmail: '',
      heroBadge: 'Verified Packs · Live Market Pricing',
      seoTitle: '',
      seoDescription: '',
      trackingGaId: '',
      trackingMetaPixelId: '',
      trackingTiktokPixelId: '',
      pages: [
        { id: `page_${randomId('')}`, storeId: '', slug: 'about', title: 'About', body: `Welcome to ${body.name}. We sell verified digital pack rips with transparent odds and real fulfillment.`, enabled: true, sortOrder: 0, createdAt: nowIso, updatedAt: nowIso },
        { id: `page_${randomId('')}`, storeId: '', slug: 'shipping', title: 'Shipping & Fulfillment', body: 'Physical pulls can be shipped after verification. Buyback is available for eligible pulls.', enabled: true, sortOrder: 1, createdAt: nowIso, updatedAt: nowIso },
      ],
      promoCodes: [],
    };
    // fix storeId on default pages
    for (const p of newStore.pages) p.storeId = newStore.id;
    store.stores.push(newStore);

    if (!store.invoices.some((i) => i.stripeInvoiceId === stripeInvoiceId)) {
      store.invoices.unshift({
        id: `inv_${randomId('')}`,
        storeId: newStore.id,
        ownerId: auth.sub,
        planTier: plan.id,
        amountCents: plan.monthlyPriceCents,
        status: 'paid',
        stripeInvoiceId,
        periodStart: nowIso,
        periodEnd,
        createdAt: nowIso,
      });
    }
    if (!store.ledger.some((l) => l.referenceId === stripeInvoiceId)) {
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: newStore.id,
        type: 'subscription_charge',
        amountCents: plan.monthlyPriceCents,
        userId: auth.sub,
        referenceId: stripeInvoiceId,
        description: `${plan.name} monthly SaaS subscription for ${newStore.name}`,
        createdAt: nowIso,
      });
    }
    return { store: newStore, solvency: computeStoreSolvencyMetrics(store, newStore.id) };
  });
  return c.json(redactStoreInPayload(created), 201);
});

merchantRoutes.get('/api/merchant/stores/:storeId/overview', async (c) => {
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const sets = await listPokemonSets(c.get('config').tcgp);
  const result = await readStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId);
    if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, ripStore, auth);

    const solvency = computeStoreSolvencyMetrics(store, ripStore.id);
    const setFinancials = sets
      .filter((s) => ripStore.enabledSetIds.length === 0 || ripStore.enabledSetIds.includes(s.groupId))
      .map((s) => ({
        name: s.name,
        abbreviation: s.abbreviation,
        ...computeSetSolvencyMetrics(store, s.groupId, ripStore.id),
      }));

    const storePulls = store.pulls.filter((p) => p.storeId === ripStore.id);
    const storeShipments = store.shipments.filter((sh) => sh.storeId === ripStore.id);
    const storeInvoices = store.invoices
      .filter((inv) => inv.storeId === ripStore.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const customerIds = new Set(storePulls.map((p) => p.userId));
    const customers = store.users
      .filter((u) => customerIds.has(u.id) || u.kycStatus === 'pending')
      .map(sanitizeUserForClient);

    return {
      store: {
        ...ripStore,
        stripeSecretKey: undefined,
        stripeWebhookSecret: undefined,
        hasStripeSecret: Boolean(ripStore.stripeSecretKey),
        hasStripeWebhookSecret: Boolean(ripStore.stripeWebhookSecret),
      },
      plan: SAAS_PLANS[ripStore.planTier],
      solvency,
      setFinancials,
      kpis: {
        totalRips: ripStore.monthlyHistory.reduce((acc, m) => acc + m.ripsCount, 0),
        totalGrossSalesCents: ripStore.monthlyHistory.reduce((acc, m) => acc + m.grossSalesCents, 0),
        totalNetProfitCents: ripStore.monthlyHistory.reduce((acc, m) => acc + m.netProfitCents, 0),
        activeShipments: storeShipments.filter((sh) => sh.status !== 'delivered').length,
        pendingKycCount: customers.filter((u) => u.kycStatus === 'pending').length,
      },
      monthlyHistory: ripStore.monthlyHistory,
      recentPulls: storePulls.slice(0, 25),
      shipments: storeShipments,
      customers,
      invoices: storeInvoices,
      allSets: sets,
    };
  });
  return c.json(redactStoreInPayload(result));
});

merchantRoutes.patch('/api/merchant/stores/:storeId', async (c) => {
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const body = await parseBody(
    c,
    z.object({
      name: z.string().trim().min(2).max(48).optional(),
      tagline: z.string().trim().max(120).optional(),
      slug: z.string().optional(),
      accentColor: z.string().optional(),
      packArtworkUrl: z.string().optional(),
      packPriceCents: z.number().int().min(100).max(5000).optional(),
      targetMaxEvPct: z.number().int().min(40).max(92).optional(),
      enabledSetIds: z.array(z.number().int().positive()).optional(),
      customDomain: z.string().optional(),
      status: z.enum(['live', 'paused']).optional(),
      supportEmail: z.string().trim().email().max(120).optional().or(z.literal('')),
      heroBadge: z.string().trim().max(60).optional(),
      seoTitle: z.string().trim().max(80).optional(),
      seoDescription: z.string().trim().max(200).optional(),
      trackingGaId: z.string().trim().max(40).optional(),
      trackingMetaPixelId: z.string().trim().max(40).optional(),
      trackingTiktokPixelId: z.string().trim().max(40).optional(),
      stripePublishableKey: z.string().trim().max(200).optional(),
      stripeSecretKey: z.string().trim().max(200).optional(),
      stripeWebhookSecret: z.string().trim().max(200).optional(),
      clearStripeSecretKey: z.boolean().optional(),
      clearStripeWebhookSecret: z.boolean().optional(),
      pages: z.array(z.object({
        id: z.string().optional(),
        slug: z.string().trim().max(48),
        title: z.string().trim().min(1).max(80),
        body: z.string().max(8000),
        enabled: z.boolean().optional(),
        sortOrder: z.number().int().min(0).max(999).optional(),
      })).max(12).optional(),
      promoCodes: z.array(z.object({
        id: z.string().optional(),
        code: z.string().trim().min(2).max(32),
        label: z.string().trim().max(60).optional(),
        discountCents: z.number().int().min(0).max(5000).optional(),
        percentOff: z.number().int().min(0).max(100).optional(),
        maxRedemptions: z.number().int().min(0).max(100000).optional(),
        active: z.boolean().optional(),
      })).max(50).optional(),
    })
  );
  const updated = await mutateStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId);
    if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, ripStore, auth);
    const plan = SAAS_PLANS[ripStore.planTier];

    if (body.name !== undefined) ripStore.name = body.name;
    if (body.tagline !== undefined) ripStore.tagline = body.tagline;
    if (body.slug !== undefined) {
      const slug = sanitizeSlug(body.slug);
      if (!isValidStoreSlug(slug)) {
        throw new AppError(400, 'URL slug must be 3-32 lowercase letters, numbers, or hyphens.', 'INVALID_SLUG');
      }
      if (store.stores.some((s) => s.id !== ripStore.id && s.slug === slug)) {
        throw new AppError(409, 'That storefront URL slug is already taken.', 'SLUG_TAKEN');
      }
      ripStore.slug = slug;
    }
    if (body.accentColor !== undefined) {
      ripStore.accentColor = sanitizeHexColor(body.accentColor, ripStore.accentColor);
    }
    if (body.packArtworkUrl !== undefined) {
      ripStore.packArtworkUrl = sanitizeArtworkUrl(body.packArtworkUrl);
    }
    if (body.packPriceCents !== undefined && plan.customPackPriceEnabled) {
      ripStore.packPriceCents = body.packPriceCents;
      ripStore.liquidity.targetMaxEvCents = Math.max(
        Math.round(body.packPriceCents * 0.4),
        Math.min(Math.round(body.packPriceCents * 0.92), Math.round(body.packPriceCents * 0.78))
      );
    }
    if (
      body.targetMaxEvPct !== undefined &&
      ripStore.planTier !== 'free'
    ) {
      ripStore.liquidity.targetMaxEvCents = Math.round(
        ripStore.packPriceCents * (body.targetMaxEvPct / 100)
      );
    }
    if (body.enabledSetIds !== undefined) {
      ripStore.enabledSetIds = body.enabledSetIds.slice(0, plan.maxSetsPerStore);
    }
    if (body.customDomain !== undefined && plan.customDomainEnabled) {
      const domain = sanitizeCustomDomain(body.customDomain);
      if (domain && store.stores.some((s) => s.id !== ripStore.id && s.customDomain === domain)) {
        throw new AppError(409, 'That custom domain is already mapped to another storefront.', 'DOMAIN_TAKEN');
      }
      ripStore.customDomain = domain;
    }
    if (body.status !== undefined) ripStore.status = body.status;

    if (body.supportEmail !== undefined) ripStore.supportEmail = body.supportEmail.trim().toLowerCase();
    if (body.heroBadge !== undefined) ripStore.heroBadge = body.heroBadge.trim();
    if (body.seoTitle !== undefined) ripStore.seoTitle = body.seoTitle.trim();
    if (body.seoDescription !== undefined) ripStore.seoDescription = body.seoDescription.trim();
    if (body.trackingGaId !== undefined) ripStore.trackingGaId = body.trackingGaId.trim();
    if (body.trackingMetaPixelId !== undefined) ripStore.trackingMetaPixelId = body.trackingMetaPixelId.trim();
    if (body.trackingTiktokPixelId !== undefined) ripStore.trackingTiktokPixelId = body.trackingTiktokPixelId.trim();
    if (
      ripStore.planTier === 'free' &&
      ((body.stripeSecretKey !== undefined && body.stripeSecretKey.trim() !== '') ||
        (body.stripeWebhookSecret !== undefined && body.stripeWebhookSecret.trim() !== ''))
    ) {
      throw new AppError(
        403,
        'Merchant Stripe credentials are available on paid plans. The free hosted affiliate plan uses GrailRip-managed payments.',
        'UPGRADE_REQUIRED'
      );
    }
    if (body.stripePublishableKey !== undefined) ripStore.stripePublishableKey = body.stripePublishableKey.trim();
    if (body.clearStripeSecretKey) ripStore.stripeSecretKey = '';
    else if (body.stripeSecretKey !== undefined && body.stripeSecretKey.trim()) ripStore.stripeSecretKey = body.stripeSecretKey.trim();
    if (body.clearStripeWebhookSecret) ripStore.stripeWebhookSecret = '';
    else if (body.stripeWebhookSecret !== undefined && body.stripeWebhookSecret.trim()) ripStore.stripeWebhookSecret = body.stripeWebhookSecret.trim();

    if (body.pages !== undefined) {
      const nowIso = new Date().toISOString();
      const seen = new Set<string>();
      ripStore.pages = body.pages.map((pg, idx) => {
        const slug = sanitizeSlug(pg.slug || pg.title).slice(0, 48) || `page-${idx + 1}`;
        const unique = seen.has(slug) ? `${slug}-${idx + 1}` : slug;
        seen.add(unique);
        const existing = ripStore.pages.find((p) => p.id === pg.id || p.slug === unique);
        return {
          id: existing?.id || `page_${randomId('')}`,
          storeId: ripStore.id,
          slug: unique,
          title: pg.title.trim(),
          body: pg.body || '',
          enabled: pg.enabled !== false,
          sortOrder: pg.sortOrder ?? idx,
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
        };
      });
    }

    if (body.promoCodes !== undefined) {
      const nowIso = new Date().toISOString();
      const seen = new Set<string>();
      ripStore.promoCodes = body.promoCodes.map((pc) => {
        const code = pc.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
        if (!code || seen.has(code)) return null;
        seen.add(code);
        const existing = ripStore.promoCodes.find((p) => p.id === pc.id || p.code === code);
        return {
          id: existing?.id || `promo_${randomId('')}`,
          storeId: ripStore.id,
          code,
          label: (pc.label || '').trim(),
          discountCents: Math.max(0, Math.min(5000, pc.discountCents || 0)),
          percentOff: Math.max(0, Math.min(100, pc.percentOff || 0)),
          maxRedemptions: Math.max(0, Math.min(100000, pc.maxRedemptions || 0)),
          redeemedCount: existing?.redeemedCount || 0,
          active: pc.active !== false,
          startsAt: existing?.startsAt,
          endsAt: existing?.endsAt,
          createdAt: existing?.createdAt || nowIso,
          updatedAt: nowIso,
        };
      }).filter(Boolean) as typeof ripStore.promoCodes;
    }

    ripStore.updatedAt = new Date().toISOString();
    return redactStoreSecrets(ripStore);
  });
  return c.json({ store: updated });
});

merchantRoutes.post('/api/merchant/stores/:storeId/liquidity', async (c) => {
  await enforceRateLimit(c, 'merchant_liquidity', 12);
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const body = await parseBody(
    c,
    z.object({
      action: z.enum(['deposit', 'withdraw']).default('deposit'),
      amountCents: z.number().int().min(0).max(100_000_000),
      safetyBufferCents: z.number().int().min(0).max(100_000_000).optional(),
    })
  );
  const config = c.get('config');

  if (body.action === 'deposit' && body.amountCents > 0 && !(config.devMode && !config.stripeSecretKey)) {
    throw new AppError(
      402,
      'Fund merchant reserves through Stripe Checkout (purpose: store_reserve).',
      'STRIPE_REQUIRED'
    );
  }

  const solvency = await mutateStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId);
    if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, ripStore, auth);
    if (ripStore.planTier === 'free') {
      throw new AppError(
        403,
        'Hosted affiliate storefronts use platform-managed reserves. Upgrade to Starter to control liquidity.',
        'UPGRADE_REQUIRED'
      );
    }

    if (body.amountCents > 0) {
      if (body.action === 'deposit') {
        ripStore.liquidity.treasuryReserveCents += body.amountCents;
        if (ripStore.id === FLAGSHIP_STORE_ID) {
          store.liquidity.treasuryReserveCents += body.amountCents;
        }
      } else {
        const metrics = computeStoreSolvencyMetrics(store, ripStore.id);
        if (body.amountCents > metrics.maxAffordableCardCents) {
          throw new AppError(
            400,
            'Withdrawal blocked: reserve cannot drop below active liabilities plus safety buffer.',
            'CANNOT_BREACH_LIABILITIES'
          );
        }
        ripStore.liquidity.treasuryReserveCents -= body.amountCents;
        if (ripStore.id === FLAGSHIP_STORE_ID) {
          store.liquidity.treasuryReserveCents -= body.amountCents;
        }
      }
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: ripStore.id,
        type: body.action === 'deposit' ? 'treasury_injection' : 'treasury_withdrawal',
        amountCents: body.action === 'deposit' ? body.amountCents : -body.amountCents,
        userId: auth.sub,
        referenceId: `STORE-TREASURY-${Date.now()}`,
        description: `${ripStore.name} reserve ${body.action}: $${(body.amountCents / 100).toFixed(2)}`,
        createdAt: new Date().toISOString(),
      });
    }
    if (body.safetyBufferCents !== undefined) {
      ripStore.liquidity.safetyBufferCents = body.safetyBufferCents;
      if (ripStore.id === FLAGSHIP_STORE_ID) {
        store.liquidity.safetyBufferCents = body.safetyBufferCents;
      }
    }
    ripStore.liquidity.lastUpdatedAt = new Date().toISOString();
    return computeStoreSolvencyMetrics(store, ripStore.id);
  });
  return c.json({ solvency });
});

merchantRoutes.patch('/api/merchant/stores/:storeId/shipments/:shipmentId', async (c) => {
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const shipmentId = c.req.param('shipmentId');
  const body = await parseBody(
    c,
    z.object({ status: z.enum(['label_generated', 'tcgp_ordered', 'in_transit', 'delivered']) })
  );
  const shipment = await mutateStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId);
    if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, ripStore, auth);
    const found = store.shipments.find((sh) => sh.id === shipmentId && sh.storeId === ripStore.id);
    if (!found) throw new AppError(404, 'Shipment not found.', 'SHIPMENT_NOT_FOUND');
    found.status = body.status;
    found.updatedAt = new Date().toISOString();
    const pull = store.pulls.find((p) => p.id === found.pullId);
    if (pull) {
      if (body.status === 'in_transit') pull.status = 'shipped';
      if (body.status === 'delivered') pull.status = 'delivered';
    }
    return found;
  });
  return c.json({ shipment });
});

merchantRoutes.post('/api/merchant/stores/:storeId/kyc/:userId', async (c) => {
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const userId = c.req.param('userId');
  const body = await parseBody(c, z.object({ decision: z.enum(['verified', 'rejected']) }));
  const user = await mutateStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId);
    if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, ripStore, auth);
    const found = store.users.find((u) => u.id === userId);
    if (!found) throw new AppError(404, 'Customer not found.', 'USER_NOT_FOUND');
    found.kycStatus = body.decision;
    found.kycNotes =
      body.decision === 'verified' ? `Verified by ${ripStore.name}` : `Rejected by ${ripStore.name}`;
    return sanitizeUserForClient(found);
  });
  return c.json({ user });
});

merchantRoutes.post('/api/merchant/stores/:storeId/plan', async (c) => {
  await enforceRateLimit(c, 'change_plan', 10);
  const auth = await requireMerchant(c);
  const storeId = c.req.param('storeId');
  const body = await parseBody(
    c,
    z.object({
      action: z.enum(['cancel', 'resume', 'change']).optional(),
      planTier: z.enum(['free', 'starter', 'growth', 'scale']).optional(),
      subscriptionSessionId: z.string().max(200).optional(),
    })
  );
  const config = c.get('config');

  if (body.action === 'cancel' || body.action === 'resume') {
    const current = await readStore(c.env.DB, (store) => store.stores.find((s) => s.id === storeId));
    if (!current) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    assertStoreOwner(c, current, auth);

    if (body.action === 'cancel' && current.stripeSubscriptionId && config.stripeSecretKey) {
      const stripe = getStripe(config);
      if (stripe && !current.stripeSubscriptionId.startsWith('sub_dev_') && !current.stripeSubscriptionId.startsWith('sub_free_')) {
        // Cancel at period end so paid access remains until the paid through date.
        await stripe.subscriptions.update(current.stripeSubscriptionId, { cancel_at_period_end: true });
      }
    }
    const store = await mutateStore(c.env.DB, (data) => {
      const ripStore = data.stores.find((s) => s.id === storeId);
      if (!ripStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
      assertStoreOwner(c, ripStore, auth);
      ripStore.subscriptionStatus = body.action === 'cancel' ? 'canceled' : 'active';
      ripStore.status = body.action === 'cancel' ? 'paused' : 'live';
      ripStore.updatedAt = new Date().toISOString();
      return ripStore;
    });
    return c.json({ store: redactStoreSecrets(store) });
  }

  const planTier = body.planTier;
  if (!planTier || !SAAS_PLANS[planTier]) {
    throw new AppError(400, 'Please select a valid plan.', 'INVALID_PLAN');
  }
  const plan = SAAS_PLANS[planTier];
  let verifiedSub: {
    subscriptionId: string;
    stripeInvoiceId: string;
    amountCents: number;
    periodEnd: string;
  };

  if (plan.monthlyPriceCents === 0) {
    verifiedSub = {
      subscriptionId: `sub_free_${randomId('')}`,
      stripeInvoiceId: `in_${randomId('')}`,
      amountCents: 0,
      periodEnd: new Date(Date.now() + 86400000 * 30).toISOString(),
    };
  } else if (body.subscriptionSessionId?.startsWith('cs_dev_')) {
    const subscriptionId = await consumeDevSubscription(
      c,
      body.subscriptionSessionId,
      auth.sub,
      planTier
    );
    verifiedSub = {
      subscriptionId,
      stripeInvoiceId: `in_${randomId('')}`,
      amountCents: plan.monthlyPriceCents,
      periodEnd: new Date(Date.now() + 86400000 * 30).toISOString(),
    };
  } else {
    if (!body.subscriptionSessionId) {
      throw new AppError(400, 'Valid plan and payment confirmation are required.', 'MISSING_SESSION');
    }
    const verified = await verifySubscriptionSession(
      config,
      body.subscriptionSessionId,
      auth.sub,
      planTier
    );
    if (!verified) {
      throw new AppError(402, 'Subscription payment could not be verified.', 'PAYMENT_UNVERIFIED');
    }
    verifiedSub = {
      subscriptionId: verified.subscriptionId,
      stripeInvoiceId: verified.stripeInvoiceId,
      amountCents: verified.amountCents,
      periodEnd: verified.periodEnd,
    };
  }

  const result = await applySubscriptionToStore(c.env.DB, {
    sessionId: body.subscriptionSessionId || '',
    subscriptionId: verifiedSub.subscriptionId,
    stripeInvoiceId: verifiedSub.stripeInvoiceId,
    amountCents: verifiedSub.amountCents,
    periodEnd: verifiedSub.periodEnd,
    planTier,
    userId: auth.sub,
    storeId,
  }, { storeId, requireOwner: auth.role === 'admin' ? undefined : auth.sub });
  return c.json(redactStoreInPayload(result));
});
