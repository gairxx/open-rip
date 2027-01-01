import { randomId } from './auth.ts';
import { FLAGSHIP_STORE_ID } from './db.ts';
import { queueMerchantSurplusPayouts } from './payouts.ts';
import { SAAS_PLANS } from './plans.ts';
import { AppError } from './security.ts';
import type { PullRecord, StoreData, User } from './types.ts';
import { touchMonthlyMetric, touchPlatformMonthlyMetric } from './routes/helpers.ts';

export const FREE_PLAY_CLAIM_FEE_PCT = 0.25;

export function freePlayClaimPrice(pull: PullRecord): number {
  const marketCents = pull.card.marketPriceCents;
  const raw = pull.claimPriceCents ?? Math.round(marketCents * (1 + FREE_PLAY_CLAIM_FEE_PCT));
  return Math.max(0, Math.round(raw));
}

export function freePlayClaimFeeCents(pull: Pick<PullRecord, 'card' | 'claimPriceCents'>): number {
  const market = pull.card.marketPriceCents;
  const total = pull.claimPriceCents ?? Math.round(market * (1 + FREE_PLAY_CLAIM_FEE_PCT));
  return Math.max(0, Math.round(total) - market);
}

export function isUnclaimedFreePlayPull(pull: PullRecord): boolean {
  return pull.pullKind === 'free_play' && pull.status === 'unclaimed';
}

export function freePlayStoreReserveShareCents(planTier: keyof typeof SAAS_PLANS | string, claimCents: number): number {
  const plan = SAAS_PLANS[planTier as keyof typeof SAAS_PLANS] || SAAS_PLANS.starter;
  const platformFeeCents = Math.round(claimCents * (plan.platformFeePct / 100));
  const merchantNetCents = Math.max(0, claimCents - platformFeeCents);
  return plan.id === 'free' ? Math.max(0, claimCents - merchantNetCents) : merchantNetCents;
}

/**
 * Atomically claims an unclaimed Free Play pull into the user's vault.
 * Must be called inside mutateStore (caller checks pull.status === 'unclaimed').
 *
 * Money movement mirrors paid pack rips exactly so pool P and store reserves stay solvent:
 * - wallet: user wallet liability drops by claimCents; non-flagship store reserve share is earmarked
 *   from pool P (flagship platform margin rises by the unearmarked share); P cash is unchanged.
 * - stripe: real platform Stripe cash arrives -> pool P (treasuryReserveCents) rises by claimCents,
 *   plus store reserve share on non-flagship stores.
 * - The claimed card adds card.marketPriceCents (= claimCents) to unredeemed vault liability and
 *   claimCents to revenue, so net solvency surplus impact of the claim is zero.
 */
export function applyFreePlayClaimToStore(
  store: StoreData,
  pull: PullRecord,
  method: 'wallet' | 'stripe',
  stripePaymentIntentId?: string
): { pull: PullRecord; user: User } {
  const user = store.users.find((u) => u.id === pull.userId);
  if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
  const ripStore = store.stores.find((s) => s.id === pull.storeId);
  if (!ripStore) throw new AppError(404, 'Storefront not found.', 'STORE_UNAVAILABLE');
  if (!isUnclaimedFreePlayPull(pull)) {
    throw new AppError(409, 'This Free Play pull has already been claimed or resolved.', 'CLAIM_NOT_AVAILABLE');
  }

  const claimCents = freePlayClaimPrice(pull);
  if (claimCents <= 0) {
    throw new AppError(400, 'Invalid claim price for this card.', 'INVALID_CLAIM_AMOUNT');
  }

  const plan = SAAS_PLANS[ripStore.planTier] || SAAS_PLANS.starter;
  const isFlagship = ripStore.id === FLAGSHIP_STORE_ID;
  const platformFeeCents = Math.round(claimCents * (plan.platformFeePct / 100));
  const merchantNetCents = Math.max(0, claimCents - platformFeeCents);
  const storeReserveShareCents = freePlayStoreReserveShareCents(ripStore.planTier, claimCents);
  const nowIso = new Date().toISOString();

  if (method === 'wallet') {
    if ((user.clawbackDebtCents || 0) > 0) {
      throw new AppError(
        409,
        'Settle outstanding refund/dispute balance before claiming cards.',
        'CLAWBACK_DEBT'
      );
    }
    if (user.balanceCents < claimCents) {
      throw new AppError(
        402,
        `Insufficient wallet balance. You need $${(claimCents / 100).toFixed(2)} to claim ${pull.card.name}. Top up or pay with Stripe.`,
        'INSUFFICIENT_BALANCE'
      );
    }
    user.balanceCents -= claimCents;
    if (!isFlagship) {
      ripStore.liquidity.treasuryReserveCents += storeReserveShareCents;
    }
  } else {
    if (!stripePaymentIntentId) throw new Error('STRIPE_PAYMENT_INTENT_REQUIRED');
    store.liquidity.treasuryReserveCents += claimCents;
    if (!isFlagship) {
      ripStore.liquidity.treasuryReserveCents += storeReserveShareCents;
    }
    pull.stripePaymentId = stripePaymentIntentId;
  }

  pull.status = 'vaulted';
  pull.claimedAt = nowIso;
  pull.paymentSource = method;

  ripStore.liquidity.totalRevenueCents += claimCents;
  ripStore.liquidity.lastUpdatedAt = nowIso;
  ripStore.updatedAt = nowIso;

  if (isFlagship) {
    ripStore.liquidity.treasuryReserveCents = store.liquidity.treasuryReserveCents;
    store.liquidity.totalRevenueCents += claimCents;
    store.liquidity.lastUpdatedAt = nowIso;
    const platformMonth = touchPlatformMonthlyMetric(store);
    platformMonth.grossSalesCents += claimCents;
    platformMonth.netProfitCents =
      platformMonth.grossSalesCents - platformMonth.buybackAndFulfillmentCents;
  }

  const storeMonth = touchMonthlyMetric(ripStore);
  storeMonth.grossSalesCents += claimCents;
  storeMonth.netProfitCents = storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;

  if (plan.id === 'free') {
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
        description: `Free-tier creator commission (10%) on Free Play claim of ${pull.card.name} · pull ${pull.id}`,
        createdAt: nowIso,
      });
    }
  }

  store.ledger.unshift({
    id: `led_${randomId('')}`,
    storeId: ripStore.id,
    type: 'free_play_claim',
    amountCents: plan.id === 'free' ? claimCents : merchantNetCents,
    userId: user.id,
    referenceId:
      method === 'stripe' && stripePaymentIntentId
        ? `claim_${stripePaymentIntentId}`
        : `claim_wallet_${pull.id}`,
    description: `Free Play vault claim: ${pull.card.name} at locked market value ($${(claimCents / 100).toFixed(2)}) via ${method === 'wallet' ? 'wallet balance' : 'Stripe Checkout'} · ${ripStore.name}`,
    createdAt: nowIso,
  });

  queueMerchantSurplusPayouts(store, ripStore.id);
  return { pull, user };
}

/**
 * Reverses vault liability for an unshipped Free Play claim when its Stripe payment is refunded or disputed.
 * Already-shipped orders stay as-is (physical fulfillment cost/dispute is absorbed from reserves).
 */
export function revokeUnshippedClaimPull(
  store: StoreData,
  paymentIntentId: string,
  nowIso: string
): PullRecord | undefined {
  const pull = store.pulls.find(
    (p) => p.pullKind === 'free_play' && p.stripePaymentId === paymentIntentId
  );
  if (!pull) return undefined;
  if (pull.status === 'vaulted' || pull.status === 'pulled') {
    pull.status = 'revoked';
    pull.resolvedAt = nowIso;
  }
  return pull;
}
