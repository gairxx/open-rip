import { Hono } from 'hono';
import type Stripe from 'stripe';
import { randomId } from '../auth.ts';
import { FLAGSHIP_STORE_ID, mutateStore, readStore } from '../db.ts';
import type { AppConfig } from '../env.ts';
import {
  freePlayStoreReserveShareCents,
  revokeUnshippedClaimPull,
} from '../free-play.ts';
import { flushMerchantPayouts, handleMerchantPayoutReversed, handleWithdrawalTransferReversed } from '../payouts.ts';
import { AppError, type AppContext, type AppEnv } from '../security.ts';
import {
  constructEventNotification,
  constructWebhookEvent,
  invoiceSubscriptionId,
  isRecipientTransfersActive,
  isStripeMissingResourceError,
  mapSubscriptionStatus,
  requireStripe,
  retrieveV2Account,
} from '../stripe.ts';
import {
  applySubscriptionToStore,
  fulfillDeposit,
  fulfillFreePlayClaimPayment,
  fulfillSingleRipPaymentWebhook,
  fulfillStoreReserve,
  markStripeEventProcessed,
  recordInvoiceOnStore,
  recordStripeEventType,
  syncStoreFromSubscription,
  verifiedPaymentFromSession,
  verifiedSubscriptionFromStripe,
} from '../stripe-fulfillment.ts';
import type { StoreData } from '../types.ts';

export const webhookRoutes = new Hono<AppEnv>();

function syncPoolMirror(data: StoreData) {
  const flagship = data.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
  if (flagship) {
    flagship.liquidity.treasuryReserveCents = data.liquidity.treasuryReserveCents;
    flagship.liquidity.lastUpdatedAt = data.liquidity.lastUpdatedAt;
  }
}

async function safeRetrieve<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    if (isStripeMissingResourceError(err)) return null;
    throw err;
  }
}

async function handlePaymentCheckout(
  db: D1Database,
  config: AppConfig,
  sessionId: string
): Promise<void> {
  const stripe = requireStripe(config);
  const session = await safeRetrieve(() => stripe.checkout.sessions.retrieve(sessionId));
  if (!session) return;
  if (session.mode !== 'payment') return;
  if (session.payment_status !== 'paid') return;

  const payment = verifiedPaymentFromSession(session);
  if (!payment) return;

  const exists = await readStore(db, (data) => {
    const user = data.users.find((u) => u.id === payment.userId);
    if (!user) return { user: false, storeOk: false };
    if (payment.purpose === 'store_reserve') {
      const target = payment.storeId ? data.stores.find((s) => s.id === payment.storeId) : undefined;
      return { user: true, storeOk: Boolean(target && target.ownerId === payment.userId) };
    }
    if (payment.purpose === 'free_play_claim') {
      // Do NOT short-circuit missing/mismatched pulls here: fulfillFreePlayClaimPayment verifies
      // ownership inside mutateStore and auto-refunds unclaimable payments so funds are never kept.
      return { user: true, storeOk: true };
    }
    return { user: true, storeOk: true };
  });
  if (!exists.user || !exists.storeOk) {
    console.warn(`Stripe payment ${session.id} user/store mismatch; skipping fulfillment.`);
    return;
  }

  if (payment.purpose === 'deposit') {
    await fulfillDeposit(db, payment);
  } else if (payment.purpose === 'store_reserve') {
    await fulfillStoreReserve(db, payment);
  } else if (payment.purpose === 'single_rip') {
    await fulfillSingleRipPaymentWebhook(db, payment);
  } else if (payment.purpose === 'free_play_claim') {
    await fulfillFreePlayClaimPayment(db, config, payment);
  }
}

async function handleSubscriptionCheckout(
  db: D1Database,
  config: AppConfig,
  sessionId: string
): Promise<void> {
  const stripe = requireStripe(config);
  const session = await safeRetrieve(() => stripe.checkout.sessions.retrieve(sessionId));
  if (!session || session.mode !== 'subscription') return;

  const subscriptionId =
    typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  if (!subscriptionId) return;
  const subscription = await safeRetrieve(() => stripe.subscriptions.retrieve(subscriptionId));
  if (!subscription) return;

  await syncStoreFromSubscription(db, config, subscription, { sessionId: session.id });

  // If active/trialing and matched to an existing store with a known storeId, record first invoice too.
  if (subscription.status === 'active' || subscription.status === 'trialing') {
    const verified = verifiedSubscriptionFromStripe({ session, subscription, config });
    const targetStore = await readStore(db, (data) =>
      data.stores.find((s) => s.stripeSubscriptionId === subscription.id)
    );
    if (verified && targetStore) {
      await applySubscriptionToStore(
        db,
        { ...verified, sessionId: session.id },
        { storeId: targetStore.id, requireOwner: targetStore.ownerId }
      );
    }
  }
}

async function handleInvoicePaid(db: D1Database, config: AppConfig, invoiceId: string) {
  const stripe = requireStripe(config);
  const invoice = await safeRetrieve(() => stripe.invoices.retrieve(invoiceId));
  if (!invoice) return;
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return;
  const subscription = await safeRetrieve(() => stripe.subscriptions.retrieve(subscriptionId));
  if (!subscription) return;
  await recordInvoiceOnStore(db, config, invoice, subscription);
}

async function handleInvoicePaymentFailed(db: D1Database, config: AppConfig, invoiceId: string) {
  const stripe = requireStripe(config);
  const invoice = await safeRetrieve(() => stripe.invoices.retrieve(invoiceId));
  const subscriptionId = invoice ? invoiceSubscriptionId(invoice) : null;
  if (!subscriptionId) return;
  const subscription = await safeRetrieve(() => stripe.subscriptions.retrieve(subscriptionId));
  if (!subscription) return;

  await mutateStore(db, (data) => {
    const metaUserId = subscription.metadata?.userId || '';
    const metaStoreId = subscription.metadata?.storeId || '';
    const target =
      data.stores.find((s) => s.stripeSubscriptionId === subscriptionId) ||
      (metaStoreId
        ? data.stores.find((s) => s.id === metaStoreId && (!metaUserId || s.ownerId === metaUserId))
        : undefined);
    const nowIso = new Date().toISOString();
    if (target) {
      target.subscriptionStatus = 'past_due';
      // Dunning grace: keep storefront live while Stripe retries collection.
      target.status = 'live';
      target.updatedAt = nowIso;
    } else {
      const pending = data.pendingSubscriptions.find((p) => p.subscriptionId === subscriptionId);
      if (pending) {
        pending.status = 'past_due';
        pending.updatedAt = nowIso;
      }
    }
  });
}

async function handleSubscriptionLifecycle(
  db: D1Database,
  config: AppConfig,
  subscriptionId: string,
  deleted: boolean,
  eventSnapshot?: Stripe.Subscription
) {
  const stripe = requireStripe(config);
  const fresh = await safeRetrieve(() => stripe.subscriptions.retrieve(subscriptionId));
  if (!fresh && !deleted) {
    // No fresh object for a non-deleted event: never guess status from stale snapshot.
    return;
  }
  const subscription =
    fresh ||
    ({
      ...eventSnapshot,
      id: subscriptionId,
      status: 'canceled',
    } as Stripe.Subscription);
  if (deleted && fresh && fresh.status !== 'canceled') {
    // Fresh Stripe retrieve wins over a stale `deleted` delivery.
    return syncStoreFromSubscription(db, config, fresh);
  }
  await syncStoreFromSubscription(db, config, subscription, {
    deleted: deleted && (!fresh || fresh.status === 'canceled'),
  });
}

interface PaymentOrigin {
  paymentIntentId: string;
  chargeId: string;
  userId: string;
  purpose: string;
  storeId?: string;
  amountCents: number;
}

async function resolvePaymentOrigin(
  config: AppConfig,
  charge: Stripe.Charge
): Promise<PaymentOrigin | null> {
  const stripe = requireStripe(config);
  const paymentIntentId =
    typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id || '';
  const metadata: Record<string, string> = { ...(charge.metadata || {}) };
  let sessionAmount = 0;

  if (paymentIntentId) {
    const pi = await safeRetrieve(() => stripe.paymentIntents.retrieve(paymentIntentId));
    if (pi?.metadata) Object.assign(metadata, pi.metadata);
    if (!metadata.purpose || !metadata.userId) {
      const sessions = await safeRetrieve(() =>
        stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 })
      );
      const sess = sessions?.data?.[0];
      if (sess) {
        for (const [k, v] of Object.entries(sess.metadata || {})) {
          if (typeof v === 'string' && v && !metadata[k]) metadata[k] = v;
        }
        sessionAmount = sess.amount_total || 0;
      }
    }
  }

  if (!metadata.userId) return null;
  return {
    paymentIntentId,
    chargeId: charge.id,
    userId: metadata.userId,
    purpose: metadata.purpose || '',
    storeId: metadata.storeId || undefined,
    amountCents: sessionAmount || charge.amount || 0,
  };
}

/** Claws back cash left in platform Stripe balance from user wallet, tracking shortfall as debt. */
function clawbackFromUserAndPool(
  data: StoreData,
  user: { id: string; balanceCents: number; clawbackDebtCents?: number },
  amountCents: number
): { walletPart: number; shortfall: number } {
  const walletPart = Math.min(Math.max(0, user.balanceCents), Math.max(0, amountCents));
  const shortfall = Math.max(0, amountCents - walletPart);
  user.balanceCents = Math.max(0, user.balanceCents - walletPart);
  if (shortfall > 0) user.clawbackDebtCents = (user.clawbackDebtCents || 0) + shortfall;
  data.liquidity.treasuryReserveCents = Math.max(
    0,
    data.liquidity.treasuryReserveCents - amountCents
  );
  data.liquidity.lastUpdatedAt = new Date().toISOString();
  syncPoolMirror(data);
  return { walletPart, shortfall };
}

async function handleChargeRefunded(db: D1Database, config: AppConfig, chargeId: string) {
  const stripe = requireStripe(config);
  const charge = await safeRetrieve(() => stripe.charges.retrieve(chargeId));
  if (!charge) return;
  const origin = await resolvePaymentOrigin(config, charge);
  if (!origin) return;

  const refunds = await stripe.refunds.list({ charge: chargeId, limit: 100 });
  for (const refund of refunds.data || []) {
    if (refund.status === 'failed' || refund.status === 'canceled') continue;
    const refId = `refund_${refund.id}`;
    const amount = refund.amount;
    if (amount <= 0) continue;

    await mutateStore(db, (data) => {
      const ledgerType =
        origin.purpose === 'store_reserve'
          ? 'reserve_reversal'
          : origin.purpose === 'deposit'
            ? 'deposit_reversal'
            : 'payment_reversal';
      if (data.ledger.some((l) => l.referenceId === refId)) return;
      const user = data.users.find((u) => u.id === origin.userId);
      if (!user) return;
      const nowIso = new Date().toISOString();

      if (origin.purpose === 'store_reserve' && origin.storeId) {
        const target = data.stores.find((s) => s.id === origin.storeId && s.ownerId === origin.userId);
        if (target) {
          target.liquidity.treasuryReserveCents = Math.max(
            0,
            target.liquidity.treasuryReserveCents - amount
          );
          target.liquidity.lastUpdatedAt = nowIso;
          data.liquidity.treasuryReserveCents = Math.max(
            0,
            data.liquidity.treasuryReserveCents - amount
          );
          data.liquidity.lastUpdatedAt = nowIso;
          syncPoolMirror(data);
          data.ledger.unshift({
            id: `led_${randomId('')}`,
            storeId: target.id,
            type: 'reserve_reversal',
            amountCents: -amount,
            userId: user.id,
            referenceId: refId,
            description: `Stripe refund ${refund.id} reversed merchant reserve deposit ($${(amount / 100).toFixed(2)})`,
            createdAt: nowIso,
          });
          return;
        }
      }

      if (origin.purpose === 'single_rip') {
        // Single-rip pack cash never sat in the buyer's wallet: reverse store reserve & pool P directly.
        const target = origin.storeId
          ? data.stores.find((s) => s.id === origin.storeId && s.id !== FLAGSHIP_STORE_ID)
          : undefined;
        if (target) {
          target.liquidity.treasuryReserveCents = Math.max(
            0,
            target.liquidity.treasuryReserveCents - amount
          );
          target.liquidity.lastUpdatedAt = nowIso;
        }
        data.liquidity.treasuryReserveCents = Math.max(
          0,
          data.liquidity.treasuryReserveCents - amount
        );
        data.liquidity.lastUpdatedAt = nowIso;
        syncPoolMirror(data);
        data.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: target?.id || FLAGSHIP_STORE_ID,
          type: 'payment_reversal',
          amountCents: -amount,
          userId: user.id,
          referenceId: refId,
          description: `Stripe refund ${refund.id} reversed single-rip payment ($${(amount / 100).toFixed(2)})`,
          createdAt: nowIso,
        });
        return;
      }

      if (origin.purpose === 'free_play_claim') {
        // Free Play claim cash never entered the buyer's wallet. If the payment was applied to a
        // claim, reverse pool/store reserves and revoke unshipped claimed cards on full reversal;
        // if it was never applied (e.g. auto-refund of an unclaimable payment), touch no reserves.
        const revRef = `claim_rev_${origin.paymentIntentId}:${refund.id}`;
        if (data.ledger.some((l) => l.referenceId === revRef)) return;
        const claimLedger = data.ledger.find(
          (l) => l.type === 'free_play_claim' && l.referenceId === `claim_${origin.paymentIntentId}`
        );
        const pull = data.pulls.find(
          (p) => p.pullKind === 'free_play' && p.stripePaymentId === origin.paymentIntentId
        );
        const alreadyReversedCents = data.ledger
          .filter(
            (l) =>
              l.type === 'payment_reversal' &&
              l.referenceId.startsWith(`claim_rev_${origin.paymentIntentId}:`)
          )
          .reduce((sum, l) => sum + Math.abs(l.amountCents), 0);
        const claimTotalCents = pull?.claimPriceCents ?? origin.amountCents;
        const reverseNow = claimLedger
          ? Math.max(0, Math.min(amount, claimTotalCents - alreadyReversedCents))
          : 0;

        if (reverseNow > 0) {
          const storeId = pull?.storeId || origin.storeId;
          const target = storeId
            ? data.stores.find((s) => s.id === storeId && s.id !== FLAGSHIP_STORE_ID)
            : undefined;
          if (target && claimTotalCents > 0) {
            const reserveShareCents = freePlayStoreReserveShareCents(
              target.planTier,
              claimTotalCents
            );
            const reserveReverseNow = Math.min(
              Math.max(0, target.liquidity.treasuryReserveCents),
              Math.round((reserveShareCents * reverseNow) / claimTotalCents)
            );
            target.liquidity.treasuryReserveCents -= reserveReverseNow;
            target.liquidity.lastUpdatedAt = nowIso;
          }
          data.liquidity.treasuryReserveCents = Math.max(
            0,
            data.liquidity.treasuryReserveCents - reverseNow
          );
          data.liquidity.lastUpdatedAt = nowIso;
          syncPoolMirror(data);
          if (alreadyReversedCents + reverseNow >= claimTotalCents) {
            revokeUnshippedClaimPull(data, origin.paymentIntentId, nowIso);
          }
        }

        data.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: pull?.storeId || origin.storeId || FLAGSHIP_STORE_ID,
          type: 'payment_reversal',
          amountCents: -reverseNow,
          userId: user.id,
          referenceId: revRef,
          description: claimLedger
            ? `Stripe refund ${refund.id} reversed Free Play claim payment ($${(reverseNow / 100).toFixed(2)})`
            : `Stripe refund ${refund.id} for unapplied Free Play claim payment (no reserves affected)`,
          createdAt: nowIso,
        });
        return;
      }

      clawbackFromUserAndPool(data, user, amount);
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: origin.purpose === 'store_reserve' ? undefined : FLAGSHIP_STORE_ID,
        type: ledgerType,
        amountCents: -amount,
        userId: user.id,
        referenceId: refId,
        description: `Stripe refund ${refund.id} clawed back from wallet/reserve ($${(amount / 100).toFixed(2)})`,
        createdAt: nowIso,
      });
    });

    // Permanently burn (redeemed = 2) a refunded single-rip/claim payment so release/retry cannot revive it.
    if (origin.purpose === 'single_rip' || origin.purpose === 'free_play_claim') {
      await db
        .prepare('UPDATE stripe_payments SET redeemed = 2 WHERE payment_intent = ?')
        .bind(origin.paymentIntentId)
        .run();
    }
  }
}

async function handleDisputeCreated(db: D1Database, config: AppConfig, disputeId: string) {
  const stripe = requireStripe(config);
  const dispute = await safeRetrieve(() => stripe.disputes.retrieve(disputeId));
  if (!dispute || dispute.status === 'won' || dispute.status === 'warning_closed') return;
  const chargeId = typeof dispute.charge === 'string' ? dispute.charge : dispute.charge?.id;
  if (!chargeId) return;
  const charge = await safeRetrieve(() => stripe.charges.retrieve(chargeId));
  if (!charge) return;
  const origin = await resolvePaymentOrigin(config, charge);
  if (!origin) return;

  const amount = dispute.amount;
  await mutateStore(db, (data) => {
    const mainRef = `dispute_${dispute.id}`;
    if (data.ledger.some((l) => l.referenceId === mainRef)) return;
    const user = data.users.find((u) => u.id === origin.userId);
    if (!user) return;
    const nowIso = new Date().toISOString();

    let remaining = amount;
    if (origin.purpose === 'store_reserve' && origin.storeId) {
      const target = data.stores.find((s) => s.id === origin.storeId && s.ownerId === origin.userId);
      if (target) {
        const fromReserve = Math.min(Math.max(0, target.liquidity.treasuryReserveCents), remaining);
        if (fromReserve > 0) {
          target.liquidity.treasuryReserveCents -= fromReserve;
          remaining -= fromReserve;
          data.ledger.unshift({
            id: `led_${randomId('')}`,
            storeId: target.id,
            type: 'dispute_clawback',
            amountCents: -fromReserve,
            userId: user.id,
            referenceId: `dispute_reserve_${dispute.id}`,
            description: `Dispute ${dispute.id} reserve holdback`,
            createdAt: nowIso,
          });
        }
      }
    }

    if (origin.purpose === 'single_rip') {
      // Burn the pack payment and absorb dispute from store/platform reserves (never buyer wallet).
      const target = origin.storeId
        ? data.stores.find((s) => s.id === origin.storeId && s.id !== FLAGSHIP_STORE_ID)
        : undefined;
      const fromReserve = target
        ? Math.min(Math.max(0, target.liquidity.treasuryReserveCents), amount)
        : 0;
      if (target && fromReserve > 0) {
        target.liquidity.treasuryReserveCents -= fromReserve;
        target.liquidity.lastUpdatedAt = nowIso;
        data.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: target.id,
          type: 'dispute_clawback',
          amountCents: -fromReserve,
          userId: user.id,
          referenceId: `dispute_reserve_${dispute.id}`,
          description: `Dispute ${dispute.id} single-rip reserve holdback`,
          createdAt: nowIso,
        });
      }
      data.liquidity.treasuryReserveCents = Math.max(0, data.liquidity.treasuryReserveCents - amount);
      data.liquidity.lastUpdatedAt = nowIso;
      syncPoolMirror(data);
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: target?.id || FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: 0,
        userId: user.id,
        referenceId: mainRef,
        description: `Dispute ${dispute.id} single-rip payment held back from reserve/pool`,
        createdAt: nowIso,
      });
      return;
    }

    if (origin.purpose === 'free_play_claim') {
      // Disputed Free Play claim cash: absorb from pool/store reserves (never buyer wallet),
      // and revoke unshipped claimed cards so a chargeback cannot keep both cash and card.
      const claimLedger = data.ledger.find(
        (l) => l.type === 'free_play_claim' && l.referenceId === `claim_${origin.paymentIntentId}`
      );
      const pull = data.pulls.find(
        (p) => p.pullKind === 'free_play' && p.stripePaymentId === origin.paymentIntentId
      );
      if (claimLedger) {
        const storeId = pull?.storeId || origin.storeId;
        const target = storeId
          ? data.stores.find((s) => s.id === storeId && s.id !== FLAGSHIP_STORE_ID)
          : undefined;
        const fromReserve = target
          ? Math.min(Math.max(0, target.liquidity.treasuryReserveCents), amount)
          : 0;
        if (target && fromReserve > 0) {
          target.liquidity.treasuryReserveCents -= fromReserve;
          target.liquidity.lastUpdatedAt = nowIso;
          data.ledger.unshift({
            id: `led_${randomId('')}`,
            storeId: target.id,
            type: 'dispute_clawback',
            amountCents: -fromReserve,
            userId: user.id,
            referenceId: `dispute_reserve_${dispute.id}`,
            description: `Dispute ${dispute.id} Free Play claim reserve holdback`,
            createdAt: nowIso,
          });
        }
        data.liquidity.treasuryReserveCents = Math.max(0, data.liquidity.treasuryReserveCents - amount);
        data.liquidity.lastUpdatedAt = nowIso;
        syncPoolMirror(data);
        revokeUnshippedClaimPull(data, origin.paymentIntentId, nowIso);
      }
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: claimLedger ? -amount : 0,
        userId: user.id,
        referenceId: `dispute_pool_${dispute.id}`,
        description: claimLedger
          ? `Dispute ${dispute.id} pool holdback for Free Play claim`
          : `Dispute ${dispute.id} pool marker (unapplied claim; no pool funds deducted)`,
        createdAt: nowIso,
      });
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: pull?.storeId || origin.storeId || FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: 0,
        userId: user.id,
        referenceId: mainRef,
        description: claimLedger
          ? `Dispute ${dispute.id} Free Play claim payment held back from reserve/pool`
          : `Dispute ${dispute.id} unapplied Free Play claim payment (no reserves affected)`,
        createdAt: nowIso,
      });
      return;
    }

    // Wallet/deposit clawback: walletPart leaves user wallet, shortfall tracked as clawback debt.
    const walletPart = Math.min(Math.max(0, user.balanceCents), remaining);
    const shortfall = Math.max(0, remaining - walletPart);
    user.balanceCents = Math.max(0, user.balanceCents - walletPart);
    if (shortfall > 0) user.clawbackDebtCents = (user.clawbackDebtCents || 0) + shortfall;
    if (walletPart > 0 || shortfall === 0) {
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: -walletPart,
        userId: user.id,
        referenceId: mainRef,
        description: `Dispute ${dispute.id} wallet clawback ($${(walletPart / 100).toFixed(2)})`,
        createdAt: nowIso,
      });
    } else {
      // Always leave the main marker so duplicate delivery never re-claws.
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: 0,
        userId: user.id,
        referenceId: mainRef,
        description: `Dispute ${dispute.id} clawback recorded (0 from current wallet)`,
        createdAt: nowIso,
      });
    }
    if (shortfall > 0) {
      data.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: 'dispute_clawback',
        amountCents: -shortfall,
        userId: user.id,
        referenceId: `dispute_debt_${dispute.id}`,
        description: `Dispute ${dispute.id} unrecovered clawback debt ($${(shortfall / 100).toFixed(2)})`,
        createdAt: nowIso,
      });
    }
    // Disputed cash left platform Stripe balance once: pool P drops by full disputed amount.
    data.liquidity.treasuryReserveCents = Math.max(0, data.liquidity.treasuryReserveCents - amount);
    data.liquidity.lastUpdatedAt = nowIso;
    syncPoolMirror(data);
  });

  if (origin.purpose === 'single_rip' || origin.purpose === 'free_play_claim') {
    await db
      .prepare('UPDATE stripe_payments SET redeemed = 2 WHERE payment_intent = ?')
      .bind(origin.paymentIntentId)
      .run();
  }
}

async function handleDisputeClosed(db: D1Database, config: AppConfig, disputeId: string) {
  const stripe = requireStripe(config);
  const dispute = await safeRetrieve(() => stripe.disputes.retrieve(disputeId));
  if (!dispute || dispute.status !== 'won') return;

  await mutateStore(db, (data) => {
    const wonRef = `dispute_won_${dispute.id}`;
    if (data.ledger.some((l) => l.referenceId === wonRef)) return;
    const walletEntry = data.ledger.find((l) => l.referenceId === `dispute_${dispute.id}`);
    const debtEntry = data.ledger.find((l) => l.referenceId === `dispute_debt_${dispute.id}`);
    const reserveEntry = data.ledger.find((l) => l.referenceId === `dispute_reserve_${dispute.id}`);
    const poolEntry = data.ledger.find((l) => l.referenceId === `dispute_pool_${dispute.id}`);
    if (!walletEntry && !debtEntry && !reserveEntry && !poolEntry) return;

    const walletRestore = walletEntry ? Math.abs(walletEntry.amountCents) : 0;
    const debtRestore = debtEntry ? Math.abs(debtEntry.amountCents) : 0;
    const reserveRestore = reserveEntry ? Math.abs(reserveEntry.amountCents) : 0;
    const poolRestore = poolEntry ? Math.abs(poolEntry.amountCents) : dispute.amount;

    const user = walletEntry
      ? data.users.find((u) => u.id === walletEntry.userId)
      : data.users.find((u) => u.id === (debtEntry || reserveEntry)?.userId);
    if (!user) return;

    const nowIso = new Date().toISOString();
    user.balanceCents += walletRestore;
    user.clawbackDebtCents = Math.max(0, (user.clawbackDebtCents || 0) - debtRestore);

    if (reserveRestore > 0 && reserveEntry?.storeId) {
      const target = data.stores.find((s) => s.id === reserveEntry.storeId);
      if (target) target.liquidity.treasuryReserveCents += reserveRestore;
    }
    // Disputed funds returned to platform Stripe balance (only what was actually held back).
    data.liquidity.treasuryReserveCents += poolRestore;
    data.liquidity.lastUpdatedAt = nowIso;
    syncPoolMirror(data);

    const disputePiId =
      typeof dispute.payment_intent === 'string'
        ? dispute.payment_intent
        : dispute.payment_intent?.id;
    if (disputePiId) {
      const claimPull = data.pulls.find(
        (p) =>
          p.pullKind === 'free_play' &&
          p.stripePaymentId === disputePiId &&
          p.status === 'revoked'
      );
      if (claimPull) {
        claimPull.status = 'vaulted';
        claimPull.resolvedAt = undefined;
      }
    }

    data.ledger.unshift({
      id: `led_${randomId('')}`,
      storeId: FLAGSHIP_STORE_ID,
      type: 'dispute_reinstatement',
      amountCents: walletRestore + debtRestore + reserveRestore,
      userId: user.id,
      referenceId: wonRef,
      description: `Dispute ${dispute.id} won; funds and wallet reinstated`,
      createdAt: nowIso,
    });
  });
}

async function handleTransferReversalOrUpdate(
  db: D1Database,
  config: AppConfig,
  transferId: string
) {
  const stripe = requireStripe(config);
  const transfer = await safeRetrieve(() => stripe.transfers.retrieve(transferId));
  if (!transfer || !transfer.reversed) return;
  const metadata = transfer.metadata || {};
  await handleWithdrawalTransferReversed(db, {
    transferId: transfer.id,
    withdrawalId: metadata.withdrawalId || undefined,
  });
  await handleMerchantPayoutReversed(db, {
    transferId: transfer.id,
    payoutId: metadata.payoutId || undefined,
  });
}

async function handlePayoutFailed(db: D1Database, payout: Stripe.Payout) {
  const metadata = payout.metadata || {};
  if (!metadata.withdrawalId && !metadata.payoutId) return; // Never touch unrelated payouts.
  if (metadata.withdrawalId) {
    await handleWithdrawalTransferReversed(db, {
      transferId: `failed_${payout.id}`,
      withdrawalId: metadata.withdrawalId,
    });
  }
  if (metadata.payoutId) {
    await handleMerchantPayoutReversed(db, {
      transferId: `failed_${payout.id}`,
      payoutId: metadata.payoutId,
    });
  }
}

async function handleAccountUpdated(
  db: D1Database,
  config: AppConfig,
  accountId: string,
  fallback?: { payoutsEnabled?: boolean }
) {
  let payoutsEnabled = Boolean(fallback?.payoutsEnabled);
  try {
    const account = await retrieveV2Account(config, accountId);
    payoutsEnabled = isRecipientTransfersActive(account);
  } catch (err) {
    if (!fallback && isStripeMissingResourceError(err)) return;
    if (!fallback) throw err;
  }

  const ownerId = await mutateStore(db, (data) => {
    const users = data.users.filter((u) => u.stripeConnectAccountId === accountId);
    for (const u of users) u.connectPayoutsEnabled = payoutsEnabled;
    return users[0]?.id || null;
  });

  if (ownerId) {
    // Drain queued merchant surplus payouts once recipient capability becomes active (outside lock).
    try {
      await flushMerchantPayouts(db, config, { ownerId, maxTransfers: 20 });
    } catch (err) {
      console.warn('Deferred merchant payout flush after account update failed:', (err as Error).message);
    }
  }
}

async function handleThinV2Event(c: AppContext, config: AppConfig, rawBody: string, signature: string) {
  let notification;
  try {
    notification = await constructEventNotification(config, rawBody, signature);
  } catch (err) {
    console.warn('Stripe thin webhook signature verification failed', err);
    throw new AppError(400, 'Invalid Stripe webhook signature.', 'INVALID_SIGNATURE');
  }

  const fresh = await markStripeEventProcessed(c.env.DB, notification.id, notification.type);
  if (!fresh) return c.json({ received: true, duplicate: true });

  try {
    const related =
      'related_object' in notification
        ? (notification.related_object as { id?: string } | null | undefined)
        : undefined;
    if (related?.id && notification.type.startsWith('v2.core.account')) {
      await handleAccountUpdated(c.env.DB, config, related.id);
    }
    return c.json({ received: true });
  } catch (err) {
    await c.env.DB.prepare('DELETE FROM stripe_events WHERE event_id = ?').bind(notification.id).run();
    console.error(`Stripe v2 webhook processing failed for ${notification.id}`, err);
    throw new AppError(500, 'Webhook processing failed; retry requested.', 'WEBHOOK_PROCESSING_FAILED');
  }
}

webhookRoutes.post('/api/stripe/webhook', async (c) => {
  const config = c.get('config');
  if (!config.stripeSecretKey || !config.stripeWebhookSecret) {
    throw new AppError(503, 'Stripe webhooks are not configured.', 'STRIPE_NOT_CONFIGURED');
  }
  const signature = c.req.header('Stripe-Signature');
  if (!signature) throw new AppError(400, 'Missing Stripe-Signature header.', 'INVALID_SIGNATURE');

  const rawBody = await c.req.text();
  // Parse strictly for routing between snapshot vs thin verification; never trust unsigned data.
  let peek: { object?: string; type?: string } = {};
  try {
    peek = JSON.parse(rawBody) as { object?: string; type?: string };
  } catch {
    throw new AppError(400, 'Invalid Stripe webhook payload.', 'INVALID_PAYLOAD');
  }

  const looksThin =
    peek.type?.startsWith('v2.') || peek.object === 'v2.core.event_notification';
  if (looksThin) {
    return handleThinV2Event(c, config, rawBody, signature);
  }

  let event: Stripe.Event;
  try {
    event = await constructWebhookEvent(config, rawBody, signature);
  } catch (err) {
    console.warn('Stripe webhook signature verification failed', err);
    throw new AppError(400, 'Invalid Stripe webhook signature.', 'INVALID_SIGNATURE');
  }

  const fresh = await markStripeEventProcessed(c.env.DB, event.id, event.type);
  if (!fresh) {
    return c.json({ received: true, duplicate: true });
  }
  await recordStripeEventType(c.env.DB, event.id, event.type);

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'payment') {
          await handlePaymentCheckout(c.env.DB, config, session.id);
        } else if (session.mode === 'subscription') {
          await handleSubscriptionCheckout(c.env.DB, config, session.id);
        }
        break;
      }
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'payment') await handlePaymentCheckout(c.env.DB, config, session.id);
        else if (session.mode === 'subscription') {
          await handleSubscriptionCheckout(c.env.DB, config, session.id);
        }
        break;
      }
      case 'checkout.session.async_payment_failed':
      case 'checkout.session.expired': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'subscription') {
          const subscriptionId =
            typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
          if (subscriptionId) {
            await mutateStore(c.env.DB, (data) => {
              const pending = data.pendingSubscriptions.find((p) => p.subscriptionId === subscriptionId);
              if (pending) {
                pending.status = event.type === 'checkout.session.expired' ? 'expired' : 'async_payment_failed';
                pending.updatedAt = new Date().toISOString();
              }
            });
          }
        }
        break;
      }
      case 'invoice.paid': {
        await handleInvoicePaid(c.env.DB, config, (event.data.object as Stripe.Invoice).id);
        break;
      }
      case 'invoice.payment_failed': {
        await handleInvoicePaymentFailed(c.env.DB, config, (event.data.object as Stripe.Invoice).id);
        break;
      }
      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        await handleSubscriptionLifecycle(
          c.env.DB,
          config,
          (event.data.object as Stripe.Subscription).id,
          false
        );
        break;
      }
      case 'customer.subscription.deleted': {
        const subSnapshot = event.data.object as Stripe.Subscription;
        await handleSubscriptionLifecycle(c.env.DB, config, subSnapshot.id, true, subSnapshot);
        break;
      }
      case 'account.updated': {
        const account = event.data.object as Stripe.Account;
        await handleAccountUpdated(c.env.DB, config, account.id, {
          payoutsEnabled: Boolean(account.payouts_enabled && account.charges_enabled),
        });
        break;
      }
      case 'charge.refunded': {
        await handleChargeRefunded(c.env.DB, config, (event.data.object as Stripe.Charge).id);
        break;
      }
      case 'charge.dispute.created': {
        await handleDisputeCreated(c.env.DB, config, (event.data.object as Stripe.Dispute).id);
        break;
      }
      case 'charge.dispute.closed': {
        await handleDisputeClosed(c.env.DB, config, (event.data.object as Stripe.Dispute).id);
        break;
      }
      case 'transfer.reversed': {
        await handleTransferReversalOrUpdate(
          c.env.DB,
          config,
          (event.data.object as Stripe.Transfer).id
        );
        break;
      }
      case 'transfer.updated': {
        const transfer = event.data.object as Stripe.Transfer;
        if (transfer.reversed) await handleTransferReversalOrUpdate(c.env.DB, config, transfer.id);
        break;
      }
      case 'payout.failed': {
        await handlePayoutFailed(c.env.DB, event.data.object as Stripe.Payout);
        break;
      }
      case 'radar.early_fraud_warning.created': {
        const efw = event.data.object as Stripe.Radar.EarlyFraudWarning;
        console.warn('Stripe Radar early fraud warning', {
          id: efw.id,
          charge: efw.charge,
          actionable: efw.actionable,
        });
        break;
      }
      default:
        break;
    }
    return c.json({ received: true });
  } catch (err) {
    // Remove dedupe marker so Stripe retries; handlers are idempotent via ledger/status CAS.
    await c.env.DB.prepare('DELETE FROM stripe_events WHERE event_id = ?').bind(event.id).run();
    console.error(`Stripe webhook processing failed for ${event.id}`, err);
    throw new AppError(500, 'Webhook processing failed; retry requested.', 'WEBHOOK_PROCESSING_FAILED');
  }
});
