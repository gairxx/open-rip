import { Hono } from 'hono';
import { z } from 'zod';
import { MERCHANT_COOKIE, randomId } from '../auth.ts';
import {
  computeSetSolvencyMetrics,
  computeSolvencyMetrics,
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeUserForClient,
} from '../db.ts';
import type { AppConfig } from '../env.ts';
import { createPartnerShippingLabel } from '../logistics.ts';
import {
  flushMerchantPayouts,
  executeWalletWithdrawal,
  queueMerchantSurplusPayouts,
} from '../payouts.ts';
import { SAAS_PLANS, sanitizeSlug } from '../plans.ts';
import {
  applyFreePlayClaimToStore,
  freePlayClaimPrice,
  isUnclaimedFreePlayPull,
} from '../free-play.ts';
import { AppError, enforceRateLimit, parseBody, type AppContext, type AppEnv } from '../security.ts';
import { drawFairSolvencyCard, drawFreePlayShowcaseCard } from '../solvency.ts';
import {
  createPaymentCheckout,
  createAccountOnboardingLink,
  devPreviewSessionId,
  ensureRecipientAccount,
  isRecipientTransfersActive,
  isStripeMissingResourceError,
  retrieveV2Account,
} from '../stripe.ts';
import {
  consumeSingleRipPayment,
  fulfillDeposit,
  fulfillFreePlayClaimPayment,
  fulfillSingleRipPaymentWebhook,
  fulfillStoreReserve,
  releaseSingleRipPayment,
  verifyPaymentSession,
} from '../stripe-fulfillment.ts';
import { getCardsForSet, verifyStockAndPlaceTcgpOrder } from '../tcgplayer.ts';
import type { PullRecord, ShippingAddress, StoreData } from '../types.ts';
import { requireAnyAuth, requireDevMode, touchMonthlyMetric, touchPlatformMonthlyMetric } from './helpers.ts';

export const collectorRoutes = new Hono<AppEnv>();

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

function syncPoolMirror(data: StoreData, nowIso = new Date().toISOString()) {
  const flagship = data.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
  if (flagship) {
    flagship.liquidity.treasuryReserveCents = data.liquidity.treasuryReserveCents;
    flagship.liquidity.lastUpdatedAt = nowIso;
  }
  data.liquidity.lastUpdatedAt = nowIso;
}

function isDevPreview(config: AppConfig): boolean {
  return config.devMode && !config.stripeSecretKey;
}

async function refreshUserConnectStatus(db: D1Database, config: AppConfig, userId: string) {
  if (!config.stripeSecretKey) return;
  const accountId = await readStore(
    db,
    (data) => data.users.find((u) => u.id === userId)?.stripeConnectAccountId || ''
  );
  if (!accountId) return;
  try {
    const account = await retrieveV2Account(config, accountId);
    const active = isRecipientTransfersActive(account);
    await mutateStore(db, (data) => {
      const u = data.users.find((x) => x.id === userId);
      if (u) {
        u.connectPayoutsEnabled = active;
        u.stripeConnectAccountId = account.id;
      }
    });
  } catch (err) {
    if (isStripeMissingResourceError(err)) {
      await mutateStore(db, (data) => {
        const u = data.users.find((x) => x.id === userId);
        if (u) u.connectPayoutsEnabled = false;
      });
    }
  }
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
      merchantPayouts: snapshot.merchantPayouts.filter((p) => p.ownerId === userId).slice(0, 50),
    };
  });
}

collectorRoutes.get('/api/me', async (c) => {
  const auth = await requireAnyAuth(c);
  if (auth.role === 'admin') return c.json({ role: 'admin', email: auth.email });
  await refreshUserConnectStatus(c.env.DB, c.get('config'), auth.sub);
  return c.json(await loadProfile(c, auth.sub));
});

collectorRoutes.post('/api/kyc/submit', async (c) => {
  const auth = await requireAnyAuth(c);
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
  const auth = await requireAnyAuth(c);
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
  const body = await parseBody(
    c,
    z.object({
      purpose: z.enum(['deposit', 'single_rip', 'store_reserve', 'free_play_claim']).default('deposit'),
      amountCents: z.number().int().optional(),
      groupId: z.number().int().positive().optional(),
      pullId: z.string().max(120).optional(),
      storeSlug: z.string().optional(),
      idempotencyKey: z.string().min(8).max(200).optional(),
      preferRole: z.enum(['collector', 'merchant']).optional(),
    })
  );
  const auth = await requireAnyAuth(c, body.preferRole || (body.purpose === 'store_reserve' ? 'merchant' : 'collector'));
  const storeSlug = body.storeSlug ? sanitizeSlug(body.storeSlug) : '';
  const config = c.get('config');

  const lookup = await readStore(c.env.DB, (snapshot) => {
    const pull =
      body.purpose === 'free_play_claim' && body.pullId
        ? snapshot.pulls.find((p) => p.id === body.pullId)
        : undefined;
    const pullStore = pull ? snapshot.stores.find((s) => s.id === pull.storeId) : undefined;
    return {
      user: snapshot.users.find((u) => u.id === auth.sub),
      pull,
      targetStore:
        pullStore ||
        (storeSlug
          ? snapshot.stores.find((s) => s.slug === storeSlug)
          : snapshot.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || snapshot.stores[0]),
    };
  });
  if (!lookup.user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  if (!lookup.targetStore) {
    throw new AppError(404, 'Storefront not found.', 'STORE_UNAVAILABLE');
  }
  if (
    lookup.targetStore.status !== 'live' &&
    body.purpose !== 'store_reserve' &&
    body.purpose !== 'free_play_claim'
  ) {
    throw new AppError(404, 'This storefront is currently paused.', 'STORE_UNAVAILABLE');
  }

  if (body.purpose === 'free_play_claim') {
    const pull = lookup.pull;
    if (!pull || pull.pullKind !== 'free_play') {
      throw new AppError(404, 'Free Play pull not found.', 'PULL_NOT_FOUND');
    }
    if (pull.userId !== auth.sub) {
      throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
    }
    if (!isUnclaimedFreePlayPull(pull)) {
      throw new AppError(
        409,
        'This Free Play pull has already been claimed or resolved.',
        'CLAIM_NOT_AVAILABLE'
      );
    }
  }

  if (body.purpose === 'store_reserve') {
    if (lookup.targetStore.ownerId !== auth.sub && auth.role !== 'admin') {
      throw new AppError(403, 'You can only fund reserves for storefronts you own.', 'FORBIDDEN');
    }
    if (lookup.targetStore.planTier === 'free') {
      throw new AppError(
        403,
        'Hosted free storefronts use GrailRip-managed reserves.',
        'UPGRADE_REQUIRED'
      );
    }
  }

  const claimPull = body.purpose === 'free_play_claim' ? lookup.pull! : undefined;
  const amountCents =
    body.purpose === 'single_rip'
      ? lookup.targetStore.packPriceCents
      : claimPull
        ? freePlayClaimPrice(claimPull)
        : Math.round(body.amountCents || 0);
  const maxAmount = body.purpose === 'store_reserve' ? 10_000_000 : 100_000;
  if (claimPull) {
    if (amountCents < 50) {
      throw new AppError(
        400,
        'Cards under $0.50 must be claimed with wallet balance (Stripe minimum charge is $0.50).',
        'CLAIM_BELOW_STRIPE_MINIMUM'
      );
    }
    if (amountCents > maxAmount) {
      throw new AppError(400, 'Claim amount exceeds the maximum allowed.', 'INVALID_AMOUNT');
    }
  } else if (body.purpose !== 'single_rip' && (amountCents < 500 || amountCents > maxAmount)) {
    throw new AppError(
      400,
      `Amount must be between $5.00 and $${(maxAmount / 100).toFixed(0)}.`,
      'INVALID_AMOUNT'
    );
  }

  // DEV preview mode: no Stripe key required, only used when explicitly in devMode without Stripe.
  if (isDevPreview(config)) {
    const sessionId = devPreviewSessionId(body.purpose);
    await c.env.DB.prepare(
      `INSERT INTO dev_checkout_sessions
       (id, user_id, kind, amount_cents, purpose, group_id, plan_tier, stripe_subscription_id, used, created_at, pull_id)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?)`
    )
      .bind(
        sessionId,
        auth.sub,
        body.purpose === 'store_reserve' || body.purpose === 'free_play_claim' ? 'deposit' : body.purpose,
        amountCents,
        body.purpose,
        claimPull ? claimPull.groupId : body.purpose === 'store_reserve' ? null : (body.groupId ?? null),
        new Date().toISOString(),
        claimPull ? claimPull.id : null
      )
      .run();
    return c.json({
      mode: 'preview_checkout',
      sessionId,
      amountCents,
      purpose: body.purpose,
      pullId: claimPull?.id,
      storeId: lookup.targetStore.id,
      storeSlug: lookup.targetStore.slug,
    });
  }

  if (!config.stripeSecretKey) {
    throw new AppError(
      503,
      'Platform Stripe payments are not configured.',
      'STRIPE_NOT_CONFIGURED'
    );
  }

  const session = await createPaymentCheckout({
    config,
    userEmail: lookup.user.email,
    userId: lookup.user.id,
    amountCents,
    purpose: body.purpose,
    storeId: lookup.targetStore.id,
    storeSlug: lookup.targetStore.slug,
    storeName: lookup.targetStore.name,
    groupId: claimPull ? claimPull.groupId : body.purpose === 'single_rip' ? body.groupId : undefined,
    pullId: claimPull?.id,
    claimCardName: claimPull?.card.name,
    idempotencyKey: body.idempotencyKey,
  });
  return c.json({
    ...session,
    amountCents,
    purpose: body.purpose,
    pullId: claimPull?.id,
    storeId: lookup.targetStore.id,
    storeSlug: lookup.targetStore.slug,
  });
});

collectorRoutes.post('/api/stripe/confirm-deposit', async (c) => {
  await enforceRateLimit(c, 'stripe_confirm', 20);
  const body = await parseBody(
    c,
    z.object({
      sessionId: z.string().min(1).max(200),
      storeId: z.string().max(120).optional(),
      preferRole: z.enum(['collector', 'merchant']).optional(),
    })
  );
  const auth = await requireAnyAuth(c, body.preferRole || 'collector');
  const config = c.get('config');

  if (body.sessionId.startsWith('cs_dev_')) {
    requireDevMode(c);
    const devRow = await c.env.DB.prepare(
      'SELECT amount_cents, purpose FROM dev_checkout_sessions WHERE id = ? AND user_id = ? AND kind = ?'
    )
      .bind(body.sessionId, auth.sub, 'deposit')
      .first<{ amount_cents: number; purpose: string | null }>();
    if (!devRow) throw new AppError(404, 'Preview checkout session not found.', 'SESSION_NOT_FOUND');
    const creditCents = Number(devRow.amount_cents || 0);
    const isReserve = devRow.purpose === 'store_reserve';
    const maxAmount = isReserve ? 10_000_000 : 100_000;
    if (creditCents < 500 || creditCents > maxAmount) {
      throw new AppError(400, 'Invalid preview payment amount.', 'INVALID_AMOUNT');
    }

    const result = await mutateStore(c.env.DB, (store) => {
      const user = store.users.find((u) => u.id === auth.sub);
      if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
      const ledgerRef = isReserve ? `reserve_${body.sessionId}` : body.sessionId;
      if (store.ledger.some((l) => l.referenceId === ledgerRef)) {
        return { user: sanitizeUserForClient(user), duplicate: true };
      }
      const nowIso = new Date().toISOString();
      if (isReserve) {
        const target = body.storeId
          ? store.stores.find((s) => s.id === body.storeId && s.ownerId === auth.sub)
          : store.stores.find(
              (s) => s.ownerId === auth.sub && s.planTier !== 'free'
            );
        if (!target) {
          throw new AppError(404, 'Target storefront for reserve deposit not found.', 'STORE_NOT_FOUND');
        }
        if (target.planTier === 'free') {
          throw new AppError(403, 'Free storefronts use platform-managed reserves.', 'UPGRADE_REQUIRED');
        }
        target.liquidity.treasuryReserveCents += creditCents;
        target.liquidity.lastUpdatedAt = nowIso;
        target.updatedAt = nowIso;
        store.liquidity.treasuryReserveCents += creditCents;
        syncPoolMirror(store, nowIso);
        store.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: target.id,
          type: 'treasury_injection',
          amountCents: creditCents,
          userId: user.id,
          referenceId: ledgerRef,
          description: `DEV preview reserve deposit for ${target.name} ($${(creditCents / 100).toFixed(2)})`,
          createdAt: nowIso,
        });
        return {
          user: sanitizeUserForClient(user),
          solvency: computeStoreSolvencyMetrics(store, target.id),
          duplicate: false,
        };
      }

      user.balanceCents += creditCents;
      const debtOffset = Math.min(user.clawbackDebtCents || 0, creditCents);
      if (debtOffset > 0) {
        user.balanceCents -= debtOffset;
        user.clawbackDebtCents = (user.clawbackDebtCents || 0) - debtOffset;
        store.ledger.unshift({
          id: `led_${randomId('')}`,
          type: 'clawback_repayment',
          amountCents: -debtOffset,
          userId: user.id,
          referenceId: `debt_offset_${body.sessionId}`,
          description: 'Deposit applied toward outstanding refund/dispute clawback',
          createdAt: nowIso,
        });
      }
      store.liquidity.treasuryReserveCents += creditCents;
      syncPoolMirror(store, nowIso);
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'stripe_deposit',
        amountCents: creditCents,
        userId: user.id,
        referenceId: body.sessionId,
        description: `DEV preview deposit ($${(creditCents / 100).toFixed(2)})`,
        createdAt: nowIso,
      });
      return { user: sanitizeUserForClient(user), duplicate: false };
    });

    // Mark consumed after successful commit for dev bookkeeping.
    await c.env.DB.prepare('UPDATE dev_checkout_sessions SET used = 1 WHERE id = ?')
      .bind(body.sessionId)
      .run();
    return c.json(result);
  }

  const verified = await verifyPaymentSession(config, body.sessionId, auth.sub);
  if (!verified || (verified.purpose !== 'deposit' && verified.purpose !== 'store_reserve')) {
    throw new AppError(402, 'Stripe payment has not been completed.', 'PAYMENT_UNVERIFIED');
  }
  if (verified.purpose === 'store_reserve') {
    const result = await fulfillStoreReserve(c.env.DB, verified);
    return c.json({ ...result, user: (await loadProfile(c, auth.sub)).user });
  }
  if (verified.amountCents < 500 || verified.amountCents > 100_000) {
    throw new AppError(400, 'Invalid verified deposit amount.', 'INVALID_AMOUNT');
  }
  const result = await fulfillDeposit(c.env.DB, verified);
  if (!result.user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  return c.json(result);
});

collectorRoutes.post('/api/rip', async (c) => {
  await enforceRateLimit(c, 'rip', 30);
  const auth = await requireAnyAuth(c);
  const body = await parseBody(
    c,
    z.object({
      groupId: z.number().int().positive(),
      storeSlug: z.string().optional(),
      paymentSource: z.enum(['wallet', 'stripe', 'free_play']).default('wallet'),
      stripeSessionId: z.string().max(200).optional(),
    })
  );
  const config = c.get('config');
  const storeSlug = body.storeSlug ? sanitizeSlug(body.storeSlug) : '';

  // Load target store & card pool before claiming payment so we can verify metadata match.
  const preLookup = await readStore(c.env.DB, (snapshot) => ({
    targetStore: storeSlug
      ? snapshot.stores.find((s) => s.slug === storeSlug)
      : snapshot.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || snapshot.stores[0],
  }));
  if (!preLookup.targetStore) {
    throw new AppError(404, 'Storefront not found.', 'STORE_UNAVAILABLE');
  }
  const preStoreId = preLookup.targetStore.id;
  const prePackPriceCents = preLookup.targetStore.packPriceCents;
  const { set, cards } = await getCardsForSet(body.groupId, config.tcgp);

  if (body.paymentSource === 'free_play') {
    // Free Play rips never touch wallet balances, store reserves, revenue, or liability.
    // They draw from a genuine value-weighted showcase pool and sit as 'unclaimed' until
    // the collector pays the locked market value via wallet balance or Stripe Checkout.
    await enforceRateLimit(c, 'free_play_rip', 15);
    const result = await mutateStore(c.env.DB, (store) => {
      const user = store.users.find((u) => u.id === auth.sub);
      if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
      const ripStore = storeSlug
        ? store.stores.find((s) => s.slug === storeSlug)
        : store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || store.stores[0];
      if (!ripStore || ripStore.status !== 'live' || ripStore.subscriptionStatus === 'canceled') {
        throw new AppError(404, 'This storefront is currently paused.', 'STORE_UNAVAILABLE');
      }
      if (ripStore.enabledSetIds.length > 0 && !ripStore.enabledSetIds.includes(set.groupId)) {
        throw new AppError(400, 'This trading card set is not enabled on this storefront.', 'SET_DISABLED');
      }

      let drawn: ReturnType<typeof drawFreePlayShowcaseCard>;
      try {
        drawn = drawFreePlayShowcaseCard(cards);
      } catch {
        throw new AppError(
          409,
          'Free Play showcase is temporarily unavailable for this set.',
          'FREE_PLAY_POOL_EMPTY'
        );
      }
      const { card, evaluation, cardProbability } = drawn;
      const nowIso = new Date().toISOString();
      const pull: PullRecord = {
        id: `pull_${randomId('')}`,
        storeId: ripStore.id,
        userId: user.id,
        userEmail: user.email,
        groupId: set.groupId,
        setName: set.name,
        card,
        packCostCents: 0,
        paymentSource: 'free_play',
        pullKind: 'free_play',
        claimPriceCents: card.marketPriceCents,
        status: 'unclaimed',
        maxAffordableAtPullCents: evaluation.maxPoolPriceCents,
        expectedValueAtPullCents: evaluation.expectedValueCents,
        fairOddsProbability: cardProbability,
        createdAt: nowIso,
      };
      store.pulls.unshift(pull);
      return { pull, user: sanitizeUserForClient(user), storeId: ripStore.id };
    });
    return c.json({ pull: result.pull, user: result.user }, 201);
  }

  let verifiedPaymentIntent: string | undefined;
  let devPreviewRip = false;
  let claimed = false;

  if (body.paymentSource === 'stripe') {
    if (!body.stripeSessionId) {
      throw new AppError(400, 'Missing Stripe payment verification.', 'MISSING_SESSION');
    }
    if (body.stripeSessionId.startsWith('cs_dev_')) {
      requireDevMode(c);
      const row = await c.env.DB.prepare(
        `SELECT amount_cents, group_id FROM dev_checkout_sessions
         WHERE id = ? AND user_id = ? AND kind = 'single_rip' AND purpose = 'single_rip'`
      )
        .bind(body.stripeSessionId, auth.sub)
        .first<{ amount_cents: number; group_id: number | null }>();
      if (!row) {
        throw new AppError(402, 'Preview payment session was not found.', 'PAYMENT_UNVERIFIED');
      }
      if (Number(row.amount_cents) !== prePackPriceCents) {
        throw new AppError(400, 'Preview payment amount does not match pack price.', 'AMOUNT_MISMATCH');
      }
      if (row.group_id !== null && Number(row.group_id) !== body.groupId) {
        throw new AppError(400, 'Payment set does not match the requested set.', 'SET_MISMATCH');
      }
      const claimedRow = await c.env.DB.prepare(
        `UPDATE dev_checkout_sessions SET used = 1
         WHERE id = ? AND user_id = ? AND kind = 'single_rip' AND used = 0`
      )
        .bind(body.stripeSessionId, auth.sub)
        .run();
      if ((claimedRow.meta?.changes ?? 0) !== 1) {
        throw new AppError(409, 'This preview payment has already been redeemed.', 'SESSION_REDEEMED');
      }
      claimed = true;
      devPreviewRip = true;
      verifiedPaymentIntent = body.stripeSessionId;
    } else {
      const verified = await verifyPaymentSession(config, body.stripeSessionId, auth.sub);
      if (!verified || verified.purpose !== 'single_rip') {
        throw new AppError(402, 'Stripe payment was not completed.', 'PAYMENT_UNVERIFIED');
      }
      if (verified.amountCents !== prePackPriceCents) {
        throw new AppError(400, 'Stripe payment amount does not match pack price.', 'AMOUNT_MISMATCH');
      }
      if (verified.groupId && verified.groupId !== body.groupId) {
        throw new AppError(400, 'Stripe payment set does not match the requested set.', 'SET_MISMATCH');
      }
      if (verified.storeId && verified.storeId !== preStoreId) {
        throw new AppError(400, 'Stripe payment storefront does not match the requested store.', 'STORE_MISMATCH');
      }
      verifiedPaymentIntent = verified.paymentIntentId;
      // Ensure a stripe_payments row exists even when browser confirm beats the webhook.
      await fulfillSingleRipPaymentWebhook(c.env.DB, verified);
      const reserved = await consumeSingleRipPayment(c.env.DB, verified.paymentIntentId, auth.sub, {
        amountCents: prePackPriceCents,
        groupId: body.groupId,
      });
      if (!reserved) {
        throw new AppError(409, 'This Stripe payment has already been redeemed.', 'DUPLICATE_STRIPE_RIP');
      }
      claimed = true;
    }
  }

  let committed = false;
  try {
    const result = await mutateStore(c.env.DB, (store) => {
      const user = store.users.find((u) => u.id === auth.sub);
      if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');

      const ripStore = storeSlug
        ? store.stores.find((s) => s.slug === storeSlug)
        : store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || store.stores[0];
      if (!ripStore || ripStore.status !== 'live' || ripStore.subscriptionStatus === 'canceled') {
        throw new AppError(404, 'This storefront is currently paused.', 'STORE_UNAVAILABLE');
      }
      if (body.paymentSource === 'stripe' && ripStore.packPriceCents !== prePackPriceCents) {
        throw new AppError(409, 'Pack price changed; please restart checkout.', 'PRICE_CHANGED');
      }

      const plan = SAAS_PLANS[ripStore.planTier] || SAAS_PLANS.starter;
      if (ripStore.enabledSetIds.length > 0 && !ripStore.enabledSetIds.includes(set.groupId)) {
        throw new AppError(400, 'This trading card set is not enabled on this storefront.', 'SET_DISABLED');
      }
      const packCostCents = ripStore.packPriceCents;
      const platformFeeCents = Math.round(packCostCents * (plan.platformFeePct / 100));
      const merchantNetCents = Math.max(0, packCostCents - platformFeeCents);
      const isFlagship = ripStore.id === FLAGSHIP_STORE_ID;
      const nowIso = new Date().toISOString();

      // Merchant's share of store reserve (excludes free-tier 10% creator wallet commission).
      const storeReserveShareCents =
        plan.id === 'free' ? Math.max(0, packCostCents - merchantNetCents) : merchantNetCents;

      if (body.paymentSource === 'wallet') {
        if ((user.clawbackDebtCents || 0) > 0) {
          throw new AppError(
            409,
            'Settle outstanding refund/dispute balance before wallet rips.',
            'CLAWBACK_DEBT'
          );
        }
        if (user.balanceCents < packCostCents) {
          throw new AppError(402, 'Insufficient wallet balance. Deposit or pay via Stripe.', 'INSUFFICIENT_BALANCE');
        }
        user.balanceCents -= packCostCents;
        // Wallet rip moves user wallet liability into store reserve / platform margin; P cash unchanged.
        if (!isFlagship) {
          ripStore.liquidity.treasuryReserveCents += storeReserveShareCents;
        }
      } else {
        // Real Stripe cash arrived on platform account -> increases platform pool P.
        store.liquidity.treasuryReserveCents += packCostCents;
        if (!isFlagship) {
          ripStore.liquidity.treasuryReserveCents += storeReserveShareCents;
        }
      }

      // Pre-compute metrics for solvency draw using projected reserve state (before pull liability added).
      if (isFlagship) {
        ripStore.liquidity.treasuryReserveCents = store.liquidity.treasuryReserveCents;
      }
      const metrics = computeStoreSolvencyMetrics(store, ripStore.id);
      const setMetrics = computeSetSolvencyMetrics(store, set.groupId, ripStore.id);
      let drawn: ReturnType<typeof drawFairSolvencyCard>;
      try {
        drawn = drawFairSolvencyCard(
          cards,
          setMetrics.effectiveMaxPayoutCents,
          metrics.targetMaxEvCents
        );
      } catch {
        // Roll back our optimistic pool adjustment by throwing: mutateStore rolls back atomically.
        throw new AppError(
          409,
          'Store reserve liquidity is temporarily below the minimum card value for this set.',
          'STORE_RESERVE_INSUFFICIENT'
        );
      }
      const { card, evaluation, cardProbability } = drawn;

      // Restore reserve mirror for flagship after metrics computation (already equal).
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
        pullKind: 'paid',
        stripePaymentId: verifiedPaymentIntent,
        status: 'pulled',
        maxAffordableAtPullCents: setMetrics.effectiveMaxPayoutCents,
        expectedValueAtPullCents: evaluation.expectedValueCents,
        fairOddsProbability: cardProbability,
        createdAt: nowIso,
      };

      store.pulls.unshift(pull);
      ripStore.liquidity.totalRevenueCents += packCostCents;
      ripStore.liquidity.lastUpdatedAt = nowIso;
      ripStore.updatedAt = nowIso;

      if (plan.id === 'free') {
        // Free tier: 10% creator commission goes to the store owner's withdrawable wallet,
        // never into non-withdrawable store reserve liquidity.
        const owner = store.users.find((u) => u.id === ripStore.ownerId);
        if (owner && merchantNetCents > 0) {
          owner.balanceCents += merchantNetCents;
          store.ledger.unshift({
            id: `led_${randomId('')}`,
            storeId: ripStore.id,
            type: 'commission_credit',
            amountCents: merchantNetCents,
            userId: owner.id,
            referenceId: pull.id,
            description: `Free-tier creator commission (10%) on ${ripStore.name} rip · pull ${pull.id}`,
            createdAt: nowIso,
          });
        }
      }

      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.grossSalesCents += packCostCents;
      storeMonth.ripsCount += 1;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;

      if (isFlagship) {
        store.liquidity.totalRevenueCents += packCostCents;
        syncPoolMirror(store, nowIso);
        const platformMonth = touchPlatformMonthlyMetric(store);
        platformMonth.grossSalesCents += packCostCents;
        platformMonth.ripsCount += 1;
        platformMonth.netProfitCents =
          platformMonth.grossSalesCents - platformMonth.buybackAndFulfillmentCents;
      }

      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: ripStore.id,
        type: 'pack_rip_revenue',
        amountCents: plan.id === 'free' ? packCostCents : merchantNetCents,
        userId: user.id,
        referenceId: pull.id,
        description: `${ripStore.name} $${(packCostCents / 100).toFixed(2)} rip in ${set.name} (${card.name}) · ${plan.platformFeePct}% platform fee`,
        createdAt: nowIso,
      });

      // Queue durable merchant surplus payouts above buyback/fulfillment liabilities.
      queueMerchantSurplusPayouts(store, ripStore.id);

      return { pull, user: sanitizeUserForClient(user), storeId: ripStore.id };
    });

    committed = true;
    // Best-effort immediate payout flush outside lock; pending rows persist on any failure.
    try {
      await flushMerchantPayouts(c.env.DB, config, { storeIds: [result.storeId], maxTransfers: 5 });
    } catch (flushErr) {
      console.warn('Deferred merchant payout flush failed:', (flushErr as Error).message);
    }
    return c.json({ pull: result.pull, user: result.user }, 201);
  } catch (err) {
    if (!committed) {
      if (devPreviewRip && body.stripeSessionId) {
        await c.env.DB.prepare('UPDATE dev_checkout_sessions SET used = 0 WHERE id = ?')
          .bind(body.stripeSessionId)
          .run();
      } else if (verifiedPaymentIntent && claimed) {
        await releaseSingleRipPayment(c.env.DB, verifiedPaymentIntent);
      }
    }
    throw err;
  }
});

collectorRoutes.post('/api/pulls/:id/sell', async (c) => {
  const auth = await requireAnyAuth(c);
  const pullId = c.req.param('id');
  const result = await mutateStore(c.env.DB, (store) => {
    const pull = store.pulls.find((p) => p.id === pullId);
    if (!pull) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
    if (pull.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
    if ((pull.pullKind || 'paid') === 'free_play' || pull.paymentSource === 'free_play') {
      throw new AppError(
        409,
        'Free Play pulls are not eligible for instant buyback. Claimed Free Play cards can be shipped to you.',
        'FREE_PLAY_NO_BUYBACK'
      );
    }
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
      // Buyback replaces unredeemed vault liability with wallet credit: platform pool P unchanged.
      if (ripStore.id !== FLAGSHIP_STORE_ID) {
        ripStore.liquidity.treasuryReserveCents = Math.max(
          0,
          ripStore.liquidity.treasuryReserveCents - creditCents
        );
      }
      ripStore.liquidity.totalPayoutsCents += creditCents;
      ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.buybackAndFulfillmentCents += creditCents;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
    }
    store.liquidity.totalPayoutsCents += creditCents;
    syncPoolMirror(store, pull.resolvedAt);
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
  await enforceRateLimit(c, 'vault_claim', 30);
  const auth = await requireAnyAuth(c);
  const pullId = c.req.param('id');
  const rawBody: unknown = await c.req.json().catch(() => ({}));
  const parsedBody = z
    .object({
      paymentSource: z.enum(['wallet', 'stripe']).optional(),
      stripeSessionId: z.string().max(200).optional(),
    })
    .safeParse(rawBody && typeof rawBody === 'object' ? rawBody : {});
  if (!parsedBody.success) {
    throw new AppError(400, 'Invalid claim request payload.', 'VALIDATION_ERROR');
  }
  const body = parsedBody.data;
  const config = c.get('config');

  const existing = await readStore(c.env.DB, (store) =>
    store.pulls.find((p) => p.id === pullId)
  );
  if (!existing) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
  if (existing.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');

  // Paid pack pulls keep their original free vault-keeping behavior (already paid for in pack price).
  if ((existing.pullKind || 'paid') !== 'free_play' && existing.status !== 'unclaimed') {
    const pull = await mutateStore(c.env.DB, (store) => {
      const found = store.pulls.find((p) => p.id === pullId);
      if (!found) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
      if (found.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
      if (found.status === 'pulled') found.status = 'vaulted';
      return found;
    });
    return c.json({ pull });
  }

  // Free Play pull claim at locked market value.
  const useStripe = body.paymentSource === 'stripe' || Boolean(body.stripeSessionId);

  if (!useStripe) {
    const result = await mutateStore(c.env.DB, (store) => {
      const found = store.pulls.find((p) => p.id === pullId);
      if (!found) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
      if (found.userId !== auth.sub) throw new AppError(403, 'Not authorized for this pull.', 'FORBIDDEN');
      if (found.status === 'vaulted' && found.pullKind === 'free_play') {
        const u = store.users.find((x) => x.id === auth.sub)!;
        return { pull: structuredClone(found), user: sanitizeUserForClient(u), claimed: true, duplicate: true };
      }
      const { pull: claimed, user } = applyFreePlayClaimToStore(store, found, 'wallet');
      return {
        pull: structuredClone(claimed),
        user: sanitizeUserForClient(user),
        claimed: true,
        duplicate: false,
      };
    });
    try {
      await flushMerchantPayouts(c.env.DB, config, { storeIds: [existing.storeId], maxTransfers: 5 });
    } catch (flushErr) {
      console.warn('Deferred merchant payout flush after Free Play claim failed:', (flushErr as Error).message);
    }
    return c.json(result);
  }

  const sessionId = body.stripeSessionId;
  if (!sessionId) {
    throw new AppError(400, 'Missing Stripe payment verification.', 'MISSING_SESSION');
  }

  if (sessionId.startsWith('cs_dev_')) {
    if (existing.status === 'vaulted' && existing.stripePaymentId === sessionId) {
      const fresh = await readStore(c.env.DB, (s) => ({
        pull: s.pulls.find((p) => p.id === pullId)!,
        user: sanitizeUserForClient(s.users.find((u) => u.id === auth.sub)!),
      }));
      return c.json({ ...fresh, claimed: true, duplicate: true });
    }
    if (!isUnclaimedFreePlayPull(existing)) {
      throw new AppError(
        409,
        'This Free Play pull has already been claimed or resolved.',
        'CLAIM_NOT_AVAILABLE'
      );
    }
    requireDevMode(c);
    const row = await c.env.DB.prepare(
      `SELECT amount_cents, pull_id, used FROM dev_checkout_sessions
       WHERE id = ? AND user_id = ? AND purpose = 'free_play_claim'`
    )
      .bind(sessionId, auth.sub)
      .first<{ amount_cents: number; pull_id: string | null; used: number }>();
    if (!row) {
      throw new AppError(402, 'Preview payment session was not found.', 'PAYMENT_UNVERIFIED');
    }
    if (row.pull_id && row.pull_id !== pullId) {
      throw new AppError(400, 'Payment does not match this Free Play pull.', 'PULL_MISMATCH');
    }
    if (Number(row.amount_cents) !== freePlayClaimPrice(existing)) {
      throw new AppError(400, 'Payment amount does not match claim price.', 'AMOUNT_MISMATCH');
    }

    const claimedRow = await c.env.DB.prepare(
      `UPDATE dev_checkout_sessions SET used = 1 WHERE id = ? AND user_id = ? AND used = 0`
    )
      .bind(sessionId, auth.sub)
      .run();
    if ((claimedRow.meta?.changes ?? 0) !== 1) {
      const fresh = await readStore(c.env.DB, (s) => s.pulls.find((p) => p.id === pullId));
      if (fresh && fresh.status === 'vaulted' && fresh.stripePaymentId === sessionId) {
        const user = await readStore(c.env.DB, (s) =>
          sanitizeUserForClient(s.users.find((u) => u.id === auth.sub)!)
        );
        return c.json({ pull: fresh, user, claimed: true, duplicate: true });
      }
      throw new AppError(409, 'This preview payment has already been redeemed.', 'SESSION_REDEEMED');
    }

    try {
      const result = await mutateStore(c.env.DB, (store) => {
        const found = store.pulls.find((p) => p.id === pullId);
        if (!found) throw new AppError(404, 'Pull not found.', 'PULL_NOT_FOUND');
        const { pull: claimed, user } = applyFreePlayClaimToStore(store, found, 'stripe', sessionId);
        return {
          pull: structuredClone(claimed),
          user: sanitizeUserForClient(user),
          claimed: true,
          duplicate: false,
        };
      });
      return c.json(result);
    } catch (err) {
      await c.env.DB.prepare('UPDATE dev_checkout_sessions SET used = 0 WHERE id = ?')
        .bind(sessionId)
        .run();
      throw err;
    }
  }

  const verified = await verifyPaymentSession(config, sessionId, auth.sub);
  if (!verified || verified.purpose !== 'free_play_claim') {
    throw new AppError(402, 'Stripe payment was not completed.', 'PAYMENT_UNVERIFIED');
  }
  if (verified.pullId !== pullId) {
    throw new AppError(400, 'Stripe payment does not match this Free Play pull.', 'PULL_MISMATCH');
  }

  // fulfillFreePlayClaimPayment is idempotent: safe whether webhook ran first or this browser
  // confirm arrives first, and auto-refunds via Stripe if the pull was claimed another way.
  const outcome = await fulfillFreePlayClaimPayment(c.env.DB, config, verified);
  const fresh = await readStore(c.env.DB, (s) => ({
    pull: s.pulls.find((p) => p.id === pullId),
    user: s.users.find((u) => u.id === auth.sub),
  }));

  if (
    fresh.pull &&
    fresh.pull.status !== 'unclaimed' &&
    fresh.pull.stripePaymentId === verified.paymentIntentId &&
    (outcome.claimed || outcome.duplicate || fresh.pull.status === 'vaulted')
  ) {
    return c.json({
      pull: fresh.pull,
      user: fresh.user ? sanitizeUserForClient(fresh.user) : undefined,
      claimed: true,
      duplicate: outcome.duplicate || !outcome.claimed,
    });
  }

  if (!outcome.claimed && outcome.duplicate) {
    // Another request is still finalizing this payment; webhook guarantees completion.
    return c.json(
      {
        pull: fresh.pull,
        user: fresh.user ? sanitizeUserForClient(fresh.user) : undefined,
        claimed: false,
        pending: true,
      },
      202
    );
  }

  throw new AppError(
    409,
    'This Free Play pull is no longer available to claim. Any duplicate Stripe payment was automatically refunded.',
    'CLAIM_UNAVAILABLE_REFUNDED'
  );
});

collectorRoutes.post('/api/pulls/:id/ship', async (c) => {
  await enforceRateLimit(c, 'ship', 10);
  const auth = await requireAnyAuth(c);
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

    // Real fulfillment cash leaves the platform Stripe balance -> reduce pool P once and mirror.
    store.liquidity.treasuryReserveCents = Math.max(
      0,
      store.liquidity.treasuryReserveCents - totalCostCents
    );
    store.liquidity.totalFulfillmentSpendCents += totalCostCents;
    const ripStore = store.stores.find((s) => s.id === pull.storeId);
    if (ripStore) {
      if (ripStore.id !== FLAGSHIP_STORE_ID) {
        ripStore.liquidity.treasuryReserveCents = Math.max(
          0,
          ripStore.liquidity.treasuryReserveCents - totalCostCents
        );
      }
      ripStore.liquidity.totalFulfillmentSpendCents += totalCostCents;
      ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
      const storeMonth = touchMonthlyMetric(ripStore);
      storeMonth.buybackAndFulfillmentCents += totalCostCents;
      storeMonth.shipmentsCount += 1;
      storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
    }
    syncPoolMirror(store, pull.resolvedAt);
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
    return { pull, shipment: taggedShipment, user: sanitizeUserForClient(user) };
  });
  return c.json(result, 201);
});

/** Stripe Connect Accounts v2 recipient onboarding for payouts/withdrawals (collector or merchant). */
collectorRoutes.post('/api/stripe/connect', async (c) => {
  const body = await parseBody(
    c,
    z.object({
      returnView: z.enum(['studio', 'vault']).optional(),
      preferRole: z.enum(['collector', 'merchant']).optional(),
    })
  ).catch(() => ({ returnView: undefined, preferRole: undefined }) as { returnView?: 'studio' | 'vault'; preferRole?: 'collector' | 'merchant' });
  const auth = await requireAnyAuth(
    c,
    body.preferRole || (body.returnView === 'studio' ? 'merchant' : 'collector')
  );
  const config = c.get('config');
  const returnView =
    body?.returnView || (auth.cookieName === MERCHANT_COOKIE ? 'studio' : 'vault');
  const returnUrl =
    returnView === 'studio'
      ? `${config.origin}/?view=studio&connect=returned`
      : `${config.origin}/?connect=returned`;
  const refreshUrl =
    returnView === 'studio'
      ? `${config.origin}/?view=studio&connect=refresh`
      : `${config.origin}/?connect=refresh`;

  const user = await readStore(c.env.DB, (store) => store.users.find((u) => u.id === auth.sub));
  if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  if (user.kycStatus !== 'verified') {
    throw new AppError(403, 'Complete identity verification before setting up payouts.', 'KYC_REQUIRED');
  }

  if (isDevPreview(config)) {
    await mutateStore(c.env.DB, (store) => {
      const found = store.users.find((u) => u.id === auth.sub);
      if (found) found.connectPayoutsEnabled = true;
    });
    return c.json({
      mode: 'preview',
      payoutsEnabled: true,
      onboardingUrl: null,
      accountId: user.stripeConnectAccountId || '',
    });
  }
  if (!config.stripeSecretKey) {
    throw new AppError(503, 'Stripe payouts are not configured.', 'STRIPE_NOT_CONFIGURED');
  }

  const result = await ensureRecipientAccount({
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

  let onboardingUrl: string | null = null;
  if (!result.payoutsEnabled) {
    onboardingUrl = await createAccountOnboardingLink(config, result.accountId, {
      returnUrl,
      refreshUrl,
    });
  } else {
    try {
      await flushMerchantPayouts(c.env.DB, config, { ownerId: auth.sub, maxTransfers: 10 });
    } catch (err) {
      console.warn('Merchant payout flush after connect failed:', (err as Error).message);
    }
  }
  return c.json({
    accountId: result.accountId,
    onboardingUrl,
    payoutsEnabled: result.payoutsEnabled,
  });
});

collectorRoutes.post('/api/withdrawals', async (c) => {
  await enforceRateLimit(c, 'withdrawal', 6);
  const body = await parseBody(
    c,
    z.object({
      amountCents: z.number().int(),
      destinationLabel: z.string().trim().max(80).optional(),
      preferRole: z.enum(['collector', 'merchant']).optional(),
    })
  );
  const auth = await requireAnyAuth(c, body.preferRole || 'collector');
  const result = await executeWalletWithdrawal(c.env.DB, c.get('config'), {
    userId: auth.sub,
    amountCents: body.amountCents,
    destinationLabel: body.destinationLabel,
  });
  return c.json(result, 201);
});

/** DEV_MODE-only convenience credit; returns 404 in production. */
collectorRoutes.post('/api/debug/test-credit', async (c) => {
  requireDevMode(c);
  const auth = await requireAnyAuth(c);
  const body = await parseBody(
    c,
    z.object({ amountCents: z.number().int().min(100).max(50000).default(2500) })
  );
  const result = await mutateStore(c.env.DB, (store) => {
    const user = store.users.find((u) => u.id === auth.sub);
    if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    const debtOffset = Math.min(user.clawbackDebtCents || 0, body.amountCents);
    user.balanceCents += body.amountCents - debtOffset;
    if (debtOffset > 0) user.clawbackDebtCents = (user.clawbackDebtCents || 0) - debtOffset;
    store.liquidity.treasuryReserveCents += body.amountCents;
    const nowIso = new Date().toISOString();
    syncPoolMirror(store, nowIso);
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

