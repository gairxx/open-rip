import { Hono } from 'hono';
import { z } from 'zod';
import { randomId } from '../auth.ts';
import {
  computeSetSolvencyMetrics,
  computeSolvencyMetrics,
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeUserForClient,
} from '../db.ts';
import { getConfig } from '../env.ts';
import { createPartnerShippingLabel } from '../logistics.ts';
import { SAAS_PLANS, sanitizeSlug } from '../plans.ts';
import { AppError, enforceRateLimit, parseBody, type AppContext, type AppEnv } from '../security.ts';
import { drawFairSolvencyCard } from '../solvency.ts';
import { createPaymentCheckout, createPayoutTransfer, devPreviewSessionId, ensureConnectAccount } from '../stripe.ts';
import {
  consumeSingleRipPayment,
  fulfillDeposit,
  releaseSingleRipPayment,
  verifyPaymentSession,
  verifySubscriptionSession,
} from '../stripe-fulfillment.ts';
import { getCardsForSet, verifyStockAndPlaceTcgpOrder } from '../tcgplayer.ts';
import type { PlanTier, PullRecord, ShippingAddress, User } from '../types.ts';
import { requireAuth, requireDevMode, touchMonthlyMetric, touchPlatformMonthlyMetric } from './helpers.ts';

export const collectorRoutes = new Hono<AppEnv>();

const MIN_WITHDRAWAL_CENTS = 500;
const MAX_WITHDRAWAL_CENTS = 1_000_000;

const addressSchema = z.object({
  fullName: z.string().trim().min(2).max(80),
  line1: z.string().trim().min(2).max(120),
  line2: z.string().trim().max(120).optional(),
  city: z.string().trim().min(1).max(60),
  state: z.string().trim().min(1).max(40),
  postalCode: z.string().trim().min(2).max(20),
  country: z.string().trim().max(2).optional(),
});

function normalizeAddress(address: z.infer<typeof addressSchema>): ShippingAddress {
  return {
    fullName: address.fullName,
    line1: address.line1,
    line2: address.line2 || '',
    city: address.city,
    state: address.state,
    postalCode: address.postalCode,
    country: (address.country || 'US').toUpperCase(),
  };
}

async function loadProfile(c: AppContext, userId: string) {
  return readStore(c.env.DB, (snapshot) => {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    return {
      user: sanitizeUserForClient(user),
      pulls: snapshot.pulls.filter((p) => p.userId === userId).slice(0, 100),
      shipments: snapshot.shipments.filter((s) => s.userId === userId).slice(0, 100),
      withdrawals: snapshot.withdrawals.filter((w) => w.userId === userId).slice(0, 50),
    };
  });
}

collectorRoutes.get('/api/me', async (c) => {
  const auth = await requireAuth(c);
  if (auth.role === 'admin') return c.json({ role: 'admin', email: auth.email });
  return c.json(await loadProfile(c, auth.sub));
});

collectorRoutes.post('/api/kyc/submit', async (c) => {
  const auth = await requireAuth(c);
  const body = await parseBody(
    c,
    z.object({
      documentType: z.string().trim().min(2).max(60),
      documentLast4: z.string().regex(/^\d{4}$/, 'Last 4 document digits are required.'),
      shippingAddress: addressSchema,
    })
  );
  const user = await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === auth.sub);
    if (!found) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    if (found.kycStatus === 'verified') {
      throw new AppError(409, 'Your identity is already verified.', 'KYC_ALREADY_VERIFIED');
    }
    found.kycDocumentType = body.documentType;
    found.kycDocumentLast4 = body.documentLast4;
    found.kycStatus = 'pending';
    found.kycSubmittedAt = new Date().toISOString();
    found.shippingAddress = normalizeAddress(body.shippingAddress);
    return sanitizeUserForClient(found);
  });
  return c.json({ user });
});

collectorRoutes.put('/api/me/address', async (c) => {
  const auth = await requireAuth(c);
  const address = await parseBody(c, addressSchema);
  const user = await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === auth.sub);
    if (!found) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    found.shippingAddress = normalizeAddress(address);
    return sanitizeUserForClient(found);
  });
  return c.json({ user });
});

collectorRoutes.post('/api/stripe/checkout', async (c) => {
  await enforceRateLimit(c, 'stripe_checkout', 15);
  const auth = await requireAuth(c);
  const body = await parseBody(
    c,
    z.object({
      purpose: z.enum(['deposit', 'single_rip', 'store_reserve']).default('deposit'),
      amountCents: z.number().int().optional(),
      groupId: z.number().int().positive().optional(),
      storeSlug: z.string().optional(),
    })
  );
  const storeSlug = body.storeSlug ? sanitizeSlug(body.storeSlug) : '';
  const config = c.get('config');

  const lookup = await readStore(c.env.DB, (snapshot) => ({
    user: snapshot.users.find((u) => u.id === auth.sub),
    targetStore: storeSlug
      ? snapshot.stores.find((s) => s.slug === storeSlug)
      : snapshot.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || snapshot.stores[0],
  }));
  if (!lookup.user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  if (!lookup.targetStore || lookup.targetStore.status !== 'live') {
    throw new AppError(404, 'This storefront is currently paused.', 'STORE_UNAVAILABLE');
  }

  const amountCents =
    body.purpose === 'single_rip'
      ? lookup.targetStore.packPriceCents
      : Math.round(body.amountCents || 0);
  if (body.purpose !== 'single_rip' && (amountCents < 500 || amountCents > 100000)) {
    throw new AppError(400, 'Amount must be between $5.00 and $1,000.00.', 'INVALID_AMOUNT');
  }

  const storeStripeKey =
    (lookup.targetStore.planTier !== 'free' ? lookup.targetStore.stripeSecretKey : '') ||
    config.stripeSecretKey;
  // DEV mode preview checkout: no Stripe credentials required and never available in production.
  if (config.devMode && !storeStripeKey) {
    const sessionId = devPreviewSessionId(body.purpose);
    await c.env.DB.prepare(
      `INSERT INTO dev_checkout_sessions
       (id, user_id, kind, amount_cents, purpose, group_id, plan_tier, stripe_subscription_id, used, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?)`
    )
      .bind(
        sessionId,
        auth.sub,
        body.purpose === 'store_reserve' ? 'deposit' : body.purpose,
        amountCents,
        body.purpose,
        body.groupId ?? null,
        new Date().toISOString()
      )
      .run();
    return c.json({
      mode: 'preview_checkout',
      sessionId,
      amountCents,
      purpose: body.purpose,
      storeId: lookup.targetStore.id,
      storeSlug: lookup.targetStore.slug,
    });
  }

  if (!storeStripeKey) {
    throw new AppError(503, 'Stripe payments are not configured for this store. Add your Stripe keys in the Store Builder.', 'STRIPE_NOT_CONFIGURED');
  }

  const session = await createPaymentCheckout({
    config,
    stripeSecretKey: storeStripeKey,
    userEmail: lookup.user.email,
    userId: lookup.user.id,
    amountCents,
    purpose: body.purpose,
    storeId: lookup.targetStore.id,
    storeName: lookup.targetStore.name,
    groupId: body.groupId,
  });
  return c.json({ ...session, amountCents, purpose: body.purpose });
});

collectorRoutes.post('/api/stripe/confirm-deposit', async (c) => {
  await enforceRateLimit(c, 'stripe_confirm', 20);
  const auth = await requireAuth(c);
  const body = await parseBody(c, z.object({ sessionId: z.string().min(1).max(200) }));
  const config = c.get('config');

  if (body.sessionId.startsWith('cs_dev_')) {
    requireDevMode(c);
    const row = await c.env.DB.prepare(
      `UPDATE dev_checkout_sessions SET used = 1
       WHERE id = ? AND user_id = ? AND kind = 'deposit' AND used = 0`
    )
      .bind(body.sessionId, auth.sub)
      .run();
    if ((row.meta?.changes ?? 0) !== 1) {
      throw new AppError(409, 'This checkout session has already been redeemed.', 'SESSION_REDEEMED');
    }
    const devRow = await c.env.DB.prepare('SELECT amount_cents FROM dev_checkout_sessions WHERE id = ?')
      .bind(body.sessionId)
      .first<{ amount_cents: number }>();
    const creditCents = Number(devRow?.amount_cents || 0);
    if (creditCents < 500 || creditCents > 100000) {
      throw new AppError(400, 'Invalid preview deposit amount.', 'INVALID_AMOUNT');
    }
    const user = await mutateStore(c.env.DB, (store) => {
      const found = store.users.find((u) => u.id === auth.sub);
      if (!found) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
      found.balanceCents += creditCents;
      store.liquidity.treasuryReserveCents += creditCents;
      const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
      if (flagship) flagship.liquidity.treasuryReserveCents += creditCents;
      const nowIso = new Date().toISOString();
      store.liquidity.lastUpdatedAt = nowIso;
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'stripe_deposit',
        amountCents: creditCents,
        userId: found.id,
        referenceId: body.sessionId,
        description: `DEV preview deposit ($${(creditCents / 100).toFixed(2)})`,
        createdAt: nowIso,
      });
      return sanitizeUserForClient(found);
    });
    return c.json({ user, duplicate: false });
  }

  const depositLookup = await readStore(c.env.DB, (snapshot) => snapshot.stores.find((s) => s.id === FLAGSHIP_STORE_ID || s.status === 'live'));
  const storeStripeKey = (depositLookup && depositLookup.planTier !== 'free' ? depositLookup.stripeSecretKey : '') || undefined;
  const verified = await verifyPaymentSession(config, body.sessionId, auth.sub, storeStripeKey);
  if (!verified || verified.purpose !== 'deposit') {
    throw new AppError(402, 'Stripe deposit payment has not been completed.', 'PAYMENT_UNVERIFIED');
  }
  if (verified.amountCents < 500 || verified.amountCents > 100000) {
    throw new AppError(400, 'Invalid verified deposit amount.', 'INVALID_AMOUNT');
  }
  const result = await fulfillDeposit(c.env.DB, verified);
  if (!result.user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  return c.json(result);
});

collectorRoutes.post('/api/rip', async (c) => {
  await enforceRateLimit(c, 'rip', 30);
  const auth = await requireAuth(c);
  const body = await parseBody(
    c,
    z.object({
      groupId: z.number().int().positive(),
      storeSlug: z.string().optional(),
      paymentSource: z.enum(['wallet', 'stripe']).default('wallet'),
      stripeSessionId: z.string().max(200).optional(),
    })
  );
  const config = c.get('config');
  const storeSlug = body.storeSlug ? sanitizeSlug(body.storeSlug) : '';

  let verifiedPaymentIntent: string | undefined;
  let devPreviewRip = false;
  if (body.paymentSource === 'stripe') {
    if (!body.stripeSessionId) {
      throw new AppError(400, 'Missing Stripe payment verification.', 'MISSING_SESSION');
    }
    if (body.stripeSessionId.startsWith('cs_dev_')) {
      requireDevMode(c);
      const claimed = await c.env.DB.prepare(
        `UPDATE dev_checkout_sessions SET used = 1
         WHERE id = ? AND user_id = ? AND kind = 'single_rip' AND used = 0`
      )
        .bind(body.stripeSessionId, auth.sub)
        .run();
      if ((claimed.meta?.changes ?? 0) !== 1) {
        throw new AppError(409, 'This preview payment has already been redeemed.', 'SESSION_REDEEMED');
      }
      devPreviewRip = true;
      verifiedPaymentIntent = body.stripeSessionId;
    } else {
      const ripStoreLookup = await readStore(c.env.DB, (snapshot) => (storeSlug ? snapshot.stores.find((s)=>s.slug===storeSlug) : snapshot.stores.find((s)=>s.id===FLAGSHIP_STORE_ID) || snapshot.stores[0]));
      const verified = await verifyPaymentSession(config, body.stripeSessionId, auth.sub, (ripStoreLookup && ripStoreLookup.planTier !== 'free' ? ripStoreLookup.stripeSecretKey : '') || undefined);
      if (!verified || verified.purpose !== 'single_rip') {
        throw new AppError(402, 'Stripe payment was not completed.', 'PAYMENT_UNVERIFIED');
      }
      if (verified.groupId && verified.groupId !== body.groupId) {
        throw new AppError(400, 'Stripe payment set does not match the requested set.', 'SET_MISMATCH');
      }
      verifiedPaymentIntent = verified.paymentIntentId;
    }
  }

  // Reserve the verified payment intent before the atomic rip mutation so a
  // concurrent request cannot redeem the same Stripe charge twice.
  if (verifiedPaymentIntent && !devPreviewRip) {
    const reserved = await consumeSingleRipPayment(c.env.DB, verifiedPaymentIntent, auth.sub);
    if (!reserved) {
      throw new AppError(409, 'This Stripe payment has already been redeemed.', 'DUPLICATE_STRIPE_RIP');
    }
  }

  // Load cards outside the D1 mutation to keep the lease short.
  const { set, cards } = await getCardsForSet(body.groupId, config.tcgp);

  try {
    const result = await mutateStore(c.env.DB, (store) => {
      const user = store.users.find((u) => u.id === auth.sub);
      if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');

      const ripStore =
        (storeSlug ? store.stores.find((s) => s.slug === storeSlug) : null) ||
        store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) ||
        store.stores[0];
      if (!ripStore || ripStore.status !== 'live' || ripStore.subscriptionStatus === 'canceled') {
        throw new AppError(404, 'This storefront is currently paused.', 'STORE_UNAVAILABLE');
      }

      const plan = SAAS_PLANS[ripStore.planTier] || SAAS_PLANS.starter;
      if (ripStore.enabledSetIds.length > 0 && !ripStore.enabledSetIds.includes(set.groupId)) {
        throw new AppError(400, 'This trading card set is not enabled on this storefront.', 'SET_DISABLED');
      }
      const packCostCents = ripStore.packPriceCents;

      if (body.paymentSource === 'wallet') {
        if (user.balanceCents < packCostCents) {
          throw new AppError(402, 'Insufficient wallet balance. Deposit or pay via Stripe.', 'INSUFFICIENT_BALANCE');
        }
        user.balanceCents -= packCostCents;
      } else if (verifiedPaymentIntent) {
        if (store.pulls.some((p) => p.stripePaymentId === verifiedPaymentIntent)) {
          throw new AppError(409, 'This Stripe payment has already been redeemed.', 'DUPLICATE_STRIPE_RIP');
        }
        ripStore.liquidity.treasuryReserveCents += packCostCents;
        if (ripStore.id === FLAGSHIP_STORE_ID) {
          store.liquidity.treasuryReserveCents += packCostCents;
        }
      }

      const metrics = computeStoreSolvencyMetrics(store, ripStore.id);
      const setMetrics = computeSetSolvencyMetrics(store, set.groupId, ripStore.id);
      const { card, evaluation, cardProbability } = drawFairSolvencyCard(
        cards,
        setMetrics.effectiveMaxPayoutCents,
        metrics.targetMaxEvCents
      );

      const nowIso = new Date().toISOString();
      const pull: PullRecord = {
        id: `pull_${randomId('')}`,
        storeId: ripStore.id,
        userId: user.id,
        userEmail: user.email,
        groupId: set.groupId,
        setName: set.name,
        card,
        packCostCents,
        paymentSource: body.paymentSource,
        stripePaymentId: verifiedPaymentIntent,
        status: 'pulled',
        maxAffordableAtPullCents: setMetrics.effectiveMaxPayoutCents,
        expectedValueAtPullCents: evaluation.expectedValueCents,
        fairOddsProbability: cardProbability,
        createdAt: nowIso,
      };

      const platformFeeCents = Math.round(packCostCents * (plan.platformFeePct / 100));
      const merchantNetCents = Math.max(0, packCostCents - platformFeeCents);
      store.pulls.unshift(pull);
      ripStore.liquidity.totalRevenueCents += merchantNetCents;
      ripStore.liquidity.lastUpdatedAt = nowIso;
      ripStore.updatedAt = nowIso;

      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.grossSalesCents += packCostCents;
      storeMonth.buybackAndFulfillmentCents += platformFeeCents;
      storeMonth.ripsCount += 1;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;

      if (ripStore.id === FLAGSHIP_STORE_ID) {
        store.liquidity.totalRevenueCents += merchantNetCents;
        store.liquidity.lastUpdatedAt = nowIso;
        const platformMonth = touchPlatformMonthlyMetric(store);
        platformMonth.grossSalesCents += packCostCents;
        platformMonth.buybackAndFulfillmentCents += platformFeeCents;
        platformMonth.ripsCount += 1;
        platformMonth.netProfitCents =
          platformMonth.grossSalesCents - platformMonth.buybackAndFulfillmentCents;
      }

      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: ripStore.id,
        type: 'pack_rip_revenue',
        amountCents: merchantNetCents,
        userId: user.id,
        referenceId: pull.id,
        description: `${ripStore.name} $${(packCostCents / 100).toFixed(2)} rip in ${set.name} (${card.name}) · ${plan.platformFeePct}% platform fee`,
        createdAt: nowIso,
      });

      return { pull, user: sanitizeUserForClient(user) };
    });

    return c.json(result, 201);
  } catch (err) {
    if (verifiedPaymentIntent && !devPreviewRip) {
      await releaseSingleRipPayment(c.env.DB, verifiedPaymentIntent);
    }
    if (devPreviewRip && !(err instanceof AppError)) {
      await c.env.DB.prepare('UPDATE dev_checkout_sessions SET used = 0 WHERE id = ?')
        .bind(body.stripeSessionId)
        .run();
    }
    throw err;
  }
});

collectorRoutes.post('/api/pulls/:id/sell', async (c) => {
  const auth = await requireAuth(c);
  const pullId = c.req.param('id');
  const result = await mutateStore(c.env.DB, (store) => {
    const pull = store.pulls.find((p) => p.id === pullId);
    if (!pull) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
    if (pull.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
    if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
      throw new AppError(409, 'This card has already been sold or shipped.', 'INVALID_STATUS');
    }
    const user = store.users.find((u) => u.id === pull.userId);
    if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');

    const creditCents = pull.card.marketPriceCents;
    user.balanceCents += creditCents;
    pull.status = 'sold_back';
    pull.resolvedAt = new Date().toISOString();

    const ripStore = store.stores.find((s) => s.id === pull.storeId);
    if (ripStore) {
      ripStore.liquidity.totalPayoutsCents += creditCents;
      ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.buybackAndFulfillmentCents += creditCents;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
    }
    store.liquidity.totalPayoutsCents += creditCents;
    store.liquidity.lastUpdatedAt = pull.resolvedAt;
    const platformMonth = touchPlatformMonthlyMetric(store);
    platformMonth.buybackAndFulfillmentCents += creditCents;
    platformMonth.netProfitCents =
      platformMonth.grossSalesCents - platformMonth.buybackAndFulfillmentCents;

    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: pull.storeId,
      type: 'buyback_credit',
      amountCents: creditCents,
      userId: user.id,
      referenceId: pull.id,
      description: `Instant buyback: ${pull.card.name} ($${(creditCents / 100).toFixed(2)})`,
      createdAt: pull.resolvedAt,
    });
    return { pull, user: sanitizeUserForClient(user) };
  });
  return c.json(result);
});

collectorRoutes.post('/api/pulls/:id/vault', async (c) => {
  const auth = await requireAuth(c);
  const pullId = c.req.param('id');
  const pull = await mutateStore(c.env.DB, (store) => {
    const found = store.pulls.find((p) => p.id === pullId);
    if (!found) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
    if (found.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
    if (found.status === 'pulled') found.status = 'vaulted';
    return found;
  });
  return c.json({ pull });
});

collectorRoutes.post('/api/pulls/:id/ship', async (c) => {
  await enforceRateLimit(c, 'ship', 10);
  const auth = await requireAuth(c);
  const pullId = c.req.param('id');
  const body = await parseBody(c, z.object({ shippingAddress: addressSchema.optional() }));
  const config = c.get('config');
  const overrideAddress = body.shippingAddress ? normalizeAddress(body.shippingAddress) : undefined;

  const precheck = await readStore(c.env.DB, (store) => {
    const pull = store.pulls.find((p) => p.id === pullId);
    if (!pull) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
    if (pull.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
    if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
      throw new AppError(409, 'This card has already been resolved.', 'INVALID_STATUS');
    }
    const user = store.users.find((u) => u.id === pull.userId);
    if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    if (user.kycStatus !== 'verified') {
      throw new AppError(403, 'Identity verification (KYC) must be approved before physical shipping.', 'KYC_REQUIRED');
    }
    const address = overrideAddress || user.shippingAddress;
    if (!address?.line1 || !address.city || !address.postalCode) {
      throw new AppError(400, 'Complete shipping address is required.', 'ADDRESS_REQUIRED');
    }
    return { pull, user, address };
  });

  const tcgpOrder = await verifyStockAndPlaceTcgpOrder(precheck.pull.card, config.tcgp);
  if (!tcgpOrder.verified) {
    throw new AppError(409, 'Real-time TCGplayer stock check failed. You may sell for market value instead.', 'STOCK_UNAVAILABLE');
  }

  const shipment = await createPartnerShippingLabel({
    shippoApiKey: config.shippoApiKey,
    storeId: precheck.pull.storeId,
    pullId: precheck.pull.id,
    userId: precheck.user.id,
    userEmail: precheck.user.email,
    card: precheck.pull.card,
    shippingAddress: precheck.address,
    tcgpOrderId: tcgpOrder.tcgpOrderId,
    tcgpStockVerified: tcgpOrder.verified,
    tcgpWholesaleCostCents: tcgpOrder.wholesaleCostCents,
  });

  const result = await mutateStore(c.env.DB, (store) => {
    const pull = store.pulls.find((p) => p.id === pullId);
    const user = store.users.find((u) => u.id === auth.sub);
    if (!pull || !user) throw new AppError(404, 'Pull not found.', 'NOT_FOUND');
    if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
      throw new AppError(409, 'This card has already been resolved.', 'INVALID_STATUS');
    }
    if (overrideAddress) user.shippingAddress = overrideAddress;

    pull.status = 'shipping_requested';
    pull.shipmentId = shipment.id;
    pull.resolvedAt = new Date().toISOString();

    const taggedShipment = { ...shipment, storeId: pull.storeId };
    store.shipments.unshift(taggedShipment);
    const totalCostCents = taggedShipment.tcgpWholesaleCostCents + taggedShipment.postageCostCents;

    const ripStore = store.stores.find((s) => s.id === pull.storeId);
    if (ripStore) {
      ripStore.liquidity.totalFulfillmentSpendCents += totalCostCents;
      ripStore.liquidity.treasuryReserveCents = Math.max(
        0,
        ripStore.liquidity.treasuryReserveCents - totalCostCents
      );
      ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.buybackAndFulfillmentCents += totalCostCents;
      storeMonth.shipmentsCount += 1;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
    }
    store.liquidity.totalFulfillmentSpendCents += totalCostCents;
    store.liquidity.treasuryReserveCents = Math.max(
      0,
      store.liquidity.treasuryReserveCents - totalCostCents
    );
    store.liquidity.lastUpdatedAt = pull.resolvedAt;
    const platformMonth = touchPlatformMonthlyMetric(store);
    platformMonth.buybackAndFulfillmentCents += totalCostCents;
    platformMonth.shipmentsCount += 1;
    platformMonth.netProfitCents =
      platformMonth.grossSalesCents - platformMonth.buybackAndFulfillmentCents;

    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: pull.storeId,
      type: 'fulfillment_cost',
      amountCents: -totalCostCents,
      userId: user.id,
      referenceId: taggedShipment.id,
      description: `TCGplayer order ${taggedShipment.tcgpOrderId} + ${taggedShipment.carrier} label ${taggedShipment.labelId}`,
      createdAt: pull.resolvedAt,
    });
    return { pull, shipment, user: sanitizeUserForClient(user) };
  });
  return c.json(result, 201);
});

/** Stripe Connect onboarding for collector cash withdrawals. */
collectorRoutes.post('/api/stripe/connect', async (c) => {
  const auth = await requireAuth(c);
  const config = c.get('config');
  if (!config.stripeSecretKey) {
    if (config.devMode) {
      return c.json({ mode: 'preview', payoutsEnabled: true, onboardingUrl: null });
    }
    throw new AppError(503, 'Stripe payouts are not configured.', 'STRIPE_NOT_CONFIGURED');
  }
  const user = await readStore(c.env.DB, (store) => store.users.find((u) => u.id === auth.sub));
  if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  if (user.kycStatus !== 'verified') {
    throw new AppError(403, 'Complete identity verification before setting up payouts.', 'KYC_REQUIRED');
  }
  const result = await ensureConnectAccount({
    config,
    userId: user.id,
    email: user.email,
    existingAccountId: user.stripeConnectAccountId || '',
  });
  await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === auth.sub);
    if (found) {
      found.stripeConnectAccountId = result.accountId;
      found.connectPayoutsEnabled = result.payoutsEnabled;
    }
  });
  return c.json(result);
});

collectorRoutes.post('/api/withdrawals', async (c) => {
  await enforceRateLimit(c, 'withdrawal', 6);
  const auth = await requireAuth(c);
  const body = await parseBody(
    c,
    z.object({
      amountCents: z.number().int(),
      destinationLabel: z.string().trim().max(80).optional(),
    })
  );
  const config = c.get('config');
  const amountCents = body.amountCents;
  if (amountCents < MIN_WITHDRAWAL_CENTS || amountCents > MAX_WITHDRAWAL_CENTS) {
    throw new AppError(400, 'Minimum withdrawal limit is $5.00.', 'INVALID_AMOUNT');
  }
  const destinationLabel = body.destinationLabel || 'Connected Bank / Debit via Stripe';

  const user = await readStore(c.env.DB, (store) => store.users.find((u) => u.id === auth.sub));
  if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  if (user.kycStatus !== 'verified') {
    throw new AppError(403, 'Account verification (KYC) is required before withdrawing funds.', 'KYC_REQUIRED');
  }
  if (user.balanceCents < amountCents) {
    throw new AppError(400, 'Requested withdrawal exceeds available wallet balance.', 'INSUFFICIENT_BALANCE');
  }

  let transferId: string;
  let status: 'processing' | 'completed';
  if (config.devMode && !config.stripeSecretKey) {
    transferId = `tr_dev_${randomId('')}`;
    status = 'completed';
  } else {
    if (!config.stripeSecretKey) {
      throw new AppError(503, 'Stripe payouts are not configured.', 'STRIPE_NOT_CONFIGURED');
    }
    if (!user.stripeConnectAccountId || !user.connectPayoutsEnabled) {
      const onboarding = await ensureConnectAccount({
        config,
        userId: user.id,
        email: user.email,
        existingAccountId: user.stripeConnectAccountId || '',
      });
      await mutateStore(c.env.DB, (store) => {
        const found = store.users.find((u) => u.id === auth.sub);
        if (found) found.stripeConnectAccountId = onboarding.accountId;
      });
      throw new AppError(
        402,
        'Complete Stripe Connect onboarding before withdrawing funds.',
        'CONNECT_ONBOARDING_REQUIRED'
      );
    }
    const platform = await readStore(c.env.DB, computeSolvencyMetrics);
    if (platform.treasuryReserveCents < amountCents) {
      throw new AppError(409, 'Platform treasury liquidity is temporarily insufficient.', 'INSUFFICIENT_TREASURY');
    }
    transferId = await createPayoutTransfer({
      config,
      destinationAccountId: user.stripeConnectAccountId,
      amountCents,
      withdrawalId: `wd_${randomId('')}`,
    });
    status = 'completed';
  }

  const withdrawalId = `wd_${randomId('')}`;
  const result = await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === auth.sub);
    if (!found) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    if (found.balanceCents < amountCents) {
      throw new AppError(400, 'Requested withdrawal exceeds available wallet balance.', 'INSUFFICIENT_BALANCE');
    }
    found.balanceCents -= amountCents;
    store.liquidity.treasuryReserveCents = Math.max(
      0,
      store.liquidity.treasuryReserveCents - amountCents
    );
    const nowIso = new Date().toISOString();
    const withdrawal = {
      id: withdrawalId,
      userId: found.id,
      userEmail: found.email,
      amountCents,
      destinationLabel,
      stripeTransferId: transferId,
      status,
      createdAt: nowIso,
    };
    store.withdrawals.unshift(withdrawal);
    store.ledger.unshift({
      id: `led_${randomId('')}`,
      type: 'withdrawal_payout',
      amountCents: -amountCents,
      userId: found.id,
      referenceId: withdrawal.id,
      description: `Stripe payout ($${(amountCents / 100).toFixed(2)}) to ${destinationLabel}`,
      createdAt: nowIso,
    });
    return { withdrawal, user: sanitizeUserForClient(found) };
  });
  return c.json(result, 201);
});

/** DEV_MODE-only convenience credit; returns 404 in production. */
collectorRoutes.post('/api/debug/test-credit', async (c) => {
  requireDevMode(c);
  const auth = await requireAuth(c);
  const body = await parseBody(
    c,
    z.object({ amountCents: z.number().int().min(100).max(50000).default(2500) })
  );
  const result = await mutateStore(c.env.DB, (store) => {
    const user = store.users.find((u) => u.id === auth.sub);
    if (!user) throw new AppError(404, 'Collector account not found.', 'USER_NOT_FOUND');
    user.balanceCents += body.amountCents;
    store.liquidity.treasuryReserveCents += body.amountCents;
    const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
    if (flagship) flagship.liquidity.treasuryReserveCents += body.amountCents;
    const nowIso = new Date().toISOString();
    store.liquidity.lastUpdatedAt = nowIso;
    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: FLAGSHIP_STORE_ID,
      type: 'stripe_deposit',
      amountCents: body.amountCents,
      userId: user.id,
      referenceId: `DEBUG-CREDIT-${randomId('').toUpperCase()}`,
      description: `DEV test credit ($${(body.amountCents / 100).toFixed(2)}) for ${user.email}`,
      createdAt: nowIso,
    });
    return {
      user: sanitizeUserForClient(user),
      creditedCents: body.amountCents,
      solvency: computeSolvencyMetrics(store),
    };
  });
  return c.json(result, 201);
});

// Re-exported for callers that need to verify a subscription checkout session.
export { verifySubscriptionSession };
