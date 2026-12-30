import type Stripe from 'stripe';
import { randomId } from './auth.ts';
import {
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  sanitizeUserForClient,
} from './db.ts';
import type { AppConfig } from './env.ts';
import { applyFreePlayClaimToStore, freePlayClaimPrice, isUnclaimedFreePlayPull } from './free-play.ts';
import { flushMerchantPayouts } from './payouts.ts';
import { HOSTED_PACK_PRICE_CENTS, SAAS_PLANS } from './plans.ts';
import {
  invoiceAmountCents,
  isRealStripeSubscriptionId,
  isSubscriptionActive,
  mapSubscriptionStatus,
  refundPaymentIntent,
  requireStripe,
  resolvePlanTierFromSubscription,
  retrieveCheckoutSession,
  subscriptionPeriodEnd,
} from './stripe.ts';
import type { PendingSubscription, PlanTier, RipStore, SubscriptionInvoice, SubscriptionStatus } from './types.ts';

export interface VerifiedPayment {
  paymentIntentId: string;
  sessionId: string;
  userId: string;
  amountCents: number;
  purpose: 'deposit' | 'single_rip' | 'store_reserve' | 'free_play_claim';
  groupId?: number;
  storeId?: string;
  pullId?: string;
}

export function verifiedPaymentFromSession(session: Stripe.Checkout.Session): VerifiedPayment | null {
  if (session.mode !== 'payment') return null;
  if (session.status && session.status !== 'complete') return null;
  if (session.payment_status !== 'paid') return null;
  const metadata = session.metadata || {};
  const userId = metadata.userId || session.client_reference_id || '';
  if (!userId) return null;
  if (session.client_reference_id && session.client_reference_id !== userId) return null;
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : (session.payment_intent?.id ?? '');
  const purpose = metadata.purpose;
  if (
    (purpose !== 'deposit' &&
      purpose !== 'single_rip' &&
      purpose !== 'store_reserve' &&
      purpose !== 'free_play_claim') ||
    !paymentIntentId
  ) {
    return null;
  }
  const amountCents = session.amount_total ?? 0;
  if (amountCents <= 0) return null;
  if (purpose === 'free_play_claim' && !metadata.pullId) return null;
  const groupId = metadata.groupId ? Number(metadata.groupId) : undefined;
  return {
    paymentIntentId,
    sessionId: session.id,
    userId,
    amountCents,
    purpose,
    groupId: groupId && Number.isFinite(groupId) ? groupId : undefined,
    storeId: metadata.storeId || undefined,
    pullId: metadata.pullId || undefined,
  };
}

/** Platform-only verification of a paid Checkout Session belonging to expectedUserId. */
export async function verifyPaymentSession(
  config: AppConfig,
  sessionId: string,
  expectedUserId: string
): Promise<VerifiedPayment | null> {
  let session: Stripe.Checkout.Session;
  try {
    session = await retrieveCheckoutSession(config, sessionId);
  } catch {
    return null;
  }
  if (session.client_reference_id !== expectedUserId) return null;
  if (session.metadata?.userId && session.metadata.userId !== expectedUserId) return null;
  const payment = verifiedPaymentFromSession(session);
  if (!payment || payment.userId !== expectedUserId) return null;
  return payment;
}

/**
 * Atomically credits a verified wallet deposit. Safe to call from both the Stripe
 * webhook and the browser's post-checkout confirmation: ledger + stripe_payments
 * guards prevent double credit.
 */
export async function fulfillDeposit(db: D1Database, payment: VerifiedPayment) {
  return mutateStore(db, (store) => {
    const alreadyPaid = store.ledger.some(
      (l) => l.type === 'stripe_deposit' && l.referenceId === payment.paymentIntentId
    );
    const user = store.users.find((u) => u.id === payment.userId);
    if (!user) throw new Error('USER_NOT_FOUND');
    if (alreadyPaid) {
      return { user: sanitizeUserForClient(user), duplicate: true };
    }

    const nowIso = new Date().toISOString();
    user.balanceCents += payment.amountCents;
    // New incoming deposits first cover any unrecovered clawback debt.
    const debtOffset = Math.min(user.clawbackDebtCents || 0, payment.amountCents);
    if (debtOffset > 0) {
      user.balanceCents -= debtOffset;
      user.clawbackDebtCents = (user.clawbackDebtCents || 0) - debtOffset;
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        type: 'clawback_repayment',
        amountCents: -debtOffset,
        userId: user.id,
        referenceId: `debt_offset_${payment.paymentIntentId}`,
        description: 'Wallet deposit applied toward outstanding refund/dispute clawback',
        createdAt: nowIso,
      });
    }

    store.liquidity.treasuryReserveCents += payment.amountCents;
    store.liquidity.lastUpdatedAt = nowIso;
    const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
    if (flagship) {
      flagship.liquidity.treasuryReserveCents = store.liquidity.treasuryReserveCents;
      flagship.liquidity.lastUpdatedAt = nowIso;
    }

    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: FLAGSHIP_STORE_ID,
      type: 'stripe_deposit',
      amountCents: payment.amountCents,
      userId: user.id,
      referenceId: payment.paymentIntentId,
      description: `Stripe deposit ($${(payment.amountCents / 100).toFixed(2)})`,
      createdAt: nowIso,
    });
    return { user: sanitizeUserForClient(user), duplicate: false };
  });
}

/** Merchant reserve top-up paid through Stripe Checkout (purpose = 'store_reserve'). */
export async function fulfillStoreReserve(db: D1Database, payment: VerifiedPayment) {
  if (payment.purpose !== 'store_reserve') throw new Error('INVALID_PAYMENT_PURPOSE');
  return mutateStore(db, (store) => {
    const referenceId = `reserve_${payment.paymentIntentId}`;
    if (
      store.ledger.some(
        (l) => l.type === 'treasury_injection' && l.referenceId === referenceId
      )
    ) {
      return { duplicate: true, solvency: null };
    }
    if (!payment.storeId) throw new Error('STORE_ID_REQUIRED');
    const target = store.stores.find((s) => s.id === payment.storeId);
    if (!target) throw new Error('STORE_NOT_FOUND');
    if (target.ownerId !== payment.userId) throw new Error('STORE_OWNER_MISMATCH');

    const nowIso = new Date().toISOString();
    target.liquidity.treasuryReserveCents += payment.amountCents;
    target.liquidity.lastUpdatedAt = nowIso;
    target.updatedAt = nowIso;
    // All reserve cash is held in the platform's Stripe balance.
    store.liquidity.treasuryReserveCents += payment.amountCents;
    store.liquidity.lastUpdatedAt = nowIso;
    const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
    if (flagship) {
      flagship.liquidity.treasuryReserveCents = store.liquidity.treasuryReserveCents;
      flagship.liquidity.lastUpdatedAt = nowIso;
    }

    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: target.id,
      type: 'treasury_injection',
      amountCents: payment.amountCents,
      userId: payment.userId,
      referenceId,
      description: `Stripe reserve deposit for ${target.name} ($${(payment.amountCents / 100).toFixed(2)})`,
      createdAt: nowIso,
    });
    return {
      duplicate: false,
      solvency: computeStoreSolvencyMetrics(store, target.id),
    };
  });
}

/** Records a paid single-rip Checkout payment without redeeming it (idempotent). */
export async function fulfillSingleRipPaymentWebhook(db: D1Database, payment: VerifiedPayment) {
  if (payment.purpose !== 'single_rip') return;
  await db
    .prepare(
      `INSERT OR IGNORE INTO stripe_payments
       (payment_intent, session_id, user_id, amount_cents, purpose, group_id, redeemed, created_at)
       VALUES (?, ?, ?, ?, 'single_rip', ?, 0, ?)`
    )
    .bind(
      payment.paymentIntentId,
      payment.sessionId,
      payment.userId,
      payment.amountCents,
      payment.groupId ?? null,
      new Date().toISOString()
    )
    .run();
}

/**
 * Atomically marks a verified single-rip payment as redeemed. Ensures a row exists
 * (browser confirm can arrive before webhook) and prevents double redemption.
 */
export async function consumeSingleRipPayment(
  db: D1Database,
  paymentIntentId: string,
  userId: string,
  expected?: { amountCents: number; groupId?: number }
): Promise<boolean> {
  let sql = `UPDATE stripe_payments SET redeemed = 1
             WHERE payment_intent = ? AND user_id = ? AND purpose = 'single_rip' AND redeemed = 0`;
  const binds: Array<string | number> = [paymentIntentId, userId];
  if (expected) {
    sql += ' AND amount_cents = ?';
    binds.push(expected.amountCents);
    if (expected.groupId !== undefined) {
      sql += ' AND (group_id IS NULL OR group_id = ?)';
      binds.push(expected.groupId);
    }
  }
  const row = await db.prepare(sql).bind(...binds).run();
  return (row.meta?.changes ?? 0) === 1;
}

export async function releaseSingleRipPayment(db: D1Database, paymentIntentId: string) {
  await db.prepare('UPDATE stripe_payments SET redeemed = 0 WHERE payment_intent = ? AND redeemed = 1').bind(paymentIntentId).run();
}

/**
 * Atomically claims an unclaimed Free Play pull from a verified `free_play_claim` Stripe payment.
 * Idempotent across webhook-first, browser-confirm-first, and duplicate deliveries.
 * If the pull can no longer be claimed (already claimed via wallet, wrong user, or amount mismatch),
 * the payment is never applied to reserves; the payment row is burned (redeemed = 3) and the buyer
 * is automatically refunded on Stripe so they are never charged for nothing.
 */
export async function fulfillFreePlayClaimPayment(
  db: D1Database,
  config: AppConfig,
  payment: VerifiedPayment
): Promise<{ claimed: boolean; duplicate: boolean; pullId?: string; pull?: import('./types.ts').PullRecord }> {
  if (payment.purpose !== 'free_play_claim' || !payment.pullId) {
    return { claimed: false, duplicate: false };
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO stripe_payments
       (payment_intent, session_id, user_id, amount_cents, purpose, group_id, redeemed, created_at)
       VALUES (?, ?, ?, ?, 'free_play_claim', ?, 0, ?)`
    )
    .bind(
      payment.paymentIntentId,
      payment.sessionId,
      payment.userId,
      payment.amountCents,
      payment.groupId ?? null,
      new Date().toISOString()
    )
    .run();

  const existingRow = await db
    .prepare('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?')
    .bind(payment.paymentIntentId)
    .first<{ redeemed: number }>();
  // redeemed = 2 (refunded/disputed) or 3 (burned unclaimable / auto-refunded) can never be fulfilled.
  if (existingRow && (Number(existingRow.redeemed) === 2 || Number(existingRow.redeemed) === 3)) {
    return { claimed: false, duplicate: false, pullId: payment.pullId };
  }

  // Acquire exclusive fulfillment ownership of this payment (0 = recorded, 4 = processing).
  // Concurrent webhooks/browser confirms and post-refund replays never acquire, so an auto-refund
  // can only ever be issued once per payment intent.
  const claimLock = await db
    .prepare(
      "UPDATE stripe_payments SET redeemed = 4 WHERE payment_intent = ? AND purpose = 'free_play_claim' AND redeemed = 0"
    )
    .bind(payment.paymentIntentId)
    .run();
  const acquired = (claimLock.meta?.changes ?? 0) === 1;

  const outcome = await mutateStore(db, (store) => {
    const pull = store.pulls.find((p) => p.id === payment.pullId);
    if (!pull || pull.userId !== payment.userId || pull.pullKind !== 'free_play') {
      return { kind: 'unclaimable' as const };
    }
    if (
      pull.stripePaymentId === payment.paymentIntentId &&
      pull.status !== 'unclaimed' &&
      store.ledger.some((l) => l.type === 'free_play_claim' && l.referenceId === `claim_${payment.paymentIntentId}`)
    ) {
      return { kind: 'duplicate' as const, pull: structuredClone(pull) };
    }
    if (!isUnclaimedFreePlayPull(pull)) {
      return { kind: 'unclaimable' as const };
    }
    if (freePlayClaimPrice(pull) !== payment.amountCents) {
      return { kind: 'unclaimable' as const };
    }
    if (!acquired) {
      // Another processor is mid-flight; only report duplicate if it already finished.
      return { kind: 'in_flight' as const };
    }
    const { pull: claimed } = applyFreePlayClaimToStore(store, pull, 'stripe', payment.paymentIntentId);
    return { kind: 'claimed' as const, pull: structuredClone(claimed) };
  });

  if (outcome.kind === 'claimed' || outcome.kind === 'duplicate') {
    await db
      .prepare('UPDATE stripe_payments SET redeemed = 1 WHERE payment_intent = ? AND redeemed = 4')
      .bind(payment.paymentIntentId)
      .run();
    if (outcome.kind === 'claimed' && outcome.pull) {
      try {
        await flushMerchantPayouts(db, config, { storeIds: [outcome.pull.storeId], maxTransfers: 5 });
      } catch (err) {
        console.warn('Deferred merchant payout flush after Free Play claim failed:', (err as Error).message);
      }
    }
    return {
      claimed: true,
      duplicate: outcome.kind === 'duplicate',
      pullId: outcome.pull.id,
      pull: outcome.pull,
    };
  }

  if (outcome.kind === 'in_flight') {
    return { claimed: false, duplicate: true, pullId: payment.pullId };
  }

  // Unclaimable payment: burn once (only the owner of the 0->4 transition) and auto-refund via Stripe.
  if (acquired) {
    await db
      .prepare('UPDATE stripe_payments SET redeemed = 3 WHERE payment_intent = ? AND redeemed = 4')
      .bind(payment.paymentIntentId)
      .run();
    await refundPaymentIntent(config, payment.paymentIntentId, 'free_play_claim_unclaimable');
  }
  return { claimed: false, duplicate: !acquired };
}

export interface VerifiedSubscription {
  sessionId: string;
  subscriptionId: string;
  userId: string;
  planTier: PlanTier;
  storeId?: string;
  amountCents: number;
  periodEnd: string;
  stripeInvoiceId: string;
  status?: SubscriptionStatus;
  cancelAtPeriodEnd?: boolean;
}

export function verifiedSubscriptionFromStripe(params: {
  session: Stripe.Checkout.Session;
  subscription: Stripe.Subscription;
  config: AppConfig;
}): VerifiedSubscription | null {
  const { session, subscription, config } = params;
  if (!isSubscriptionActive(subscription.status)) return null;
  const metadata = session.metadata || {};
  const subMeta = subscription.metadata || {};
  const userId = metadata.userId || subMeta.userId || session.client_reference_id || '';
  if (!userId) return null;
  if (session.client_reference_id && session.client_reference_id !== userId) return null;
  if (metadata.userId && metadata.userId !== userId) return null;

  const planTier = resolvePlanTierFromSubscription(config, subscription) ||
    ((subMeta.planTier || metadata.planTier) as Exclude<PlanTier, 'free'> | undefined);
  if (!planTier || !SAAS_PLANS[planTier]) return null;

  const periodSeconds = subscriptionPeriodEnd(subscription);
  const periodEnd = periodSeconds
    ? new Date(periodSeconds * 1000).toISOString()
    : new Date(Date.now() + 86400000 * 30).toISOString();
  const latestInvoice =
    typeof subscription.latest_invoice === 'string'
      ? subscription.latest_invoice
      : subscription.latest_invoice?.id;
  const sessionInvoice =
    typeof (session as unknown as { invoice?: string | { id: string } | null }).invoice === 'string'
      ? ((session as unknown as { invoice?: string }).invoice as string)
      : (session as unknown as { invoice?: { id: string } | null }).invoice?.id;
  const stripeInvoiceId = latestInvoice || sessionInvoice || `in_init_${subscription.id}`;
  const status = mapSubscriptionStatus(subscription.status) || 'active';

  return {
    sessionId: session.id,
    subscriptionId: subscription.id,
    userId,
    planTier,
    storeId: metadata.storeId || subMeta.storeId || undefined,
    amountCents: SAAS_PLANS[planTier].monthlyPriceCents,
    periodEnd,
    stripeInvoiceId,
    status,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
  };
}

/** Retrieve fresh Checkout session + fresh Subscription; only active/trialing subscriptions qualify. */
export async function verifySubscriptionSession(
  config: AppConfig,
  sessionId: string,
  expectedUserId: string,
  expectedPlanTier?: PlanTier
): Promise<VerifiedSubscription | null> {
  const stripe = requireStripe(config);
  let session: Stripe.Checkout.Session;
  try {
    session = await stripe.checkout.sessions.retrieve(sessionId);
  } catch {
    return null;
  }
  if (session.mode !== 'subscription') return null;
  if (session.client_reference_id !== expectedUserId) return null;
  if (session.metadata?.userId && session.metadata.userId !== expectedUserId) return null;
  const subscriptionId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription?.id;
  if (!subscriptionId) return null;

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const verified = verifiedSubscriptionFromStripe({ session, subscription, config });
  if (!verified || verified.userId !== expectedUserId) return null;
  if (expectedPlanTier && verified.planTier !== expectedPlanTier) return null;
  return verified;
}

/**
 * Apply a verified active subscription to a specific store (strict match by storeId or
 * existing stripeSubscriptionId — never first-store-of-owner fallback). Idempotent on
 * invoice ID and subscription ID.
 */
export async function applySubscriptionToStore(
  db: D1Database,
  sub: VerifiedSubscription,
  options: { storeId?: string; requireOwner?: string; allowReplace?: boolean } = {}
) {
  return mutateStore(db, (store) => {
    const target =
      (options.storeId ? store.stores.find((s) => s.id === options.storeId) : undefined) ||
      (sub.storeId ? store.stores.find((s) => s.id === sub.storeId) : undefined) ||
      store.stores.find((s) => s.stripeSubscriptionId === sub.subscriptionId);
    if (!target) throw new Error('STORE_NOT_FOUND');
    if (options.requireOwner && target.ownerId !== options.requireOwner) throw new Error('FORBIDDEN');
    if (target.ownerId !== sub.userId) throw new Error('SUBSCRIPTION_OWNER_MISMATCH');

    // Never let a subscription already attached to another store move to this one, and never
    // orphan a different live Stripe subscription already attached to this store.
    const conflicting = store.stores.find(
      (s) => s.id !== target.id && s.stripeSubscriptionId === sub.subscriptionId
    );
    if (conflicting) throw new Error('SUBSCRIPTION_ALREADY_ATTACHED');
    if (
      target.stripeSubscriptionId &&
      target.stripeSubscriptionId !== sub.subscriptionId &&
      isRealStripeSubscriptionId(target.stripeSubscriptionId) &&
      target.subscriptionStatus !== 'canceled' &&
      !options.allowReplace
    ) {
      throw new Error('SUBSCRIPTION_ALREADY_ATTACHED');
    }

    const plan = SAAS_PLANS[sub.planTier];
    const nowIso = new Date().toISOString();
    target.planTier = sub.planTier;
    target.subscriptionStatus = sub.status || 'active';
    target.status = 'live';
    target.stripeSubscriptionId = sub.subscriptionId;
    if (sub.sessionId && !sub.sessionId.startsWith('cs_dev_')) target.checkoutSessionId = sub.sessionId;
    target.currentPeriodEnd = sub.periodEnd;
    target.cancelAtPeriodEnd = Boolean(sub.cancelAtPeriodEnd);
    target.enabledSetIds = target.enabledSetIds.slice(0, plan.maxSetsPerStore);
    if (!plan.customDomainEnabled) target.customDomain = '';
    target.updatedAt = nowIso;

    let invoice: SubscriptionInvoice | null = null;
    if (sub.stripeInvoiceId && !sub.stripeInvoiceId.startsWith('in_init_') && sub.amountCents > 0) {
      invoice = {
        id: `inv_${randomId('')}`,
        storeId: target.id,
        ownerId: target.ownerId,
        planTier: sub.planTier,
        amountCents: sub.amountCents,
        status: 'paid',
        stripeInvoiceId: sub.stripeInvoiceId,
        periodStart: nowIso,
        periodEnd: sub.periodEnd,
        createdAt: nowIso,
      };
      if (!store.invoices.some((i) => i.stripeInvoiceId === sub.stripeInvoiceId)) {
        store.invoices.unshift(invoice);
      }
      if (
        !store.ledger.some(
          (l) => l.type === 'subscription_charge' && l.referenceId === sub.stripeInvoiceId
        )
      ) {
        store.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: target.id,
          type: 'subscription_charge',
          amountCents: sub.amountCents,
          userId: target.ownerId,
          referenceId: sub.stripeInvoiceId,
          description: `${plan.name} monthly SaaS subscription for ${target.name}`,
          createdAt: nowIso,
        });
      }
    }

    // Consume any pre-store pending subscription record for this subscription.
    store.pendingSubscriptions = store.pendingSubscriptions.filter(
      (ps) => ps.subscriptionId !== sub.subscriptionId
    );

    return { store: target, invoice, solvency: computeStoreSolvencyMetrics(store, target.id) };
  });
}

export function buildPendingSubscription(params: {
  subscription: Stripe.Subscription;
  sessionId: string;
  config: AppConfig;
  existing?: PendingSubscription;
}): PendingSubscription | null {
  const { subscription, sessionId, config, existing } = params;
  const planTier = resolvePlanTierFromSubscription(config, subscription) ||
    ((subscription.metadata?.planTier || '') as Exclude<PlanTier, 'free'> | '');
  if (!planTier || !SAAS_PLANS[planTier]) return null;
  const userId = subscription.metadata?.userId || existing?.userId || '';
  if (!userId) return null;
  const nowIso = new Date().toISOString();
  const periodSeconds = subscriptionPeriodEnd(subscription);
  const latestInvoice =
    typeof subscription.latest_invoice === 'string'
      ? subscription.latest_invoice
      : subscription.latest_invoice?.id;
  return {
    subscriptionId: subscription.id,
    sessionId: existing?.sessionId || sessionId,
    userId,
    planTier,
    status: subscription.status,
    amountCents: SAAS_PLANS[planTier].monthlyPriceCents,
    stripeInvoiceId: existing?.stripeInvoiceId || latestInvoice || '',
    currentPeriodEnd: periodSeconds
      ? new Date(periodSeconds * 1000).toISOString()
      : existing?.currentPeriodEnd || '',
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    storeId: subscription.metadata?.storeId || existing?.storeId,
    createdAt: existing?.createdAt || nowIso,
    updatedAt: nowIso,
  };
}

export function pendingSubscriptionFromInvoice(
  existing: PendingSubscription,
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  config: AppConfig
): PendingSubscription {
  const periodSeconds = subscriptionPeriodEnd(subscription);
  return {
    ...existing,
    status: subscription.status,
    amountCents: invoiceAmountCents(invoice) || existing.amountCents,
    stripeInvoiceId: invoice.id,
    currentPeriodEnd: periodSeconds ? new Date(periodSeconds * 1000).toISOString() : existing.currentPeriodEnd,
    cancelAtPeriodEnd: Boolean(subscription.cancel_at_period_end),
    planTier: resolvePlanTierFromSubscription(config, subscription) || existing.planTier,
    updatedAt: new Date().toISOString(),
  };
}

export async function markStripeEventProcessed(db: D1Database, eventId: string, eventType = ''): Promise<boolean> {
  const result = await db
    .prepare('INSERT OR IGNORE INTO stripe_events (event_id, event_type, processed_at) VALUES (?, ?, ?)')
    .bind(eventId, eventType, new Date().toISOString())
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function recordStripeEventType(db: D1Database, eventId: string, eventType: string) {
  await db.prepare('UPDATE stripe_events SET event_type = ? WHERE event_id = ?').bind(eventType, eventId).run();
}

/** Find store strictly by attached subscription ID, explicit storeId + owner, or metadata storeId + owner. */
export function matchStoreForSubscription(
  data: { stores: RipStore[] },
  subscriptionId: string,
  metadataStoreId?: string,
  metadataUserId?: string,
  preferredStoreId?: string
) {
  const bySub = data.stores.find((s) => s.stripeSubscriptionId === subscriptionId);
  const resolveOwned = (storeId?: string) => {
    if (!storeId) return undefined;
    const found = data.stores.find((s) => s.id === storeId);
    if (!found) return undefined;
    if (metadataUserId && found.ownerId !== metadataUserId) return undefined;
    return found;
  };
  return (
    bySub ||
    resolveOwned(preferredStoreId) ||
    resolveOwned(metadataStoreId)
  );
}

function upsertPendingInSnapshot(
  data: { pendingSubscriptions: PendingSubscription[] },
  row: PendingSubscription
) {
  const idx = data.pendingSubscriptions.findIndex((p) => p.subscriptionId === row.subscriptionId);
  if (idx >= 0) data.pendingSubscriptions[idx] = row;
  else data.pendingSubscriptions.push(row);
}

/**
 * Synchronizes store subscription fields from a freshly retrieved Stripe Subscription.
 * Never activates a store for `incomplete` subscriptions. Never uses event.created ordering.
 */
export async function syncStoreFromSubscription(
  db: D1Database,
  config: AppConfig,
  subscription: Stripe.Subscription,
  options: { deleted?: boolean; preferredStoreId?: string; sessionId?: string } = {}
) {
  return mutateStore(db, (data) => {
    const metaUserId = subscription.metadata?.userId || '';
    const metaStoreId = subscription.metadata?.storeId || undefined;
    const target = matchStoreForSubscription(
      data,
      subscription.id,
      metaStoreId,
      metaUserId || undefined,
      options.preferredStoreId
    );

    const periodSeconds = subscriptionPeriodEnd(subscription);
    const periodEndIso = periodSeconds ? new Date(periodSeconds * 1000).toISOString() : '';
    const nowIso = new Date().toISOString();
    const resolvedPlan = resolvePlanTierFromSubscription(config, subscription);
    const effectivePlanTier = resolvedPlan || target?.planTier || (subscription.metadata?.planTier as PlanTier | undefined);

    if (!target) {
      const pending = buildPendingSubscription({
        subscription: options.deleted
          ? ({ ...subscription, status: 'canceled' } as Stripe.Subscription)
          : subscription,
        sessionId: options.sessionId || '',
        config,
        existing: data.pendingSubscriptions.find((p) => p.subscriptionId === subscription.id),
      });
      if (pending) {
        // session_id has a UNIQUE constraint; synthesize a deterministic placeholder when absent.
        if (!pending.sessionId) pending.sessionId = `sub_${pending.subscriptionId}`;
        upsertPendingInSnapshot(data, pending);
      }
      return { store: null, matched: false };
    }

    const planTierForChecks: PlanTier = effectivePlanTier || 'starter';
    const deletedOrCanceled =
      Boolean(options.deleted) ||
      subscription.status === 'canceled' ||
      subscription.status === 'incomplete_expired';

    if (deletedOrCanceled) {
      if (target.planTier !== 'free' && subscription.metadata?.downgradeToFree === 'true') {
        const freePlan = SAAS_PLANS.free;
        target.planTier = 'free';
        target.subscriptionStatus = 'active';
        target.status = 'live';
        target.stripeSubscriptionId = `sub_free_${randomId('')}`;
        target.cancelAtPeriodEnd = false;
        target.packPriceCents = HOSTED_PACK_PRICE_CENTS;
        target.customDomain = '';
        target.enabledSetIds = target.enabledSetIds.slice(0, freePlan.maxSetsPerStore);
      } else if (target.planTier === 'free') {
        target.subscriptionStatus = 'canceled';
        target.cancelAtPeriodEnd = false;
      } else {
        target.subscriptionStatus = 'canceled';
        target.status = 'paused';
        target.cancelAtPeriodEnd = false;
      }
      if (periodEndIso) target.currentPeriodEnd = periodEndIso;
      target.updatedAt = nowIso;
      data.pendingSubscriptions = data.pendingSubscriptions.filter(
        (ps) => ps.subscriptionId !== subscription.id
      );
      return { store: target, matched: true };
    }

    // Never activate or overwrite a store from an `incomplete` (unpaid first invoice) subscription.
    if (subscription.status === 'incomplete') {
      const pending = buildPendingSubscription({
        subscription,
        sessionId: options.sessionId || '',
        config,
        existing: data.pendingSubscriptions.find((p) => p.subscriptionId === subscription.id),
      });
      if (pending) {
        if (!pending.sessionId) pending.sessionId = `sub_${pending.subscriptionId}`;
        pending.status = 'incomplete';
        upsertPendingInSnapshot(data, pending);
      }
      return { store: target, matched: true, incompleteSkipped: true };
    }

    const mapped = mapSubscriptionStatus(subscription.status);
    if (!mapped) return { store: target, matched: true };

    // Guard against attaching one Stripe subscription to two different stores.
    const conflicting = data.stores.find(
      (s) => s.id !== target.id && s.stripeSubscriptionId === subscription.id
    );
    if (conflicting) return { store: null, matched: false, conflict: true };

    const prevStatus = target.subscriptionStatus;
    const planTier = planTierForChecks;
    const plan = SAAS_PLANS[planTier];
    if (plan && planTier !== 'free') {
      target.planTier = planTier;
      target.enabledSetIds = target.enabledSetIds.slice(0, plan.maxSetsPerStore);
      if (!plan.customDomainEnabled) target.customDomain = '';
    }
    target.stripeSubscriptionId = subscription.id;
    target.subscriptionStatus = mapped;
    target.cancelAtPeriodEnd = Boolean(subscription.cancel_at_period_end);
    if (periodEndIso) target.currentPeriodEnd = periodEndIso;

    if (mapped === 'active' || mapped === 'trialing') {
      // Reactivate on checkout/new activation or recovery from past_due/canceled; preserve manual pauses.
      if (prevStatus !== 'active' && prevStatus !== 'trialing') target.status = 'live';
      data.pendingSubscriptions = data.pendingSubscriptions.filter(
        (ps) => ps.subscriptionId !== subscription.id
      );
    } else if (mapped === 'past_due') {
      // Dunning grace: stay live while Stripe retries payment.
    } else if (mapped === 'canceled') {
      if (target.planTier !== 'free') {
        target.status = 'paused';
        target.cancelAtPeriodEnd = false;
      }
    }
    target.updatedAt = nowIso;
    return { store: target, matched: true };
  });
}

/** Records a paid invoice (deduped by stripe_invoice_id) + subscription_charge ledger atomically. */
export async function recordInvoiceOnStore(
  db: D1Database,
  config: AppConfig,
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription
) {
  const invoiceId = invoice.id;
  const amountCents = invoiceAmountCents(invoice);
  const metaUserId = subscription.metadata?.userId || '';
  return mutateStore(db, (data) => {
    const target = matchStoreForSubscription(
      data,
      subscription.id,
      subscription.metadata?.storeId || undefined,
      metaUserId || undefined
    );
    const nowIso = new Date().toISOString();
    const periodSeconds = subscriptionPeriodEnd(subscription);
    const periodEndIso = periodSeconds
      ? new Date(periodSeconds * 1000).toISOString()
      : target?.currentPeriodEnd || '';

    if (!target) {
      const existing = data.pendingSubscriptions.find((p) => p.subscriptionId === subscription.id);
      if (existing) {
        const updated = pendingSubscriptionFromInvoice(existing, invoice, subscription, config);
        upsertPendingInSnapshot(data, updated);
      }
      return { matched: false };
    }

    const mapped = mapSubscriptionStatus(subscription.status);
    if (mapped && subscription.status !== 'incomplete') {
      const prev = target.subscriptionStatus;
      target.subscriptionStatus = mapped;
      if (mapped === 'active' || mapped === 'trialing') {
        if (prev !== 'active' && prev !== 'trialing') target.status = 'live';
      } else if (mapped === 'past_due') {
        // Dunning grace: store remains live.
      }
    }
    const resolvedPlan = resolvePlanTierFromSubscription(config, subscription);
    if (resolvedPlan) {
      target.planTier = resolvedPlan;
      target.enabledSetIds = target.enabledSetIds.slice(0, SAAS_PLANS[resolvedPlan].maxSetsPerStore);
      if (!SAAS_PLANS[resolvedPlan].customDomainEnabled) target.customDomain = '';
    }
    if (periodEndIso) target.currentPeriodEnd = periodEndIso;
    target.cancelAtPeriodEnd = Boolean(subscription.cancel_at_period_end);
    target.updatedAt = nowIso;

    if (amountCents > 0 && !data.invoices.some((i) => i.stripeInvoiceId === invoiceId)) {
      data.invoices.unshift({
        id: `inv_${randomId('')}`,
        storeId: target.id,
        ownerId: target.ownerId,
        planTier: resolvedPlan || target.planTier,
        amountCents,
        status: 'paid',
        stripeInvoiceId: invoiceId,
        periodStart: nowIso,
        periodEnd: periodEndIso || nowIso,
        createdAt: nowIso,
      } satisfies SubscriptionInvoice);
    }
    if (
      amountCents > 0 &&
      !data.ledger.some((l) => l.type === 'subscription_charge' && l.referenceId === invoiceId)
    ) {
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: target.id,
        type: 'subscription_charge',
        amountCents,
        userId: target.ownerId,
        referenceId: invoiceId,
        description: `${SAAS_PLANS[resolvedPlan || target.planTier].name} subscription invoice for ${target.name}`,
        createdAt: nowIso,
      });
    }
    return { matched: true };
  });
}
