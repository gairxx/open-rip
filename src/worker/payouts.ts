import { randomId } from './auth.ts';
import {
  computePlatformSolvencyMetrics,
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeUserForClient,
} from './db.ts';
import type { AppConfig } from './env.ts';
import { AppError } from './security.ts';
import {
  classifyTransferError,
  createRecipientTransfer,
  isRecipientTransfersActive,
  isStripeMissingResourceError,
  retrieveV2Account,
} from './stripe.ts';
import type { LedgerEntry, MerchantPayout, StoreData, User, WithdrawalRequest } from './types.ts';

export const MIN_MERCHANT_PAYOUT_CENTS = 100; // $1.00 minimum surplus transfer chunk
export const MIN_WITHDRAWAL_CENTS = 500;
export const MAX_WITHDRAWAL_CENTS = 1_000_000;

function isDevPreviewStripe(config: AppConfig): boolean {
  return config.devMode && !config.stripeSecretKey;
}

function syncFlagshipReserveMirror(data: StoreData) {
  const flagship = data.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
  if (flagship) flagship.liquidity.treasuryReserveCents = data.liquidity.treasuryReserveCents;
}

function addLedger(
  data: StoreData,
  entry: {
    type: LedgerEntry['type'];
    amountCents: number;
    userId?: string;
    storeId?: string;
    referenceId: string;
    description: string;
  }
) {
  data.ledger.unshift({
    id: `led_${randomId('')}`,
    type: entry.type,
    amountCents: entry.amountCents,
    ...(entry.userId ? { userId: entry.userId } : {}),
    ...(entry.storeId ? { storeId: entry.storeId } : {}),
    referenceId: entry.referenceId,
    description: entry.description,
    createdAt: new Date().toISOString(),
  });
}

/**
 * Pure in-transaction helper: queues durable `'pending'` merchant surplus payouts for any
 * amount above reserved buyback/fulfillment liabilities and safety buffer. Never drops
 * unpaid merchant proceeds — rows stay in `'pending'` until paid via Stripe transfer.
 */
export function queueMerchantSurplusPayouts(data: StoreData, storeId: string): MerchantPayout[] {
  const ripStore = data.stores.find((s) => s.id === storeId);
  if (!ripStore || ripStore.planTier === 'free') return [];
  const solvency = computeStoreSolvencyMetrics(data, storeId);
  const queued = data.merchantPayouts
    .filter((p) => p.storeId === storeId && (p.status === 'pending' || p.status === 'processing'))
    .reduce((sum, p) => sum + p.amountCents, 0);
  const unqueuedSurplus = Math.max(0, solvency.merchantPayoutCapacityCents - queued);
  const chunk = Math.floor(unqueuedSurplus);
  if (chunk < MIN_MERCHANT_PAYOUT_CENTS) return [];

  const nowIso = new Date().toISOString();
  const payout: MerchantPayout = {
    id: `mp_${randomId('')}`,
    storeId,
    ownerId: ripStore.ownerId,
    amountCents: chunk,
    status: 'pending',
    stripeTransferId: '',
    idempotencyKey: '',
    referenceId: '',
    failureReason: '',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  payout.idempotencyKey = `mpayout_${payout.id}`;
  data.merchantPayouts.unshift(payout);
  return [payout];
}

export function pendingMerchantPayoutsCents(data: StoreData, storeId: string): number {
  return data.merchantPayouts
    .filter((p) => p.storeId === storeId && (p.status === 'pending' || p.status === 'processing'))
    .reduce((sum, p) => sum + p.amountCents, 0);
}

/**
 * Drains queued merchant payouts to store owners' Connect recipient balances using
 * Separate Charges & Transfers. All Stripe network calls happen OUTSIDE mutateStore locks.
 */
export async function flushMerchantPayouts(
  db: D1Database,
  config: AppConfig,
  options: { storeIds?: string[]; ownerId?: string; maxTransfers?: number } = {}
): Promise<{ attempted: number; completed: number; pending: number }> {
  if (isDevPreviewStripe(config)) {
    // Simulate instant Connect recipient transfers in local no-key preview mode using the
    // exact same claim -> transfer -> CAS pipeline, without moving real money.
  } else if (!config.stripeSecretKey) {
    return { attempted: 0, completed: 0, pending: 0 };
  }

  const snapshot = await readStore(db, (data) => {
    const candidateStoreIds = new Set(
      data.merchantPayouts
        .filter(
          (p) =>
            p.status === 'pending' &&
            (!options.storeIds || options.storeIds.includes(p.storeId)) &&
            (!options.ownerId || p.ownerId === options.ownerId)
        )
        .map((p) => p.storeId)
    );
    return Array.from(candidateStoreIds).map((storeId) => {
      const s = data.stores.find((st) => st.id === storeId);
      const owner = s ? data.users.find((u) => u.id === s.ownerId) : undefined;
      return { storeId, ownerId: s?.ownerId || '', connectAccountId: owner?.stripeConnectAccountId || '' };
    });
  });

  let attempted = 0;
  let completed = 0;

  const maxTransfers = options.maxTransfers ?? 20;
  const devMode = isDevPreviewStripe(config);

  for (const target of snapshot) {
    if (completed >= maxTransfers) break;
    let payoutsEnabled = false;
    let connectAccountId = target.connectAccountId;

    if (devMode) {
      payoutsEnabled = true;
    } else {
      if (!connectAccountId) continue;
      try {
        const account = await retrieveV2Account(config, connectAccountId);
        payoutsEnabled = isRecipientTransfersActive(account);
        if (account.id !== connectAccountId) connectAccountId = account.id;
        await mutateStore(db, (data) => {
          const owner = data.users.find((u) => u.id === target.ownerId);
          if (owner) {
            owner.stripeConnectAccountId = connectAccountId;
            owner.connectPayoutsEnabled = payoutsEnabled;
          }
        });
      } catch (err) {
        if (isStripeMissingResourceError(err)) {
          // Stale account reference; require re-onboarding via ensureRecipientAccount.
          await mutateStore(db, (data) => {
            const owner = data.users.find((u) => u.id === target.ownerId);
            if (owner) owner.connectPayoutsEnabled = false;
          });
          continue;
        }
        continue;
      }
    }

    if (!payoutsEnabled) continue;

    // Claim FIFO pending payouts into 'processing' bounded by fresh merchant payout capacity.
    const claimed = await mutateStore(db, (data) => {
      const solvency = computeStoreSolvencyMetrics(data, target.storeId);
      let availableToProcess = solvency.merchantPayoutCapacityCents;
      const processingIds = new Set<string>();
      // Account for payouts already in flight (processing) so total in-flight <= capacity.
      const alreadyProcessing = data.merchantPayouts
        .filter((p) => p.storeId === target.storeId && p.status === 'processing')
        .reduce((sum, p) => sum + p.amountCents, 0);
      availableToProcess = Math.max(0, availableToProcess - alreadyProcessing);

      const pendingRows = data.merchantPayouts
        .filter((p) => p.storeId === target.storeId && p.status === 'pending')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

      let claimedTotal = 0;
      const out: MerchantPayout[] = [];
      for (const p of pendingRows) {
        if (claimedTotal >= maxTransfers) break;
        if (p.amountCents > availableToProcess) continue;
        p.status = 'processing';
        p.updatedAt = new Date().toISOString();
        availableToProcess -= p.amountCents;
        processingIds.add(p.id);
        claimedTotal += 1;
        out.push({ ...p });
      }
      return out;
    });

    for (const payout of claimed) {
      attempted += 1;
      let transferId = '';
      if (devMode) {
        transferId = `tr_dev_${randomId('')}`;
      } else {
        try {
          transferId = await createRecipientTransfer({
            config,
            destinationAccountId: connectAccountId,
            amountCents: payout.amountCents,
            description: `GrailRip merchant net proceeds (${payout.storeId})`,
            metadata: {
              kind: 'merchant_payout',
              payoutId: payout.id,
              storeId: payout.storeId,
              ownerId: payout.ownerId,
            },
            idempotencyKey: payout.idempotencyKey,
          });
        } catch (err) {
          const cls = classifyTransferError(err);
          const reason = (err as Error)?.message || 'Stripe transfer error';
          await mutateStore(db, (data) => {
            const row = data.merchantPayouts.find((p) => p.id === payout.id);
            if (!row || row.status !== 'processing') return;
            row.status = 'pending';
            row.updatedAt = new Date().toISOString();
            if (cls === 'capability_pending') {
              row.failureReason = 'Stripe recipient transfer capability is not yet active.';
              const owner = data.users.find((u) => u.id === row.ownerId);
              if (owner) owner.connectPayoutsEnabled = false;
            } else if (cls === 'permanent_failure') {
              // Confirmed 4xx rejection: Stripe did not move funds. Keep liability queued and
              // rotate the key so the next attempt does not replay a cached 4xx response.
              row.failureReason = reason.slice(0, 240);
              row.idempotencyKey = `mpayout_${row.id}_${randomId('')}`;
            } else {
              // Ambiguous (timeout/5xx/network): retry with the EXACT SAME idempotency key & params.
              row.failureReason = 'Payout confirmation pending retry.';
            }
          });
          continue;
        }
      }

      const done = await mutateStore(db, (data) => {
        const row = data.merchantPayouts.find((p) => p.id === payout.id);
        if (!row) return false;
        if (row.status === 'completed' && row.stripeTransferId === transferId) return true;
        if (row.status !== 'processing') return false;
        const nowIso = new Date().toISOString();
        row.status = 'completed';
        row.stripeTransferId = transferId;
        row.failureReason = '';
        row.updatedAt = nowIso;

        const ripStore = data.stores.find((s) => s.id === row.storeId);
        if (ripStore) {
          ripStore.liquidity.treasuryReserveCents = Math.max(
            0,
            ripStore.liquidity.treasuryReserveCents - row.amountCents
          );
          ripStore.liquidity.totalPayoutsCents += row.amountCents;
          ripStore.liquidity.lastUpdatedAt = nowIso;
          ripStore.updatedAt = nowIso;
        }
        // Real Stripe cash left the platform's balance -> decrement platform pool & mirror.
        data.liquidity.treasuryReserveCents = Math.max(
          0,
          data.liquidity.treasuryReserveCents - row.amountCents
        );
        data.liquidity.lastUpdatedAt = nowIso;
        syncFlagshipReserveMirror(data);

        addLedger(data, {
          type: 'merchant_payout',
          amountCents: -row.amountCents,
          storeId: row.storeId,
          userId: row.ownerId,
          referenceId: row.id,
          description: `Merchant surplus payout to Connect (${transferId})`,
        });
        return true;
      });
      if (done) completed += 1;
    }
  }

  const stillPending = await readStore(
    db,
    (data) =>
      data.merchantPayouts.filter(
        (p) =>
          (p.status === 'pending' || p.status === 'processing') &&
          (!options.storeIds || options.storeIds.includes(p.storeId)) &&
          (!options.ownerId || p.ownerId === options.ownerId)
      ).length
  );
  return { attempted, completed, pending: stillPending };
}

/** Handles `transfer.reversed` / `transfer.updated` for completed merchant payouts. Idempotent. */
export async function handleMerchantPayoutReversed(
  db: D1Database,
  params: { transferId: string; payoutId?: string }
) {
  return mutateStore(db, (data) => {
    const reversalRef = `transfer_reversal_${params.transferId}`;
    if (data.ledger.some((l) => l.referenceId === reversalRef)) return { handled: false, duplicate: true };
    const row = params.payoutId
      ? data.merchantPayouts.find((p) => p.id === params.payoutId)
      : data.merchantPayouts.find((p) => p.stripeTransferId === params.transferId);
    if (!row) return { handled: false };
    if (row.status !== 'completed') {
      addLedger(data, {
        type: 'payment_reversal',
        amountCents: 0,
        storeId: row.storeId,
        userId: row.ownerId,
        referenceId: reversalRef,
        description: `Transfer reversal noted for merchant payout ${row.id} (status ${row.status})`,
      });
      return { handled: false };
    }

    const nowIso = new Date().toISOString();
    row.status = 'pending';
    row.stripeTransferId = '';
    row.idempotencyKey = `mpayout_${row.id}_${randomId('')}`;
    row.failureReason = 'Stripe transfer was reversed; merchant payout re-queued.';
    row.updatedAt = nowIso;

    const ripStore = data.stores.find((s) => s.id === row.storeId);
    if (ripStore) {
      ripStore.liquidity.treasuryReserveCents += row.amountCents;
      ripStore.liquidity.totalPayoutsCents = Math.max(
        0,
        ripStore.liquidity.totalPayoutsCents - row.amountCents
      );
      ripStore.liquidity.lastUpdatedAt = nowIso;
    }
    data.liquidity.treasuryReserveCents += row.amountCents;
    data.liquidity.lastUpdatedAt = nowIso;
    syncFlagshipReserveMirror(data);

    addLedger(data, {
      type: 'payment_reversal',
      amountCents: row.amountCents,
      storeId: row.storeId,
      userId: row.ownerId,
      referenceId: reversalRef,
      description: `Reversed Stripe merchant payout ${params.transferId} restored to reserve and re-queued`,
    });
    return { handled: true };
  });
}

export function isWalletWithdrawalCapable(user: User): boolean {
  return Boolean(user.stripeConnectAccountId && user.connectPayoutsEnabled);
}

/**
 * Debit-first, idempotent wallet withdrawal paid by a Connect recipient transfer.
 * 1. Pre-checks KYC, clawback debt, balance, fresh recipient capability, and platform solvency.
 * 2. Atomically debits wallet + inserts 'processing' row + ledger inside one mutateStore lock.
 * 3. Calls stripe.transfers.create OUTSIDE lock with stable idempotency key `transfer_${id}`.
 * 4. CAS 'processing' -> 'completed' (decrements platform pool) OR CAS 'processing' -> 'failed'
 *    with exactly-once wallet refund on definitive 4xx. Ambiguous timeouts stay 'processing'.
 */
export async function executeWalletWithdrawal(
  db: D1Database,
  config: AppConfig,
  params: { userId: string; amountCents: number; destinationLabel?: string }
): Promise<{ withdrawal: WithdrawalRequest; user: ReturnType<typeof sanitizeUserForClient>; pending?: boolean }> {
  const { userId, amountCents } = params;
  const destinationLabel = params.destinationLabel || 'Connected Bank / Debit via Stripe';
  if (amountCents < MIN_WITHDRAWAL_CENTS || amountCents > MAX_WITHDRAWAL_CENTS) {
    throw new AppError(400, 'Withdrawals must be between $5.00 and $10,000.00.', 'INVALID_AMOUNT');
  }

  const devPreview = isDevPreviewStripe(config);
  const precheck = await readStore(db, (data) => {
    const user = data.users.find((u) => u.id === userId);
    if (!user) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    return { user, platform: computePlatformSolvencyMetrics(data) };
  });

  const { user } = precheck;
  if (user.kycStatus !== 'verified') {
    throw new AppError(403, 'Account verification (KYC) is required before withdrawing funds.', 'KYC_REQUIRED');
  }
  if ((user.clawbackDebtCents || 0) > 0) {
    throw new AppError(409, 'Settle outstanding refund/dispute balance before withdrawing.', 'CLAWBACK_DEBT');
  }
  if (user.balanceCents < amountCents) {
    throw new AppError(400, 'Requested withdrawal exceeds available wallet balance.', 'INSUFFICIENT_BALANCE');
  }
  if (precheck.platform.maxAffordableCardCents < amountCents) {
    throw new AppError(409, 'Platform treasury liquidity is temporarily insufficient.', 'INSUFFICIENT_TREASURY');
  }

  let connectAccountId = user.stripeConnectAccountId || '';
  if (!devPreview) {
    if (!config.stripeSecretKey) {
      throw new AppError(503, 'Stripe payouts are not configured.', 'STRIPE_NOT_CONFIGURED');
    }
    if (!connectAccountId) {
      throw new AppError(
        402,
        'Connect your Stripe recipient account before withdrawing funds.',
        'CONNECT_ONBOARDING_REQUIRED'
      );
    }
    let active = false;
    try {
      const account = await retrieveV2Account(config, connectAccountId);
      active = isRecipientTransfersActive(account);
      if (account.id !== connectAccountId) connectAccountId = account.id;
      await mutateStore(db, (data) => {
        const u = data.users.find((x) => x.id === userId);
        if (u) {
          u.stripeConnectAccountId = connectAccountId;
          u.connectPayoutsEnabled = active;
        }
      });
    } catch (err) {
      if (isStripeMissingResourceError(err)) {
        throw new AppError(
          402,
          'Connect your Stripe recipient account before withdrawing funds.',
          'CONNECT_ONBOARDING_REQUIRED'
        );
      }
      throw new AppError(503, 'Unable to verify Stripe payout capability right now. Try again shortly.', 'CONNECT_STATUS_UNAVAILABLE');
    }
    if (!active) {
      throw new AppError(
        402,
        'Complete Stripe Connect onboarding and wait for transfer capability activation before withdrawing.',
        'CONNECT_ONBOARDING_REQUIRED'
      );
    }
  }

  const withdrawalId = `wd_${randomId('')}`;
  // Single atomic debit BEFORE any Stripe call.
  const debitResult = await mutateStore(db, (data) => {
    const u = data.users.find((x) => x.id === userId);
    if (!u) throw new AppError(404, 'Account not found.', 'USER_NOT_FOUND');
    if (u.kycStatus !== 'verified') {
      throw new AppError(403, 'Account verification (KYC) is required before withdrawing funds.', 'KYC_REQUIRED');
    }
    if ((u.clawbackDebtCents || 0) > 0) {
      throw new AppError(409, 'Settle outstanding refund/dispute balance before withdrawing.', 'CLAWBACK_DEBT');
    }
    if (u.balanceCents < amountCents) {
      throw new AppError(400, 'Requested withdrawal exceeds available wallet balance.', 'INSUFFICIENT_BALANCE');
    }
    if (computePlatformSolvencyMetrics(data).maxAffordableCardCents < amountCents) {
      throw new AppError(409, 'Platform treasury liquidity is temporarily insufficient.', 'INSUFFICIENT_TREASURY');
    }

    const nowIso = new Date().toISOString();
    u.balanceCents -= amountCents;
    // Platform reserve stays unchanged until the Stripe transfer succeeds.
    const withdrawal: WithdrawalRequest = {
      id: withdrawalId,
      userId: u.id,
      userEmail: u.email,
      amountCents,
      destinationLabel,
      stripeTransferId: '',
      status: 'processing',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    data.withdrawals.unshift(withdrawal);
    addLedger(data, {
      type: 'withdrawal_payout',
      amountCents: -amountCents,
      userId: u.id,
      referenceId: withdrawal.id,
      description: `Stripe payout initiated ($${(amountCents / 100).toFixed(2)}) to ${destinationLabel}`,
    });
    return { withdrawal, user: sanitizeUserForClient(u) };
  });

  const finishSuccess = async (transferId: string) =>
    mutateStore(db, (data) => {
      const w = data.withdrawals.find((x) => x.id === withdrawalId);
      if (!w) return debitResult.withdrawal;
      if (w.status === 'completed') return w;
      if (w.status !== 'processing') return w;
      const nowIso = new Date().toISOString();
      w.status = 'completed';
      w.stripeTransferId = transferId;
      w.failureReason = undefined;
      w.updatedAt = nowIso;
      data.liquidity.treasuryReserveCents = Math.max(
        0,
        data.liquidity.treasuryReserveCents - w.amountCents
      );
      data.liquidity.lastUpdatedAt = nowIso;
      syncFlagshipReserveMirror(data);
      const u = data.users.find((x) => x.id === userId);
      if (u) debitResult.user = sanitizeUserForClient(u);
      return w;
    });

  if (devPreview) {
    const w = await finishSuccess(`tr_dev_${randomId('')}`);
    const freshUser = await readStore(db, (data) => data.users.find((u) => u.id === userId)!);
    return { withdrawal: w, user: sanitizeUserForClient(freshUser) };
  }

  try {
    const transferId = await createRecipientTransfer({
      config,
      destinationAccountId: connectAccountId,
      amountCents,
      description: 'GrailRip wallet withdrawal',
      metadata: { kind: 'wallet_withdrawal', withdrawalId, userId },
      idempotencyKey: `transfer_${withdrawalId}`,
    });
    const w = await finishSuccess(transferId);
    const freshUser = await readStore(db, (data) => data.users.find((u) => u.id === userId)!);
    return { withdrawal: w, user: sanitizeUserForClient(freshUser) };
  } catch (err) {
    const cls = classifyTransferError(err);
    if (cls === 'permanent_failure' || cls === 'capability_pending') {
      const reason = (err as Error)?.message || 'Stripe transfer rejected';
      const updated = await mutateStore(db, (data) => {
        const w = data.withdrawals.find((x) => x.id === withdrawalId);
        const u = data.users.find((x) => x.id === userId);
        if (!w || !u || w.status !== 'processing') return null;
        const nowIso = new Date().toISOString();
        w.status = 'failed';
        w.failureReason = reason.slice(0, 240);
        w.updatedAt = nowIso;
        u.balanceCents += w.amountCents; // Exactly-once wallet refund; reserve untouched.
        addLedger(data, {
          type: 'withdrawal_refund',
          amountCents: w.amountCents,
          userId: u.id,
          referenceId: `wd_refund_${w.id}`,
          description: `Withdrawal failed and refunded to wallet: ${w.failureReason}`,
        });
        return { withdrawal: { ...w }, user: sanitizeUserForClient(u) };
      });
      if (updated) return updated;
      const current = await readStore(db, (data) => ({
        withdrawal: data.withdrawals.find((x) => x.id === withdrawalId)!,
        user: sanitizeUserForClient(data.users.find((x) => x.id === userId)!),
      }));
      return current;
    }
    // Ambiguous timeout / 5xx: leave 'processing' for webhook / reconciliation; wallet remains debited once.
    return { ...debitResult, pending: true };
  }
}

/** Reconciles a Stripe transfer reversal for a wallet withdrawal. Exactly-once wallet refund. */
export async function handleWithdrawalTransferReversed(
  db: D1Database,
  params: { transferId: string; withdrawalId?: string }
) {
  return mutateStore(db, (data) => {
    const w = params.withdrawalId
      ? data.withdrawals.find((x) => x.id === params.withdrawalId)
      : data.withdrawals.find((x) => x.stripeTransferId === params.transferId);
    if (!w) return { handled: false };
    const refId = `transfer_reversal_${params.transferId}`;
    if (data.ledger.some((l) => l.referenceId === refId)) return { handled: false, duplicate: true };

    const wasCompleted = w.status === 'completed';
    if (w.status === 'failed') return { handled: false };
    const nowIso = new Date().toISOString();
    w.status = 'failed';
    w.failureReason = 'Stripe transfer was reversed.';
    if (!w.stripeTransferId) w.stripeTransferId = params.transferId;
    w.updatedAt = nowIso;

    const u = data.users.find((x) => x.id === w.userId);
    if (u) {
      u.balanceCents += w.amountCents;
    }
    if (wasCompleted) {
      data.liquidity.treasuryReserveCents += w.amountCents;
      data.liquidity.lastUpdatedAt = nowIso;
      syncFlagshipReserveMirror(data);
    }
    addLedger(data, {
      type: 'withdrawal_refund',
      amountCents: w.amountCents,
      userId: w.userId,
      referenceId: refId,
      description: `Withdrawal transfer ${params.transferId} reversed; wallet refunded`,
    });
    return { handled: true };
  });
}
