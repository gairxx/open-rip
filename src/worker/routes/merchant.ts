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
import {
  flushMerchantPayouts,
  MIN_MERCHANT_PAYOUT_CENTS,
  pendingMerchantPayoutsCents,
} from '../payouts.ts';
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
import {
  createBillingPortalSession,
  createSubscriptionCheckout,
  devPreviewSessionId,
  ensureCustomerAccount,
  isRealStripeSubscriptionId,
  requireStripe,
  subscriptionPeriodEnd,
} from '../stripe.ts';
import {
  applySubscriptionToStore,
  fulfillStoreReserve,
  syncStoreFromSubscription,
  verifyPaymentSession,
  verifySubscriptionSession,
} from '../stripe-fulfillment.ts';
import { listPokemonSets } from '../tcgplayer.ts';
import type { MerchantPayout, PendingSubscription, PlanTier, RipStore } from '../types.ts';
import { requireDevMode, requireMerchant } from './helpers.ts';

export const merchantRoutes = new Hono<AppEnv>();

function isDevPreviewStripe(config: AppConfig): boolean {
  return config.devMode && !config.stripeSecretKey;
}

import type { AppConfig } from '../env.ts';

const subscriptionSessionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  planTier: z.enum(['free', 'starter', 'growth', 'scale']).optional(),
  userId: z.string().min(1).optional(),
  status: z.string().optional(),
});

/** Browser return from Stripe Checkout establishes the paid subscription session. */
merchantRoutes.post('/api/merchant/subscription-session', async (c) => {
  const auth = await requireMerchant(c);
  const body = await parseBody(c, subscriptionSessionSchema);
  const config = c.get('config');
  if (body.userId && body.userId !== auth.sub) {
    throw new AppError(403, 'Subscription session belongs to a different account.', 'FORBIDDEN');
  }
  const requestedPlan = body.planTier ? SAAS_PLANS[body.planTier] : undefined;
  if (body.planTier && !requestedPlan) throw new AppError(400, 'Invalid plan tier.', 'INVALID_PLAN');
  if (body.sessionId.startsWith('cs_dev_')) {
    requireDevMode(c);
    const plan = requestedPlan || SAAS_PLANS.starter;
    return c.json({
      mode: 'preview_checkout',
      sessionId: body.sessionId,
      verified: true,
      planTier: plan.id,
      plan,
    });
  }
  const verified = await verifySubscriptionSession(
    config,
    body.sessionId,
    auth.sub,
    requestedPlan && requestedPlan.id !== 'free' ? requestedPlan.id : undefined
  );
  if (!verified) {
    throw new AppError(402, 'Subscription payment could not be verified.', 'PAYMENT_UNVERIFIED');
  }
  const plan = SAAS_PLANS[verified.planTier] || SAAS_PLANS.starter;
  return c.json({
    mode: 'live_stripe',
    verified: true,
    planTier: verified.planTier,
    subscriptionId: verified.subscriptionId,
    plan,
  });
});

function redactStoreSecrets<T extends Partial<RipStore>>(s: T): T {
  const { stripeSecretKey, stripeWebhookSecret, ...rest } = s as T & {
    stripeSecretKey?: string;
    stripeWebhookSecret?: string;
  };
  void stripeSecretKey;
  void stripeWebhookSecret;
  return {
    ...(rest as T),
    hasStripeSecret: false,
    hasStripeWebhookSecret: false,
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

merchantRoutes.get('/api/merchant/stores', async (c) => {
  const auth = await requireMerchant(c);
  const isAdmin = false; // platform admins must use /api/admin/*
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
    const merchantPayouts = store.merchantPayouts
      .filter((p) => isAdmin || p.ownerId === auth.sub)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 100);
    const user = store.users.find((u) => u.id === auth.sub);
    return {
      stores: summaries,
      invoices,
      merchantPayouts,
      connectPayoutsEnabled: Boolean(user?.connectPayoutsEnabled),
      hasConnectAccount: Boolean(user?.stripeConnectAccountId),
      plans: getPublicPlansList(),
    };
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
      storeId: z.string().max(120).optional(),
      idempotencyKey: z.string().min(8).max(200).optional(),
    })
  );
  const plan = SAAS_PLANS[body.planTier];
  if (!plan) throw new AppError(400, 'Please select a valid monthly plan.', 'INVALID_PLAN');
  const config = c.get('config');

  const pre = await readStore(c.env.DB, (s) => ({
    user: s.users.find((u) => u.id === auth.sub),
    targetStore: body.storeId ? s.stores.find((st) => st.id === body.storeId) : undefined,
  }));
  const user = pre.user;
  if (!user) throw new AppError(404, 'Merchant account not found.', 'USER_NOT_FOUND');
  if (body.storeId) {
    if (!pre.targetStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
    if (pre.targetStore.ownerId !== auth.sub) {
      throw new AppError(403, 'Not authorized to bill this storefront.', 'FORBIDDEN');
    }
  }

  if (plan.monthlyPriceCents === 0) {
    return c.json({ mode: 'free_plan', sessionId: 'free_instant', plan });
  }
  if (isDevPreviewStripe(config)) {
    const sessionId = devPreviewSessionId('subscription');
    await c.env.DB.prepare(
      `INSERT INTO dev_checkout_sessions
       (id, user_id, kind, amount_cents, purpose, group_id, plan_tier, stripe_subscription_id, used, created_at)
       VALUES (?, ?, 'subscription', ?, ?, NULL, ?, ?, 0, ?)`
    )
      .bind(
        sessionId,
        auth.sub,
        plan.monthlyPriceCents,
        body.storeId || null,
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

  // Durable account ID persisted immediately before creating Checkout Session.
  const customer = await ensureCustomerAccount({
    config,
    userId: user.id,
    email: user.email,
    existingAccountId: user.stripeConnectAccountId || '',
  });
  await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === user.id);
    if (found) found.stripeConnectAccountId = customer.accountId;
  });

  const checkout = await createSubscriptionCheckout({
    config,
    userEmail: user.email,
    userId: user.id,
    planTier: plan.id as Exclude<PlanTier, 'free'>,
    customerAccountId: customer.accountId,
    storeId: body.storeId,
    idempotencyKey: body.idempotencyKey,
  });
  return c.json({ ...checkout, plan });
});

function assertStoreOwner(_c: AppContext, store: RipStore, auth: { sub: string; role: string }) {
  // Default-deny tenant boundary. 404 prevents cross-tenant resource enumeration.
  if (auth.role !== 'merchant' || store.ownerId !== auth.sub) {
    throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
  }
}

interface ResolvedNewStoreSubscription {
  subscriptionId: string;
  sessionId: string;
  stripeInvoiceId: string;
  periodEnd: string;
  subscriptionStatus: RipStore['subscriptionStatus'];
  cancelAtPeriodEnd: boolean;
  verifiedPlanTier?: Exclude<PlanTier, 'free'>;
}

async function readDevSubscriptionRow(
  db: D1Database,
  sessionId: string,
  userId: string,
  planTier: PlanTier
): Promise<{ stripe_subscription_id: string | null } | null> {
  return db
    .prepare(
      `SELECT stripe_subscription_id FROM dev_checkout_sessions
       WHERE id = ? AND user_id = ? AND kind = 'subscription' AND plan_tier = ?`
    )
    .bind(sessionId, userId, planTier)
    .first<{ stripe_subscription_id: string | null }>();
}

async function resolveNewStoreSubscription(
  c: AppContext,
  params: {
    planTier: Exclude<PlanTier, 'free'>;
    subscriptionSessionId?: string;
    subscriptionId?: string;
  }
): Promise<ResolvedNewStoreSubscription> {
  const { planTier, subscriptionSessionId } = params;
  const config = c.get('config');
  const auth = await requireMerchant(c);
  const fallbackPeriodEnd = new Date(Date.now() + 86400000 * 30).toISOString();

  if (subscriptionSessionId?.startsWith('cs_dev_')) {
    requireDevMode(c);
    const row = await readDevSubscriptionRow(c.env.DB, subscriptionSessionId, auth.sub, planTier);
    if (!row) {
      throw new AppError(402, 'Preview subscription checkout was not found for this plan.', 'PAYMENT_UNVERIFIED');
    }
    await c.env.DB.prepare('UPDATE dev_checkout_sessions SET used = 1 WHERE id = ?')
      .bind(subscriptionSessionId)
      .run();
    return {
      subscriptionId: row.stripe_subscription_id || `sub_dev_${subscriptionSessionId}`,
      sessionId: subscriptionSessionId,
      stripeInvoiceId: `in_dev_${subscriptionSessionId}`,
      periodEnd: fallbackPeriodEnd,
      subscriptionStatus: 'active',
      cancelAtPeriodEnd: false,
    };
  }

  if (subscriptionSessionId) {
    const verified = await verifySubscriptionSession(config, subscriptionSessionId, auth.sub);
    if (!verified || (verified.status !== 'active' && verified.status !== 'trialing')) {
      throw new AppError(
        402,
        'Monthly plan subscription payment has not been completed.',
        'PAYMENT_UNVERIFIED'
      );
    }
    return {
      subscriptionId: verified.subscriptionId,
      sessionId: verified.sessionId,
      stripeInvoiceId: verified.stripeInvoiceId,
      periodEnd: verified.periodEnd,
      subscriptionStatus: verified.status || 'active',
      cancelAtPeriodEnd: Boolean(verified.cancelAtPeriodEnd),
      verifiedPlanTier: verified.planTier as Exclude<PlanTier, 'free'>,
    };
  }

  // Pre-store Checkout webhook already stored a pending subscription for this user & plan:
  // consume it so store creation never creates a second Stripe subscription or charge.
  const pending = await readStore(c.env.DB, (store) => {
    const candidates = store.pendingSubscriptions.filter(
      (ps: PendingSubscription) =>
        ps.userId === auth.sub &&
        (params.subscriptionId ? ps.subscriptionId === params.subscriptionId : true) &&
        ps.planTier === planTier &&
        (ps.status === 'active' || ps.status === 'trialing') &&
        !store.stores.some((s) => s.stripeSubscriptionId === ps.subscriptionId)
    );
    candidates.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return candidates[0] || null;
  });

  if (pending) {
    return {
      subscriptionId: pending.subscriptionId,
      sessionId: pending.sessionId,
      stripeInvoiceId: pending.stripeInvoiceId,
      periodEnd: pending.currentPeriodEnd || fallbackPeriodEnd,
      subscriptionStatus: pending.status === 'trialing' ? 'trialing' : 'active',
      cancelAtPeriodEnd: pending.cancelAtPeriodEnd,
      verifiedPlanTier: pending.planTier,
    };
  }

  throw new AppError(
    400,
    'Subscription checkout confirmation is required. Complete plan checkout first.',
    'MISSING_SESSION'
  );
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
      subscriptionId: z.string().max(120).optional(),
      accentColor: z.string().optional(),
      packArtworkUrl: z.string().optional(),
      packPriceCents: z.number().int().min(100).max(5000).default(100),
      initialReserveCents: z.number().int().min(25000).max(10_000_000).optional(),
      customDomain: z.string().optional(),
      enabledSetIds: z.array(z.number().int().positive()).optional(),
    })
  );
  let plan = SAAS_PLANS[body.planTier];
  const rawSlug = sanitizeSlug(body.slug || body.name);
  if (!isValidStoreSlug(rawSlug)) {
    throw new AppError(400, 'Store URL slug must be 3-32 lowercase letters, numbers, or hyphens.', 'INVALID_SLUG');
  }

  let resolvedSub: ResolvedNewStoreSubscription;
  if (plan.monthlyPriceCents === 0) {
    resolvedSub = {
      subscriptionId: `sub_free_${randomId('')}`,
      sessionId: '',
      stripeInvoiceId: '',
      periodEnd: new Date(Date.now() + 86400000 * 30).toISOString(),
      subscriptionStatus: 'active',
      cancelAtPeriodEnd: false,
    };
  } else {
    resolvedSub = await resolveNewStoreSubscription(c, {
      planTier: plan.id as Exclude<PlanTier, 'free'>,
      subscriptionSessionId: body.subscriptionSessionId,
      subscriptionId: body.subscriptionId,
    });
    // Stripe's verified subscription price is authoritative even if client planTier drifted.
    if (resolvedSub.verifiedPlanTier && SAAS_PLANS[resolvedSub.verifiedPlanTier]) {
      plan = SAAS_PLANS[resolvedSub.verifiedPlanTier];
    }
  }

  const isHostedAffiliate = plan.id === 'free';
  const customDomain = plan.customDomainEnabled ? sanitizeCustomDomain(body.customDomain) : '';
  const enabledSetIds = (body.enabledSetIds || [23237, 23286, 23381]).slice(0, plan.maxSetsPerStore);
  const accentColor = sanitizeHexColor(body.accentColor || '', '#e11d48');
  const packArtworkUrl = sanitizeArtworkUrl(body.packArtworkUrl || PACK_ARTWORK_PRESETS[0].url);
  const packPriceCents = isHostedAffiliate ? HOSTED_PACK_PRICE_CENTS : body.packPriceCents;
  const checkoutSessionId = resolvedSub.sessionId || undefined;

  const outcome = await mutateStore(c.env.DB, (store) => {
    // Idempotency first: a retry after timeout must return the same store, never a 2nd charge/store.
    const existing =
      (!isHostedAffiliate &&
        store.stores.find((s) => s.stripeSubscriptionId === resolvedSub.subscriptionId)) ||
      (checkoutSessionId && checkoutSessionId.startsWith('cs_')
        ? store.stores.find((s) => s.checkoutSessionId === checkoutSessionId)
        : undefined);
    if (existing) {
      if (existing.ownerId !== auth.sub) {
        throw new AppError(403, 'This subscription is already attached to another account.', 'SUBSCRIPTION_ALREADY_ATTACHED');
      }
      return {
        store: existing,
        solvency: computeStoreSolvencyMetrics(store, existing.id),
        duplicate: true,
      };
    }

    if (store.stores.some((s) => s.slug === rawSlug)) {
      throw new AppError(409, 'That storefront URL slug is already in use.', 'SLUG_TAKEN');
    }
    if (customDomain && store.stores.some((s) => s.customDomain === customDomain)) {
      throw new AppError(409, 'That custom domain is already mapped to another storefront.', 'DOMAIN_TAKEN');
    }
    const ownedCount = store.stores.filter((s) => s.ownerId === auth.sub).length;
    const hasScalePlan = store.stores.some((s) => s.ownerId === auth.sub && s.planTier === 'scale');
    const maxAllowed = plan.id === 'scale' || hasScalePlan ? SAAS_PLANS.scale.maxStores : 1;
    if (ownedCount >= maxAllowed) {
      throw new AppError(403, 'Upgrade to Scale ($399/mo) to launch up to 5 storefronts.', 'PLAN_STORE_LIMIT');
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const periodEnd = resolvedSub.periodEnd || new Date(now.getTime() + 86400000 * 30).toISOString();
    // Paid storefronts start with zero fabricated reserve/revenue; reserves are funded via Stripe
    // store_reserve Checkout and rips. Free hosted stores keep platform-managed hosted reserve seed.
    const initialReserveCents = isHostedAffiliate ? HOSTED_INITIAL_RESERVE_CENTS : 0;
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
      subscriptionStatus: resolvedSub.subscriptionStatus,
      stripeSubscriptionId: resolvedSub.subscriptionId,
      checkoutSessionId,
      cancelAtPeriodEnd: resolvedSub.cancelAtPeriodEnd,
      currentPeriodEnd: periodEnd,
      liquidity: {
        treasuryReserveCents: initialReserveCents,
        safetyBufferCents: isHostedAffiliate ? Math.round(HOSTED_INITIAL_RESERVE_CENTS * 0.2) : 0,
        targetMaxEvCents: Math.round(
          packPriceCents * ((isHostedAffiliate ? HOSTED_TARGET_MAX_EV_PCT : 78) / 100)
        ),
        totalRevenueCents: 0,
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
    for (const p of newStore.pages) p.storeId = newStore.id;
    store.stores.push(newStore);

    const invoiceId = resolvedSub.stripeInvoiceId;
    if (
      plan.monthlyPriceCents > 0 &&
      invoiceId &&
      !invoiceId.startsWith('in_init_')
    ) {
      if (!store.invoices.some((i) => i.stripeInvoiceId === invoiceId)) {
        store.invoices.unshift({
          id: `inv_${randomId('')}`,
          storeId: newStore.id,
          ownerId: auth.sub,
          planTier: plan.id,
          amountCents: plan.monthlyPriceCents,
          status: 'paid',
          stripeInvoiceId: invoiceId,
          periodStart: nowIso,
          periodEnd,
          createdAt: nowIso,
        });
      }
      if (!store.ledger.some((l) => l.type === 'subscription_charge' && l.referenceId === invoiceId)) {
        store.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: newStore.id,
          type: 'subscription_charge',
          amountCents: plan.monthlyPriceCents,
          userId: auth.sub,
          referenceId: invoiceId,
          description: `${plan.name} monthly SaaS subscription for ${newStore.name}`,
          createdAt: nowIso,
        });
      }
    }

    // Consume the pre-store pending subscription record atomically with store creation.
    store.pendingSubscriptions = store.pendingSubscriptions.filter(
      (ps) => ps.subscriptionId !== resolvedSub.subscriptionId
    );

    return { store: newStore, solvency: computeStoreSolvencyMetrics(store, newStore.id), duplicate: false };
  });

  return c.json(redactStoreInPayload(outcome), outcome.duplicate ? 200 : 201);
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
    const merchantPayouts = store.merchantPayouts
      .filter((p) => p.storeId === ripStore.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50);
    const owner = store.users.find((u) => u.id === ripStore.ownerId);
    // Tenant isolation: only customers with activity in THIS store are visible.
    const customerIds = new Set<string>();
    for (const p of storePulls) customerIds.add(p.userId);
    for (const sh of storeShipments) customerIds.add(sh.userId);
    const activeFulfillmentUserIds = new Set(
      storeShipments
        .filter((sh) => sh.status !== 'delivered')
        .map((sh) => sh.userId)
    );
    const customers = store.users
      .filter((u) => customerIds.has(u.id))
      .map((u) => {
        const base = sanitizeUserForClient(u);
        // Minimize PII: mask email, never expose cross-store identifiers/secrets.
        const [local = '', domain = ''] = (base.email || '').split('@');
        const maskedEmail = domain
          ? `${local.slice(0, 1)}***@${domain}`
          : '***';
        return {
          id: base.id,
          displayName: base.displayName,
          emailMasked: maskedEmail,
          role: base.role,
          kycStatus: base.kycStatus,
          kycSubmittedAt: base.kycSubmittedAt,
          // Only expose shipping address when there is an active fulfillment request for THIS store.
          shippingAddress: activeFulfillmentUserIds.has(u.id) ? base.shippingAddress : undefined,
          createdAt: base.createdAt,
        };
      });

    const recentPulls = storePulls.slice(0, 25).map((p) => ({
      id: p.id,
      storeId: p.storeId,
      userId: p.userId,
      groupId: p.groupId,
      setName: p.setName,
      card: p.card,
      packCostCents: p.packCostCents,
      paymentSource: p.paymentSource,
      pullKind: p.pullKind,
      claimPriceCents: p.claimPriceCents,
      claimedAt: p.claimedAt,
      status: p.status,
      maxAffordableAtPullCents: p.maxAffordableAtPullCents,
      expectedValueAtPullCents: p.expectedValueAtPullCents,
      fairOddsProbability: p.fairOddsProbability,
      createdAt: p.createdAt,
      resolvedAt: p.resolvedAt,
      shipmentId: p.shipmentId,
      // Never expose buyer email in merchant pull list payloads.
    }));

    const shipments = storeShipments.map((sh) => ({
      id: sh.id,
      storeId: sh.storeId,
      pullId: sh.pullId,
      userId: sh.userId,
      card: sh.card,
      // Shipping address is required for fulfillment; this is store-scoped only.
      shippingAddress: sh.shippingAddress,
      tcgpOrderId: sh.tcgpOrderId,
      tcgpStockVerified: sh.tcgpStockVerified,
      tcgpWholesaleCostCents: sh.tcgpWholesaleCostCents,
      carrier: sh.carrier,
      trackingNumber: sh.trackingNumber,
      labelId: sh.labelId,
      weightOz: sh.weightOz,
      postageCostCents: sh.postageCostCents,
      status: sh.status,
      createdAt: sh.createdAt,
      updatedAt: sh.updatedAt,
    }));

    return {
      store: redactStoreSecrets(ripStore),
      plan: SAAS_PLANS[ripStore.planTier],
      solvency,
      setFinancials,
      merchantPayouts,
      payoutAccount: {
        // Do not expose raw Connect account ID to browser; only booleans/status.
        hasConnectAccount: Boolean(owner?.stripeConnectAccountId),
        payoutsEnabled: Boolean(owner?.connectPayoutsEnabled),
        kycStatus: owner?.kycStatus || 'unverified',
      },
      kpis: {
        totalRips: ripStore.monthlyHistory.reduce((acc, m) => acc + m.ripsCount, 0),
        totalGrossSalesCents: ripStore.monthlyHistory.reduce((acc, m) => acc + m.grossSalesCents, 0),
        totalNetProfitCents: ripStore.monthlyHistory.reduce((acc, m) => acc + m.netProfitCents, 0),
        activeShipments: storeShipments.filter((sh) => sh.status !== 'delivered').length,
        customerCount: customers.length,
      },
      monthlyHistory: ripStore.monthlyHistory,
      recentPulls,
      shipments,
      customers,
      invoices: storeInvoices,
      allSets: sets,
    };
  });
  return c.json(result);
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
    if (body.targetMaxEvPct !== undefined && ripStore.planTier !== 'free') {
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
    if (body.status !== undefined) {
      if (body.status === 'live' && ripStore.subscriptionStatus === 'canceled' && ripStore.planTier !== 'free') {
        throw new AppError(
          409,
          'Subscription is canceled. Choose a plan to reactivate this storefront.',
          'SUBSCRIPTION_CANCELED'
        );
      }
      ripStore.status = body.status;
    }

    if (body.supportEmail !== undefined) ripStore.supportEmail = body.supportEmail.trim().toLowerCase();
    if (body.heroBadge !== undefined) ripStore.heroBadge = body.heroBadge.trim();
    if (body.seoTitle !== undefined) ripStore.seoTitle = body.seoTitle.trim();
    if (body.seoDescription !== undefined) ripStore.seoDescription = body.seoDescription.trim();
    if (body.trackingGaId !== undefined) ripStore.trackingGaId = body.trackingGaId.trim();
    if (body.trackingMetaPixelId !== undefined) ripStore.trackingMetaPixelId = body.trackingMetaPixelId.trim();
    if (body.trackingTiktokPixelId !== undefined) ripStore.trackingTiktokPixelId = body.trackingTiktokPixelId.trim();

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

/** Manual reserve adjustment: deposit requires verified store_reserve Checkout; withdraw queues payout. */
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
      sessionId: z.string().max(200).optional(),
    })
  );
  const config = c.get('config');

  const existingStore = await readStore(c.env.DB, (store) =>
    store.stores.find((s) => s.id === storeId)
  );
  if (!existingStore) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
  assertStoreOwner(c, existingStore, auth);
  if (existingStore.planTier === 'free') {
    throw new AppError(
      403,
      'Hosted affiliate storefronts use platform-managed reserves. Upgrade to Starter to control liquidity.',
      'UPGRADE_REQUIRED'
    );
  }

  if (body.action === 'deposit') {
    if (isDevPreviewStripe(config) && (!body.sessionId || body.sessionId.startsWith('cs_dev_'))) {
      // DEV preview only: simulate a store_reserve deposit using the same reserve/P pool math.
      await mutateStore(c.env.DB, (store) => {
        const ripStore = store.stores.find((s) => s.id === storeId)!;
        if (body.amountCents > 0) {
          const refId = body.sessionId ? `reserve_${body.sessionId}` : `preview_reserve_${randomId('')}`;
          if (!store.ledger.some((l) => l.referenceId === refId)) {
            ripStore.liquidity.treasuryReserveCents += body.amountCents;
            store.liquidity.treasuryReserveCents += body.amountCents;
            store.ledger.unshift({
              id: `led_${randomId('')}`,
              storeId: ripStore.id,
              type: 'treasury_injection',
              amountCents: body.amountCents,
              userId: auth.sub,
              referenceId: refId,
              description: `Preview reserve deposit for ${ripStore.name}: $${(body.amountCents / 100).toFixed(2)}`,
              createdAt: new Date().toISOString(),
            });
          }
        }
        if (body.safetyBufferCents !== undefined) {
          ripStore.liquidity.safetyBufferCents = body.safetyBufferCents;
        }
        const nowIso = new Date().toISOString();
        ripStore.liquidity.lastUpdatedAt = nowIso;
        store.liquidity.lastUpdatedAt = nowIso;
        const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
        if (flagship) {
          flagship.liquidity.treasuryReserveCents = store.liquidity.treasuryReserveCents;
          flagship.liquidity.lastUpdatedAt = nowIso;
        }
      });
      const solvency = await readStore(c.env.DB, (store) => computeStoreSolvencyMetrics(store, storeId));
      return c.json({ solvency });
    }

    if (!body.sessionId || body.sessionId.startsWith('cs_dev_')) {
      throw new AppError(
        402,
        'Fund merchant reserves through Stripe Checkout (purpose: store_reserve via /api/stripe/checkout).',
        'STRIPE_REQUIRED'
      );
    }
    const verified = await verifyPaymentSession(config, body.sessionId, auth.sub);
    if (!verified || verified.purpose !== 'store_reserve' || verified.storeId !== storeId) {
      throw new AppError(
        402,
        'Verified store_reserve Checkout payment for this storefront is required.',
        'PAYMENT_UNVERIFIED'
      );
    }
    await fulfillStoreReserve(c.env.DB, verified);
    if (body.safetyBufferCents !== undefined) {
      await mutateStore(c.env.DB, (store) => {
        const ripStore = store.stores.find((s) => s.id === storeId);
        if (ripStore) ripStore.liquidity.safetyBufferCents = body.safetyBufferCents!;
      });
    }
    const solvency = await readStore(c.env.DB, (store) => computeStoreSolvencyMetrics(store, storeId));
    return c.json({ solvency });
  }

  // action === 'withdraw': queue a durable merchant surplus payout, then flush outside lock.
  const queued = await mutateStore(c.env.DB, (store) => {
    const ripStore = store.stores.find((s) => s.id === storeId)!;
    const solvency = computeStoreSolvencyMetrics(store, storeId);
    const alreadyQueued = pendingMerchantPayoutsCents(store, storeId);
    const available = Math.max(0, solvency.merchantPayoutCapacityCents - alreadyQueued);
    if (body.amountCents < MIN_MERCHANT_PAYOUT_CENTS || body.amountCents > available) {
      throw new AppError(
        400,
        `Payout amount must be between $${(MIN_MERCHANT_PAYOUT_CENTS / 100).toFixed(2)} and available surplus ($${(available / 100).toFixed(2)}).`,
        'CANNOT_BREACH_LIABILITIES'
      );
    }
    const nowIso = new Date().toISOString();
    const payout: MerchantPayout = {
      id: `mp_${randomId('')}`,
      storeId: ripStore.id,
      ownerId: ripStore.ownerId,
      amountCents: body.amountCents,
      status: 'pending',
      stripeTransferId: '',
      idempotencyKey: `mpayout_${randomId('')}`,
      referenceId: `manual_${randomId('')}`,
      failureReason: '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    payout.idempotencyKey = `mpayout_${payout.id}`;
    store.merchantPayouts.unshift(payout);
    if (body.safetyBufferCents !== undefined) {
      ripStore.liquidity.safetyBufferCents = body.safetyBufferCents;
    }
    return payout;
  });

  try {
    await flushMerchantPayouts(c.env.DB, config, { storeIds: [storeId], maxTransfers: 10 });
  } catch (err) {
    console.warn('Manual merchant payout flush deferred:', (err as Error).message);
  }
  const fresh = await readStore(c.env.DB, (store) => ({
    solvency: computeStoreSolvencyMetrics(store, storeId),
    payout: store.merchantPayouts.find((p) => p.id === queued.id) || queued,
  }));
  return c.json(fresh);
});

merchantRoutes.post('/api/merchant/payouts/flush', async (c) => {
  await enforceRateLimit(c, 'payout_flush', 12);
  const auth = await requireMerchant(c);
  const body = await parseBody(
    c,
    z.object({ storeId: z.string().max(120).optional() }).optional()
  );
  const storeIds = await readStore(c.env.DB, (store) => {
    if (body?.storeId) {
      const s = store.stores.find((st) => st.id === body.storeId);
      if (s && s.ownerId === auth.sub) return [s.id];
      return [];
    }
    return store.stores.filter((s) => s.ownerId === auth.sub).map((s) => s.id);
  });
  const result = await flushMerchantPayouts(c.env.DB, c.get('config'), {
    storeIds,
    maxTransfers: 20,
  });
  const payouts = await readStore(c.env.DB, (store) =>
    store.merchantPayouts
      .filter((p) => storeIds.includes(p.storeId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 50)
  );
  return c.json({ ...result, payouts });
});

merchantRoutes.post('/api/merchant/stores/:storeId/shipments/:shipmentId', async (c) => {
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
  const { userEmail: _email, ...safe } = shipment as any;
  return c.json({ shipment: safe });
});

// Preserve legacy PATCH alias for shipment status updates used by MerchantStudio.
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
  const { userEmail: _email, ...safe } = shipment as any;
  return c.json({ shipment: safe });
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
    // IDOR/tenant guard: merchant may only act on users who have activity in THIS store.
    const hasRelationship = store.pulls.some((p) => p.storeId === storeId && p.userId === userId)
      || store.shipments.some((sh) => sh.storeId === storeId && sh.userId === userId);
    if (!hasRelationship) throw new AppError(404, 'Customer not found.', 'USER_NOT_FOUND');
    const found = store.users.find((u) => u.id === userId);
    if (!found) throw new AppError(404, 'Customer not found.', 'USER_NOT_FOUND');
    found.kycStatus = body.decision;
    found.kycNotes =
      body.decision === 'verified' ? `Verified by ${ripStore.name}` : `Rejected by ${ripStore.name}`;
    // Return only minimal, store-safe fields.
    return {
      id: found.id,
      displayName: found.displayName,
      kycStatus: found.kycStatus,
      kycSubmittedAt: found.kycSubmittedAt,
      createdAt: found.createdAt,
    };
  });
  return c.json({ user });
});

/** Plan lifecycle: cancel/resume at period end, paid->paid item price update, free->paid Checkout, paid->free schedule. */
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
      idempotencyKey: z.string().min(8).max(200).optional(),
    })
  );
  const config = c.get('config');
  const current = await readStore(c.env.DB, (store) => store.stores.find((s) => s.id === storeId));
  if (!current) throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
  assertStoreOwner(c, current, auth);

  const realSub = isRealStripeSubscriptionId(current.stripeSubscriptionId) && Boolean(config.stripeSecretKey);

  if (body.action === 'cancel' || body.action === 'resume') {
    const cancelAtPeriodEnd = body.action === 'cancel';
    if (realSub) {
      const stripe = requireStripe(config);
      if (cancelAtPeriodEnd) {
        await stripe.subscriptions.update(
          current.stripeSubscriptionId!,
          { cancel_at_period_end: true },
          { idempotencyKey: `cancel_${current.stripeSubscriptionId}_${current.currentPeriodEnd}` }
        );
      } else {
        await stripe.subscriptions.update(
          current.stripeSubscriptionId!,
          { cancel_at_period_end: false },
          { idempotencyKey: `resume_${current.stripeSubscriptionId}_${current.currentPeriodEnd}` }
        );
      }
    }
    const updated = await mutateStore(c.env.DB, (data) => {
      const ripStore = data.stores.find((s) => s.id === storeId)!;
      assertStoreOwner(c, ripStore, auth);
      // Keep subscriptionStatus & storefront status live/active until customer.subscription.deleted.
      ripStore.cancelAtPeriodEnd = cancelAtPeriodEnd;
      if (!cancelAtPeriodEnd && ripStore.subscriptionStatus !== 'canceled') {
        if (ripStore.status === 'paused' && ripStore.subscriptionStatus === 'active') ripStore.status = 'live';
      }
      ripStore.updatedAt = new Date().toISOString();
      return ripStore;
    });
    return c.json({ store: redactStoreSecrets(updated) });
  }

  const planTier = body.planTier;
  if (!planTier || !SAAS_PLANS[planTier]) {
    throw new AppError(400, 'Please select a valid plan.', 'INVALID_PLAN');
  }
  const plan = SAAS_PLANS[planTier];

  // Idempotent no-op when already on requested plan and not canceling.
  if (current.planTier === planTier && !body.action) {
    return c.json({ store: redactStoreSecrets(current), plan });
  }
  if (current.planTier === planTier && body.action === 'change') {
    return c.json({ store: redactStoreSecrets(current), plan });
  }

  if (planTier === 'free') {
    // Paid -> free: schedule cancellation at period end (real sub downgrades on deleted webhook).
    if (realSub && current.planTier !== 'free') {
      const stripe = requireStripe(config);
      await stripe.subscriptions.update(
        current.stripeSubscriptionId!,
        {
          cancel_at_period_end: true,
          metadata: { downgradeToFree: 'true' },
        },
        {
          idempotencyKey:
            body.idempotencyKey ||
            `plan_to_free_${current.stripeSubscriptionId}_${current.currentPeriodEnd}`,
        }
      );
      const updated = await mutateStore(c.env.DB, (data) => {
        const ripStore = data.stores.find((s) => s.id === storeId)!;
        ripStore.cancelAtPeriodEnd = true;
        ripStore.updatedAt = new Date().toISOString();
        return ripStore;
      });
      return c.json({ store: redactStoreSecrets(updated), scheduledPlanTier: 'free' });
    }

    if (current.planTier === 'free') {
      return c.json({ store: redactStoreSecrets(current), plan: SAAS_PLANS.free });
    }

    const updated = await mutateStore(c.env.DB, (data) => {
      const ripStore = data.stores.find((s) => s.id === storeId)!;
      const freePlan = SAAS_PLANS.free;
      ripStore.planTier = 'free';
      ripStore.subscriptionStatus = 'active';
      ripStore.status = 'live';
      ripStore.stripeSubscriptionId = `sub_free_${randomId('')}`;
      ripStore.cancelAtPeriodEnd = false;
      ripStore.packPriceCents = HOSTED_PACK_PRICE_CENTS;
      ripStore.customDomain = '';
      ripStore.enabledSetIds = ripStore.enabledSetIds.slice(0, freePlan.maxSetsPerStore);
      ripStore.liquidity.targetMaxEvCents = Math.round(ripStore.packPriceCents * (HOSTED_TARGET_MAX_EV_PCT / 100));
      ripStore.updatedAt = new Date().toISOString();
      return ripStore;
    });
    return c.json({ store: redactStoreSecrets(updated), plan: SAAS_PLANS.free });
  }

  // From here: target planTier is paid ('starter' | 'growth' | 'scale').
  if (current.planTier !== 'free' && current.subscriptionStatus !== 'canceled') {
    // Paid -> paid: update existing subscription item price in place (never a 2nd subscription).
    if (realSub) {
      const stripe = requireStripe(config);
      const freshSub = await stripe.subscriptions.retrieve(current.stripeSubscriptionId!);
      if (freshSub.status === 'canceled' || freshSub.status === 'incomplete_expired') {
        throw new AppError(409, 'Subscription has ended; start a new subscription checkout.', 'SUBSCRIPTION_ENDED');
      }
      const item = freshSub.items.data[0];
      if (!item) throw new AppError(409, 'Subscription has no items to update.', 'SUBSCRIPTION_INVALID');
      const priceId = config.stripePrices[planTier];
      if (!priceId) throw new AppError(503, `Stripe price for ${planTier} is not configured.`, 'STRIPE_NOT_CONFIGURED');

      const updatedSub = await stripe.subscriptions.update(
        current.stripeSubscriptionId!,
        {
          items: [{ id: item.id, price: priceId }],
          proration_behavior: 'create_prorations',
          cancel_at_period_end: false,
          metadata: {
            ...(freshSub.metadata || {}),
            planTier,
            storeId: current.id,
            userId: current.ownerId,
            downgradeToFree: '',
          },
        },
        {
          idempotencyKey:
            body.idempotencyKey ||
            `plan_change_${current.stripeSubscriptionId}_${planTier}_${current.currentPeriodEnd}`,
        }
      );
      await syncStoreFromSubscription(c.env.DB, config, updatedSub, { preferredStoreId: current.id });
      // syncStoreFromSubscription preserves status on manual pause; plan change reactivates to live.
      const storeData = await mutateStore(c.env.DB, (data) => {
        const ripStore = data.stores.find((s) => s.id === storeId)!;
        ripStore.planTier = planTier;
        ripStore.subscriptionStatus = updatedSub.status === 'trialing' ? 'trialing' : updatedSub.status === 'past_due' ? 'past_due' : 'active';
        ripStore.status = 'live';
        ripStore.cancelAtPeriodEnd = false;
        const periodSeconds = subscriptionPeriodEnd(updatedSub);
        if (periodSeconds) ripStore.currentPeriodEnd = new Date(periodSeconds * 1000).toISOString();
        ripStore.updatedAt = new Date().toISOString();
        return redactStoreSecrets(ripStore);
      });
      return c.json({ store: storeData, plan });
    }

    // DEV preview / non-Stripe subscription IDs: local in-place plan change.
    const updated = await mutateStore(c.env.DB, (data) => {
      const ripStore = data.stores.find((s) => s.id === storeId)!;
      ripStore.planTier = planTier;
      ripStore.subscriptionStatus = 'active';
      ripStore.status = 'live';
      ripStore.cancelAtPeriodEnd = false;
      ripStore.enabledSetIds = ripStore.enabledSetIds.slice(0, plan.maxSetsPerStore);
      if (!plan.customDomainEnabled) ripStore.customDomain = '';
      ripStore.updatedAt = new Date().toISOString();
      return redactStoreSecrets(ripStore);
    });
    return c.json({ store: updated, plan });
  }

  // Free -> paid (or reactivation of canceled subscription): requires a verified new Checkout session.
  if (!body.subscriptionSessionId) {
    throw new AppError(
      400,
      'Start a subscription Checkout session to activate a paid plan on this storefront.',
      'CHECKOUT_REQUIRED'
    );
  }

  if (body.subscriptionSessionId.startsWith('cs_dev_')) {
    const subscriptionId = await consumeDevSubscription(
      c,
      body.subscriptionSessionId,
      auth.sub,
      planTier,
      storeId
    );
    try {
      const result = await applySubscriptionToStore(
        c.env.DB,
        {
          sessionId: body.subscriptionSessionId,
          subscriptionId,
          stripeInvoiceId: `in_dev_${body.subscriptionSessionId}`,
          amountCents: plan.monthlyPriceCents,
          periodEnd: new Date(Date.now() + 86400000 * 30).toISOString(),
          planTier,
          userId: auth.sub,
          storeId,
        },
        { storeId, requireOwner: auth.sub }
      );
      return c.json(redactStoreInPayload(result));
    } catch (err) {
      if (err instanceof Error && err.message === 'SUBSCRIPTION_ALREADY_ATTACHED') {
        throw new AppError(409, 'This subscription is already attached to another storefront.', 'SUBSCRIPTION_ALREADY_ATTACHED');
      }
      throw err;
    }
  }

  const verified = await verifySubscriptionSession(
    config,
    body.subscriptionSessionId,
    current.ownerId,
    planTier
  );
  if (!verified || (verified.status !== 'active' && verified.status !== 'trialing')) {
    throw new AppError(402, 'Subscription payment could not be verified.', 'PAYMENT_UNVERIFIED');
  }
  try {
    const result = await applySubscriptionToStore(
      c.env.DB,
      { ...verified, storeId },
      { storeId, requireOwner: current.ownerId }
    );
    return c.json(redactStoreInPayload(result));
  } catch (err) {
    if (err instanceof Error && err.message === 'SUBSCRIPTION_ALREADY_ATTACHED') {
      throw new AppError(409, 'This subscription is already attached to another storefront.', 'SUBSCRIPTION_ALREADY_ATTACHED');
    }
    throw err;
  }
});

async function consumeDevSubscription(
  c: AppContext,
  sessionId: string,
  userId: string,
  planTier: PlanTier,
  storeId: string
): Promise<string> {
  requireDevMode(c);
  const row = await c.env.DB.prepare(
    `SELECT stripe_subscription_id, used FROM dev_checkout_sessions
     WHERE id = ? AND user_id = ? AND kind = 'subscription' AND plan_tier = ?`
  )
    .bind(sessionId, userId, planTier)
    .first<{ stripe_subscription_id: string | null; used: number }>();
  if (!row) {
    throw new AppError(402, 'Preview subscription checkout was not found for this plan.', 'PAYMENT_UNVERIFIED');
  }
  const subscriptionId = row.stripe_subscription_id || `sub_dev_${sessionId}`;
  const claimed = await c.env.DB.prepare(
    `UPDATE dev_checkout_sessions SET used = 1
     WHERE id = ? AND user_id = ? AND kind = 'subscription' AND plan_tier = ? AND used = 0`
  )
    .bind(sessionId, userId, planTier)
    .run();
  if ((claimed.meta?.changes ?? 0) !== 1) {
    // Idempotent retry is only permitted when this exact session is already on this store.
    const attached = await readStore(c.env.DB, (data) =>
      data.stores.some((s) => s.id === storeId && s.stripeSubscriptionId === subscriptionId)
    );
    if (!attached) {
      throw new AppError(409, 'This subscription checkout has already been redeemed.', 'SESSION_REDEEMED');
    }
  }
  return subscriptionId;
}

/** Stripe Billing Customer Portal session on Accounts v2 (`customer_account` + `configuration`). */
merchantRoutes.post('/api/merchant/billing-portal', async (c) => {
  await enforceRateLimit(c, 'billing_portal', 10);
  const auth = await requireMerchant(c);
  const config = c.get('config');
  if (!config.stripeSecretKey) {
    throw new AppError(503, 'Stripe billing portal requires Stripe to be configured.', 'STRIPE_NOT_CONFIGURED');
  }
  if (!config.stripePortalConfigurationId) {
    throw new AppError(
      503,
      'Stripe billing portal configuration ID is not configured (STRIPE_PORTAL_CONFIGURATION_ID).',
      'PORTAL_NOT_CONFIGURED'
    );
  }
  const user = await readStore(c.env.DB, (s) => s.users.find((u) => u.id === auth.sub));
  if (!user) throw new AppError(404, 'Merchant account not found.', 'USER_NOT_FOUND');

  const customer = await ensureCustomerAccount({
    config,
    userId: user.id,
    email: user.email,
    existingAccountId: user.stripeConnectAccountId || '',
  });
  await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === user.id);
    if (found) found.stripeConnectAccountId = customer.accountId;
  });
  const url = await createBillingPortalSession(
    config,
    customer.accountId,
    `${config.origin}/?view=studio`
  );
  return c.json({ url });
});
