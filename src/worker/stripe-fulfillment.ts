import { randomId } from './auth.ts';
import {
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  sanitizeUserForClient,
} from './db.ts';
import type { AppConfig } from './env.ts';
import { SAAS_PLANS } from './plans.ts';
import { requireStripe, retrieveCheckoutSession, subscriptionPeriodEnd } from './stripe.ts';
import type { PlanTier, SubscriptionInvoice } from './types.ts';

export interface VerifiedPayment {
  paymentIntentId: string;
  sessionId: string;
  userId: string;
  amountCents: number;
  purpose: 'deposit' | 'single_rip' | 'store_reserve';
  groupId?: number;
  storeId?: string;
}

export async function verifyPaymentSession(
  config: AppConfig,
  sessionId: string,
  expectedUserId: string,
  stripeSecretKey?: string
): Promise<VerifiedPayment | null> {
  let session;
  try {
    session = await retrieveCheckoutSession(config, sessionId, stripeSecretKey);
  } catch {
    return null;
  }
  if (session.payment_status !== 'paid' || session.mode !== 'payment') return null;
  if (session.client_reference_id && session.client_reference_id !== expectedUserId) return null;

  const metadata = session.metadata || {};
  if (metadata.userId && metadata.userId !== expectedUserId) return null;
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : (session.payment_intent?.id ?? '');
  const purpose = metadata.purpose;
  if (
    (purpose !== 'deposit' && purpose !== 'single_rip' && purpose !== 'store_reserve') ||
    !paymentIntentId
  ) {
    return null;
  }
  const amountCents = session.amount_total ?? 0;
  if (amountCents <= 0) return null;
  return {
    paymentIntentId,
    sessionId: session.id,
    userId: expectedUserId,
    amountCents,
    purpose,
    groupId: metadata.groupId ? Number(metadata.groupId) : undefined,
    storeId: metadata.storeId || undefined,
  };
}

/**
 * Atomically credits a verified wallet deposit. Safe to call from both the Stripe
 * webhook and the browser's post-checkout confirmation: ledger + stripe_payments
 * guards prevent double credit.
 */
export async function fulfillDeposit(db: D1Database, payment: VerifiedPayment) {
  return mutateStore(db, (store) => {
    const alreadyPaid = store.ledger.some((l) => l.referenceId === payment.paymentIntentId);
    const user = store.users.find((u) => u.id === payment.userId);
    if (alreadyPaid) {
      return { user: user ? sanitizeUserForClient(user) : null, duplicate: true };
    }
    if (!user) throw new Error('USER_NOT_FOUND');

    user.balanceCents += payment.amountCents;
    store.liquidity.treasuryReserveCents += payment.amountCents;
    const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
    if (flagship) {
      flagship.liquidity.treasuryReserveCents += payment.amountCents;
      flagship.liquidity.lastUpdatedAt = new Date().toISOString();
    }
    store.liquidity.lastUpdatedAt = new Date().toISOString();

    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: FLAGSHIP_STORE_ID,
      type: 'stripe_deposit',
      amountCents: payment.amountCents,
      userId: user.id,
      referenceId: payment.paymentIntentId,
      description: `Stripe deposit ($${(payment.amountCents / 100).toFixed(2)})`,
      createdAt: new Date().toISOString(),
    });
    return { user: sanitizeUserForClient(user), duplicate: false };
  });
}

/** Merchant reserve top-up paid through Stripe Checkout. */
export async function fulfillStoreReserve(db: D1Database, payment: VerifiedPayment) {
  return mutateStore(db, (store) => {
    const referenceId = `reserve_${payment.paymentIntentId}`;
    if (store.ledger.some((l) => l.referenceId === referenceId)) return { duplicate: true };
    const target =
      (payment.storeId ? store.stores.find((s) => s.id === payment.storeId) : null) ||
      store.stores.find((s) => s.ownerId === payment.userId);
    if (!target) throw new Error('STORE_NOT_FOUND');

    target.liquidity.treasuryReserveCents += payment.amountCents;
    target.liquidity.lastUpdatedAt = new Date().toISOString();
    target.updatedAt = new Date().toISOString();
    if (target.id === FLAGSHIP_STORE_ID) {
      store.liquidity.treasuryReserveCents += payment.amountCents;
      store.liquidity.lastUpdatedAt = new Date().toISOString();
    }
    store.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: target.id,
      type: 'treasury_injection',
      amountCents: payment.amountCents,
      userId: payment.userId,
      referenceId,
      description: `Stripe reserve deposit for ${target.name} ($${(payment.amountCents / 100).toFixed(2)})`,
      createdAt: new Date().toISOString(),
    });
    return {
      duplicate: false,
      solvency: computeStoreSolvencyMetrics(store, target.id),
    };
  });
}

export async function fulfillSingleRipPaymentWebhook(db: D1Database, payment: VerifiedPayment) {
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

/** Atomically marks a recorded single-rip payment as redeemed, preventing replay. */
export async function consumeSingleRipPayment(
  db: D1Database,
  paymentIntentId: string,
  userId: string
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE stripe_payments SET redeemed = 1
       WHERE payment_intent = ? AND user_id = ? AND purpose = 'single_rip' AND redeemed = 0`
    )
    .bind(paymentIntentId, userId)
    .run();
  return (row.meta?.changes ?? 0) === 1;
}

export async function releaseSingleRipPayment(db: D1Database, paymentIntentId: string) {
  await db.prepare('UPDATE stripe_payments SET redeemed = 0 WHERE payment_intent = ?').bind(paymentIntentId).run();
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
}

export async function verifySubscriptionSession(
  config: AppConfig,
  sessionId: string,
  expectedUserId: string,
  expectedPlanTier?: PlanTier
): Promise<VerifiedSubscription | null> {
  const stripe = requireStripe(config);
  const session = await stripe.checkout.sessions.retrieve(sessionId);
  if (session.mode !== 'subscription' || session.payment_status !== 'paid') return null;
  if (session.client_reference_id && session.client_reference_id !== expectedUserId) return null;
  const metadata = session.metadata || {};
  if (metadata.userId && metadata.userId !== expectedUserId) return null;
  const planTier = metadata.planTier as PlanTier | undefined;
  if (!planTier || !SAAS_PLANS[planTier]) return null;
  if (expectedPlanTier && planTier !== expectedPlanTier) return null;
  const subscriptionId = typeof session.subscription === 'string'
    ? session.subscription
    : session.subscription?.id;
  if (!subscriptionId) return null;

  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const periodSeconds = subscriptionPeriodEnd(subscription);
  if (!periodSeconds) return null;
  const periodEnd = new Date(periodSeconds * 1000).toISOString();
  const latestInvoice =
    typeof subscription.latest_invoice === 'string'
      ? subscription.latest_invoice
      : subscription.latest_invoice?.id;
  return {
    sessionId: session.id,
    subscriptionId,
    userId: expectedUserId,
    planTier,
    storeId: metadata.storeId || undefined,
    amountCents: session.amount_total ?? SAAS_PLANS[planTier].monthlyPriceCents,
    periodEnd,
    stripeInvoiceId:
      typeof session.invoice === 'string'
        ? session.invoice
        : (session.invoice?.id ?? latestInvoice ?? `in_${randomId('')}`),
  };
}

/** Apply a verified subscription checkout (new store or plan change) to a store owned by userId. */
export async function applySubscriptionToStore(
  db: D1Database,
  sub: VerifiedSubscription,
  options: { storeId?: string; requireOwner?: string }
) {
  return mutateStore(db, (store) => {
    const target =
      (options.storeId ? store.stores.find((s) => s.id === options.storeId) : null) ||
      (sub.storeId ? store.stores.find((s) => s.id === sub.storeId) : null) ||
      (options.requireOwner
        ? store.stores.find((s) => s.ownerId === options.requireOwner)
        : undefined);
    if (!target) throw new Error('STORE_NOT_FOUND');
    if (options.requireOwner && target.ownerId !== options.requireOwner) throw new Error('FORBIDDEN');

    const plan = SAAS_PLANS[sub.planTier];
    const nowIso = new Date().toISOString();
    target.planTier = sub.planTier;
    target.subscriptionStatus = 'active';
    target.status = 'live';
    target.stripeSubscriptionId = sub.subscriptionId;
    target.currentPeriodEnd = sub.periodEnd;
    target.enabledSetIds = target.enabledSetIds.slice(0, plan.maxSetsPerStore);
    if (!plan.customDomainEnabled) target.customDomain = '';
    target.updatedAt = nowIso;

    const invoice: SubscriptionInvoice = {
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
    if (!store.invoices.some((i) => i.stripeInvoiceId === invoice.stripeInvoiceId)) {
      store.invoices.unshift(invoice);
    }
    if (!store.ledger.some((l) => l.referenceId === sub.stripeInvoiceId)) {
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
    return { store: target, invoice, solvency: computeStoreSolvencyMetrics(store, target.id) };
  });
}

export async function markStripeEventProcessed(db: D1Database, eventId: string): Promise<boolean> {
  const result = await db
    .prepare('INSERT OR IGNORE INTO stripe_events (event_id, event_type, processed_at) VALUES (?, ?, ?)')
    .bind(eventId, '', new Date().toISOString())
    .run();
  return (result.meta?.changes ?? 0) === 1;
}

export async function recordStripeEventType(db: D1Database, eventId: string, eventType: string) {
  await db.prepare('UPDATE stripe_events SET event_type = ? WHERE event_id = ?').bind(eventType, eventId).run();
}


