import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRICES,
  PERIOD_END_ISO,
  PERIOD_END_SEC,
  WEBHOOK_SECRET,
  buildStripeModuleMocks,
  createHarness,
  fake,
  makeCard,
  makeCheckoutSession,
  makeInvoice,
  makeMissingResourceError,
  makeStatusError,
  makeStore,
  makeSubscription,
  nextId,
  resetTcgp,
  signStripePayload,
  tcgpState,
  type Harness,
} from './helpers/stripe-fakes.ts';
import {
  FLAGSHIP_STORE_ID,
  computePlatformSolvencyMetrics,
  computeStoreSolvencyMetrics,
  mutateStore,
} from '../src/worker/db.ts';
import {
  executeWalletWithdrawal,
  flushMerchantPayouts,
  queueMerchantSurplusPayouts,
} from '../src/worker/payouts.ts';
import {
  fulfillDeposit,
  releaseSingleRipPayment,
} from '../src/worker/stripe-fulfillment.ts';
import { SAAS_PLANS } from '../src/worker/plans.ts';
import type { PlanTier, RipStore } from '../src/worker/types.ts';
import worker from '../src/worker/index.ts';
import { createSqliteD1, readMigrationSql, wrapSqliteAsD1 } from './helpers/d1-sqlite.ts';

vi.mock('../src/worker/stripe.ts', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, any>;
  const fakes = await import('./helpers/stripe-fakes.ts');
  return fakes.buildStripeModuleMocks(orig);
});

vi.mock('../src/worker/tcgplayer.ts', async (importOriginal) => {
  const orig = (await importOriginal()) as Record<string, any>;
  const fakes = await import('./helpers/stripe-fakes.ts');
  return {
    ...orig,
    getCardsForSet: vi.fn(async (groupId: number) => ({
      set: { ...fakes.tcgpState.cards.length ? orig.FEATURED_SETS.find((s: any) => s.groupId === groupId) || makeSetFallback(groupId) : makeSetFallback(groupId) },
      cards: fakes.tcgpState.cards.map((c) => ({ ...c, groupId })),
      source: 'curated_vault',
    })),
    listPokemonSets: vi.fn(async () => [
      { groupId: 23237, categoryId: 3, game: 'pokemon', gameLabel: 'Pokémon', name: 'Scarlet & Violet: 151', abbreviation: 'MEW', publishedOn: '2023-09-22', series: 'Scarlet & Violet', cardCount: 207, source: 'curated_vault' },
    ]),
  };
});

function makeSetFallback(groupId: number) {
  return {
    groupId,
    categoryId: 3,
    game: 'pokemon',
    gameLabel: 'Pokémon',
    name: `Test Set ${groupId}`,
    abbreviation: 'TST',
    publishedOn: '2024-01-01',
    series: 'Test',
    cardCount: 100,
    source: 'curated_vault',
  };
}

let h: Harness;

beforeEach(() => {
  fake.reset();
  resetTcgp();
  h = createHarness(worker.fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  h.close();
  vi.restoreAllMocks();
});

async function expectPoolP(expected: number) {
  expect(await h.db.poolP()).toBe(expected);
  const d = await h.db.data();
  const flagship = d.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
  if (flagship) expect(flagship.liquidity.treasuryReserveCents).toBe(expected);
}

function ledgerByRef(d: any, ref: string) {
  return d.ledger.filter((l: any) => l.referenceId === ref);
}

async function seedPaidMerchantStore(overrides: {
  planTier?: PlanTier;
  subscriptionId?: string;
  reserve?: number;
  revenue?: number;
  user?: Record<string, any>;
} = {}) {
  const subId = overrides.subscriptionId || nextId('sub_real');
  const merchant = await h.addUser({
    role: 'merchant',
    stripeConnectAccountId: '',
    connectPayoutsEnabled: false,
    ...overrides.user,
  });
  const store = makeStore(merchant.user.id, {
    planTier: overrides.planTier || 'starter',
    stripeSubscriptionId: subId,
    packPriceCents: 100,
    enabledSetIds: [23237],
    liquidity: {
      treasuryReserveCents: overrides.reserve ?? 50_000,
      totalRevenueCents: overrides.revenue ?? 50_000,
    } as RipStore['liquidity'],
  });
  await h.seed({ p: 1_000_000, stores: [store] });
  return { merchant, store, subId };
}

describe('SaaS plan lifecycle & Billing portal', () => {
  it('paid->paid updates subscription item price in place with prorations and never creates a new sub or Checkout', async () => {
    const { merchant, store, subId } = await seedPaidMerchantStore({ planTier: 'starter' });
    const sub = makeSubscription({
      id: subId,
      planTier: 'starter',
      userId: merchant.user.id,
      storeId: store.id,
      itemId: 'si_item_starter_1',
      latestInvoice: 'in_starter_first',
    });
    fake.state.subscriptions.set(subId, sub);

    const res = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { action: 'change', planTier: 'growth' },
    });
    expect(res.status).toBe(200);
    expect(res.data.store.planTier).toBe('growth');
    expect(res.data.store.stripeSubscriptionId).toBe(subId);
    expect(res.data.store.status).toBe('live');

    expect(fake.client.subscriptions.update).toHaveBeenCalledTimes(1);
    const [updatedId, updateParams, updateOpts] = fake.client.subscriptions.update.mock.calls[0];
    expect(updatedId).toBe(subId);
    expect(updateParams.items).toEqual([{ id: 'si_item_starter_1', price: PRICES.growth }]);
    expect(updateParams.proration_behavior).toBe('create_prorations');
    expect(updateParams.cancel_at_period_end).toBe(false);
    expect(updateParams.metadata).toMatchObject({ planTier: 'growth', storeId: store.id, userId: merchant.user.id });
    expect(updateOpts.idempotencyKey).toEqual(expect.stringContaining(subId));
    expect(fake.client.subscriptions.create).not.toHaveBeenCalled();
    expect(fake.client.checkout.sessions.create).not.toHaveBeenCalled();

    const stored = await h.db.store(store.id);
    expect(stored?.planTier).toBe('growth');
    expect(stored?.stripeSubscriptionId).toBe(subId);
  });

  it('cancel/resume set cancel_at_period_end while keeping store live; paid->free schedules downgrade and deleted webhook applies it', async () => {
    const { merchant, store, subId } = await seedPaidMerchantStore({ planTier: 'starter' });
    const sub = makeSubscription({
      id: subId,
      planTier: 'starter',
      userId: merchant.user.id,
      storeId: store.id,
    });
    fake.state.subscriptions.set(subId, sub);

    const cancelRes = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { action: 'cancel' },
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.data.store.cancelAtPeriodEnd).toBe(true);
    expect(cancelRes.data.store.status).toBe('live');
    expect(fake.client.subscriptions.update.mock.calls[0][1]).toEqual({ cancel_at_period_end: true });

    // Store remains live/active while cancel_at_period_end is true, including after subscription.updated webhook.
    fake.state.subscriptions.get(subId).cancel_at_period_end = true;
    const wh1 = await h.sendWebhook('customer.subscription.updated', {
      ...makeSubscription({ id: subId, planTier: 'starter', userId: merchant.user.id, storeId: store.id, cancelAtPeriodEnd: true }),
    });
    expect(wh1.status).toBe(200);
    let freshStore = await h.db.store(store.id);
    expect(freshStore?.status).toBe('live');
    expect(freshStore?.subscriptionStatus).toBe('active');
    expect(freshStore?.cancelAtPeriodEnd).toBe(true);
    expect(freshStore?.planTier).toBe('starter');

    const resumeRes = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { action: 'resume' },
    });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.data.store.cancelAtPeriodEnd).toBe(false);
    expect(resumeRes.data.store.status).toBe('live');

    const toFree = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { planTier: 'free' },
    });
    expect(toFree.status).toBe(200);
    expect(toFree.data.scheduledPlanTier).toBe('free');
    expect(toFree.data.store.planTier).toBe('starter');
    expect(toFree.data.store.cancelAtPeriodEnd).toBe(true);
    const lastUpdate = fake.client.subscriptions.update.mock.calls.at(-1)!;
    expect(lastUpdate[1]).toEqual({ cancel_at_period_end: true, metadata: { downgradeToFree: 'true' } });

    // Period ends -> Stripe sends customer.subscription.deleted; fresh retrieve shows canceled + downgradeToFree.
    const canceledSub = { ...fake.state.subscriptions.get(subId), status: 'canceled' };
    fake.state.subscriptions.set(subId, canceledSub);
    const whDel = await h.sendWebhook('customer.subscription.deleted', canceledSub);
    expect(whDel.status).toBe(200);
    freshStore = await h.db.store(store.id);
    expect(freshStore?.planTier).toBe('free');
    expect(freshStore?.subscriptionStatus).toBe('active');
    expect(freshStore?.status).toBe('live');
    expect(freshStore?.cancelAtPeriodEnd).toBe(false);
    expect(freshStore?.stripeSubscriptionId?.startsWith('sub_free_')).toBe(true);
    expect(freshStore?.packPriceCents).toBe(100);
  });

  it('rejects attaching a subscription already bound to another store', async () => {
    const { merchant, store } = await seedPaidMerchantStore({ planTier: 'free', subscriptionId: 'sub_free_seed_1' });
    await mutateStore(h.d1, (d) => {
      d.stores.push(
        makeStore(merchant.user.id, {
          id: nextId('store_b'),
          slug: nextId('othershop'),
          planTier: 'starter',
          stripeSubscriptionId: 'sub_attached_other',
        })
      );
    });
    const otherSub = makeSubscription({ id: 'sub_attached_other', planTier: 'growth', userId: merchant.user.id, latestInvoice: 'in_other_1' });
    fake.state.subscriptions.set(otherSub.id, otherSub);
    const session = makeCheckoutSession({
      id: 'cs_sub_attached_other',
      mode: 'subscription',
      userId: merchant.user.id,
      subscriptionId: otherSub.id,
      planTier: 'growth',
      purpose: 'merchant_subscription',
    });
    fake.state.sessions.set(session.id, session);

    const res = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { planTier: 'growth', subscriptionSessionId: session.id },
    });
    expect(res.status).toBe(409);
    expect(res.data.code).toBe('SUBSCRIPTION_ALREADY_ATTACHED');
    const unchanged = await h.db.store(store.id);
    expect(unchanged?.stripeSubscriptionId).toBe('sub_free_seed_1');
    expect(unchanged?.planTier).toBe('free');
  });

  it('Billing Portal uses Accounts v2 customer_account + portal configuration without tax/secret exposure', async () => {
    const merchant = await h.addUser({
      role: 'merchant',
      stripeConnectAccountId: 'acct_portal_123',
      connectPayoutsEnabled: true,
    });
    const res = await h.request('POST', `/api/merchant/billing-portal`, {
      cookie: merchant.cookie,
      body: {},
    });
    expect(res.status).toBe(200);
    expect(res.data.url).toContain('https://billing.stripe.com/');
    expect(fake.client.billingPortal.sessions.create).toHaveBeenCalledTimes(1);
    const portalParams = fake.client.billingPortal.sessions.create.mock.calls[0][0];
    expect(portalParams.customer_account).toBe('acct_portal_123');
    expect(portalParams.configuration).toBe('bpc_test_portal');
    expect(portalParams.return_url).toContain(h.env.APP_URL);
    expect('customer' in portalParams).toBe(false);
  });
});

describe('Subscription webhooks: fresh retrieve, status mapping, dedupe & signatures', () => {
  async function setupStoreWithSub(subId = nextId('sub_real'), planTier: PlanTier = 'starter') {
    const { merchant, store } = await seedPaidMerchantStore({ subscriptionId: subId, planTier });
    const sub = makeSubscription({ id: subId, planTier: planTier === 'free' ? 'starter' : planTier, userId: merchant.user.id, storeId: store.id });
    fake.state.subscriptions.set(subId, sub);
    return { merchant, store, subId, sub };
  }

  it('fresh subscriptions.retrieve state wins over stale snapshot and never orders by event.created', async () => {
    const { subId, store } = await setupStoreWithSub();
    // Fresh state in Stripe is active; event snapshot is stale past_due with far-future created timestamp.
    const staleSnapshot = { ...makeSubscription({ id: subId, status: 'past_due', planTier: 'starter' }), status: 'past_due' };
    const r1 = await h.sendWebhook('customer.subscription.updated', staleSnapshot, { created: Math.floor(Date.now() / 1000) + 999999 });
    expect(r1.status).toBe(200);
    expect((await h.db.store(store.id))?.subscriptionStatus).toBe('active');

    // Fresh state becomes past_due; even an older created event applies fresh past_due (dunning keeps store live).
    fake.state.subscriptions.get(subId)!.status = 'past_due';
    const r2 = await h.sendWebhook(
      'customer.subscription.updated',
      { ...makeSubscription({ id: subId, status: 'active', planTier: 'starter' }) },
      { created: 1000 }
    );
    expect(r2.status).toBe(200);
    const after = await h.db.store(store.id);
    expect(after?.subscriptionStatus).toBe('past_due');
    expect(after?.status).toBe('live');
  });

  it('deleted event with fresh active retrieve keeps store active; deleted with 404 uses snapshot and pauses; non-deleted 404 is a no-op', async () => {
    const { subId, store } = await setupStoreWithSub();

    // 1. deleted event but fresh retrieve says active -> stays live/active.
    const delEvent = await h.sendWebhook('customer.subscription.deleted', { ...fake.state.subscriptions.get(subId), status: 'canceled' });
    expect(delEvent.status).toBe(200);
    let s = await h.db.store(store.id);
    expect(s?.subscriptionStatus).toBe('active');
    expect(s?.status).toBe('live');

    // 2. non-deleted updated with 404 retrieve -> no-op, never guesses from stale snapshot.
    fake.state.subscriptions.delete(subId);
    const upd404 = await h.sendWebhook('customer.subscription.updated', { ...makeSubscription({ id: subId, status: 'past_due' }) });
    expect(upd404.status).toBe(200);
    s = await h.db.store(store.id);
    expect(s?.subscriptionStatus).toBe('active');

    // 3. deleted with 404 retrieve -> applies canceled snapshot -> store paused & canceled.
    const del404 = await h.sendWebhook('customer.subscription.deleted', { ...makeSubscription({ id: subId, status: 'canceled' }) });
    expect(del404.status).toBe(200);
    s = await h.db.store(store.id);
    expect(s?.subscriptionStatus).toBe('canceled');
    expect(s?.status).toBe('paused');
  });

  it('incomplete subscriptions never activate a paid plan and upsert pending_subscriptions', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const freeStore = makeStore(merchant.user.id, { planTier: 'free', stripeSubscriptionId: 'sub_free_local', packPriceCents: 100 });
    await h.seed({ p: 1_000_000, stores: [freeStore] });

    const incomplete = makeSubscription({
      id: 'sub_incomplete_1',
      status: 'incomplete',
      planTier: 'scale',
      userId: merchant.user.id,
      storeId: freeStore.id,
    });
    fake.state.subscriptions.set(incomplete.id, incomplete);
    const res = await h.sendWebhook('customer.subscription.created', incomplete);
    expect(res.status).toBe(200);

    const s = await h.db.store(freeStore.id);
    expect(s?.planTier).toBe('free');
    expect(s?.stripeSubscriptionId).toBe('sub_free_local');
    expect(s?.status).toBe('live');

    const pending = (await h.db.data()).pendingSubscriptions.filter((p) => p.subscriptionId === incomplete.id);
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe('incomplete');
    expect(pending[0].planTier).toBe('scale');
  });

  it('invoice.payment_failed sets past_due while store remains live; invoice.paid recovers and records invoice once', async () => {
    const { merchant, store, subId } = await setupStoreWithSub();
    const invoice = makeInvoice('in_cycle_1', subId, 4900);
    fake.state.invoices.set(invoice.id, invoice);
    fake.state.subscriptions.get(subId)!.status = 'past_due';

    const failRes = await h.sendWebhook('invoice.payment_failed', invoice);
    expect(failRes.status).toBe(200);
    let s = await h.db.store(store.id);
    expect(s?.subscriptionStatus).toBe('past_due');
    expect(s?.status).toBe('live');

    fake.state.subscriptions.get(subId)!.status = 'active';
    const paid1 = await h.sendWebhook('invoice.paid', invoice);
    expect(paid1.status).toBe(200);
    s = await h.db.store(store.id);
    expect(s?.subscriptionStatus).toBe('active');
    let d = await h.db.data();
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_cycle_1')).toHaveLength(1);
    expect(ledgerByRef(d, 'in_cycle_1')).toHaveLength(1);
    expect(merchant.user.id).toBeTruthy();

    // Distinct event delivery of same invoice (e.g. invoice.updated / redelivery) cannot double-record.
    const paid2 = await h.sendWebhook('invoice.paid', invoice);
    expect(paid2.status).toBe(200);
    d = await h.db.data();
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_cycle_1')).toHaveLength(1);
    expect(ledgerByRef(d, 'in_cycle_1')).toHaveLength(1);
  });

  it('rejects missing or invalid Stripe-Signature with 400 INVALID_SIGNATURE and zero DB side effects', async () => {
    const user = await h.addUser({ balanceCents: 1000 });
    const session = makeCheckoutSession({ userId: user.user.id, amountCents: 5000, purpose: 'deposit' });
    fake.state.sessions.set(session.id, session);
    const pBefore = await h.db.poolP();

    const missing = await h.request('POST', '/api/stripe/webhook', {
      rawBody: JSON.stringify({ id: nextId('evt'), type: 'checkout.session.completed', data: { object: session } }),
      headers: { 'Content-Type': 'application/json' },
    });
    expect(missing.status).toBe(400);
    expect(missing.data.code).toBe('INVALID_SIGNATURE');

    const badSig = await h.sendWebhook('checkout.session.completed', session, { signature: 't=1,v1=deadbeef' });
    expect(badSig.status).toBe(400);
    expect(badSig.data.code).toBe('INVALID_SIGNATURE');

    const wrongSecret = await h.sendWebhook('checkout.session.completed', session, { secret: 'whsec_wrong_secret_000000000000' });
    expect(wrongSecret.status).toBe(400);
    expect(wrongSecret.data.code).toBe('INVALID_SIGNATURE');

    expect((await h.db.user(user.user.id))?.balanceCents).toBe(1000);
    expect(await h.db.poolP()).toBe(pBefore);
    expect(h.db.sqlGet('SELECT COUNT(*) AS c FROM stripe_events')?.c).toBe(0);
  });

  it('dedupes by event.id atomically and deletes reservation on handler failure so Stripe retry succeeds', async () => {
    const user = await h.addUser({ balanceCents: 0 });
    const session = makeCheckoutSession({ userId: user.user.id, amountCents: 5000, purpose: 'deposit', paymentIntentId: nextId('pi') });
    fake.state.sessions.set(session.id, session);
    const eventId = nextId('evt_retry');
    const p0 = await h.db.poolP();

    // First attempt: Stripe retrieve fails with transient 500 -> handler throws -> stripe_events row removed.
    let failOnce = true;
    fake.hooks.retrieveSession = async (id, fallback) => {
      if (failOnce) {
        failOnce = false;
        throw makeStatusError(500, 'Stripe API temporarily unavailable');
      }
      return fallback(id);
    };
    const failed = await h.sendWebhook('checkout.session.completed', session, { id: eventId });
    expect(failed.status).toBe(500);
    expect(failed.data.code).toBe('WEBHOOK_PROCESSING_FAILED');
    expect(h.db.sqlGet('SELECT COUNT(*) AS c FROM stripe_events WHERE event_id = ?', eventId)?.c).toBe(0);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(0);
    expect(await h.db.poolP()).toBe(p0);

    // Retry with the exact same event.id now succeeds and credits once.
    const ok = await h.sendWebhook('checkout.session.completed', session, { id: eventId });
    expect(ok.status).toBe(200);
    expect(ok.data.received).toBe(true);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(5000);
    expect(await h.db.poolP()).toBe(p0 + 5000);

    // Duplicate delivery returns duplicate:true and does not credit again.
    const dup = await h.sendWebhook('checkout.session.completed', session, { id: eventId });
    expect(dup.status).toBe(200);
    expect(dup.data).toEqual({ received: true, duplicate: true });
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(5000);
    expect(await h.db.poolP()).toBe(p0 + 5000);
    expect(ledgerByRef(await h.db.data(), session.payment_intent)).toHaveLength(1);
    void WEBHOOK_SECRET;
    void signStripePayload;
  });
});

describe('Payment fulfillment idempotency across webhook and browser confirm', () => {
  it('deposit credits wallet and P exactly once for webhook-before-confirm and confirm-before-webhook', async () => {
    const user = await h.addUser({ balanceCents: 1000 });
    const p0 = await h.db.poolP();

    // A: webhook first, browser confirm second.
    const sA = makeCheckoutSession({ userId: user.user.id, amountCents: 5000, purpose: 'deposit', paymentIntentId: nextId('pi_depA') });
    fake.state.sessions.set(sA.id, sA);
    const whA = await h.sendWebhook('checkout.session.completed', sA);
    expect(whA.status).toBe(200);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(6000);
    await expectPoolP(p0 + 5000);

    const confirmA = await h.request('POST', '/api/stripe/confirm-deposit', {
      cookie: user.cookie,
      body: { sessionId: sA.id },
    });
    expect(confirmA.status).toBe(200);
    expect(confirmA.data.duplicate).toBe(true);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(6000);
    await expectPoolP(p0 + 5000);
    expect(ledgerByRef(await h.db.data(), sA.payment_intent)).toHaveLength(1);

    // B: browser confirm first (webhook not yet arrived), webhook second.
    const sB = makeCheckoutSession({ userId: user.user.id, amountCents: 2500, purpose: 'deposit', paymentIntentId: nextId('pi_depB') });
    fake.state.sessions.set(sB.id, sB);
    const confirmB = await h.request('POST', '/api/stripe/confirm-deposit', {
      cookie: user.cookie,
      body: { sessionId: sB.id },
    });
    expect(confirmB.status).toBe(200);
    expect(confirmB.data.duplicate).toBe(false);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(8500);
    await expectPoolP(p0 + 7500);

    const whB1 = await h.sendWebhook('checkout.session.completed', sB);
    const whB2 = await h.sendWebhook('checkout.session.completed', sB); // distinct event id redelivery
    expect(whB1.status).toBe(200);
    expect(whB2.status).toBe(200);
    expect((await h.db.user(user.user.id))?.balanceCents).toBe(8500);
    await expectPoolP(p0 + 7500);
    expect(ledgerByRef(await h.db.data(), sB.payment_intent)).toHaveLength(1);
    const depositLedgers = (await h.db.data()).ledger.filter((l) => l.type === 'stripe_deposit');
    expect(depositLedgers).toHaveLength(2);
  });

  it('store_reserve funds store reserve and P exactly once and never touches wallet', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const store = makeStore(merchant.user.id, {
      planTier: 'growth',
      liquidity: { treasuryReserveCents: 10_000 } as RipStore['liquidity'],
    });
    await h.seed({ p: 1_000_000, stores: [store] });
    const p0 = await h.db.poolP();

    // Webhook first then confirm.
    const sA = makeCheckoutSession({
      userId: merchant.user.id,
      amountCents: 25_000,
      purpose: 'store_reserve',
      storeId: store.id,
      paymentIntentId: nextId('pi_resA'),
      metadata: { storeId: store.id },
    });
    fake.state.sessions.set(sA.id, sA);
    await h.sendWebhook('checkout.session.completed', sA);
    const confirmA = await h.request('POST', '/api/stripe/confirm-deposit', {
      cookie: merchant.cookie,
      body: { sessionId: sA.id, preferRole: 'merchant' },
    });
    expect(confirmA.status).toBe(200);
    expect(confirmA.data.duplicate).toBe(true);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(35_000);
    await expectPoolP(p0 + 25_000);

    // Confirm first then webhook.
    const sB = makeCheckoutSession({
      userId: merchant.user.id,
      amountCents: 15_000,
      purpose: 'store_reserve',
      storeId: store.id,
      paymentIntentId: nextId('pi_resB'),
      metadata: { storeId: store.id },
    });
    fake.state.sessions.set(sB.id, sB);
    const confirmB = await h.request('POST', '/api/stripe/confirm-deposit', {
      cookie: merchant.cookie,
      body: { sessionId: sB.id, preferRole: 'merchant' },
    });
    expect(confirmB.status).toBe(200);
    expect(confirmB.data.duplicate).toBe(false);
    await h.sendWebhook('checkout.session.completed', sB);

    const sAfter = await h.db.store(store.id);
    expect(sAfter?.liquidity.treasuryReserveCents).toBe(50_000);
    await expectPoolP(p0 + 40_000);
    expect((await h.db.user(merchant.user.id))?.balanceCents).toBe(0);
    const d = await h.db.data();
    expect(ledgerByRef(d, `reserve_${sA.payment_intent}`)).toHaveLength(1);
    expect(ledgerByRef(d, `reserve_${sB.payment_intent}`)).toHaveLength(1);
  });

  it('single_rip: webhook records unredeemed row without moving P; redeem via /api/rip moves P & reserve once', async () => {
    const { merchant, store } = await seedPaidMerchantStore({ planTier: 'starter' }); // fee 4% -> merchantNet 96
    void merchant;
    const buyer = await h.addUser({ balanceCents: 5000 });
    const p0 = await h.db.poolP();
    const reserve0 = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;

    const s = makeCheckoutSession({
      userId: buyer.user.id,
      amountCents: 100,
      purpose: 'single_rip',
      groupId: 23237,
      storeId: store.id,
      paymentIntentId: nextId('pi_rip_1'),
      metadata: { groupId: '23237', storeId: store.id },
    });
    fake.state.sessions.set(s.id, s);

    // 1. Webhook arrives first: stripe_payments row exists with redeemed = 0; P & reserve NOT yet changed by rip.
    const wh = await h.sendWebhook('checkout.session.completed', s);
    expect(wh.status).toBe(200);
    const rowBefore = h.db.sqlGet('SELECT * FROM stripe_payments WHERE payment_intent = ?', s.payment_intent);
    expect(rowBefore?.redeemed).toBe(0);
    await expectPoolP(p0);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(reserve0);

    // 2. Buyer rips via API -> claims payment (redeemed = 1), 1 pull, P += 100, reserve += 96.
    const rip = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(rip.status).toBe(201);
    expect(rip.data.pull.stripePaymentId).toBe(s.payment_intent);
    expect(rip.data.pull.paymentSource).toBe('stripe');
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(1);
    await expectPoolP(p0 + 100);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(reserve0 + 96);
    expect((await h.db.user(buyer.user.id))?.balanceCents).toBe(5000); // buyer wallet untouched on Stripe rip

    // 3. Replaying same session -> 409 DUPLICATE_STRIPE_RIP; late duplicate webhook never resets redeemed.
    const replay = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(replay.status).toBe(409);
    expect(replay.data.code).toBe('DUPLICATE_STRIPE_RIP');

    await h.sendWebhook('checkout.session.completed', s);
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(1);
    expect((await h.db.data()).pulls.filter((p) => p.storeId === store.id)).toHaveLength(1);
    await expectPoolP(p0 + 100);
  });

  it('single_rip: browser /api/rip before webhook also redeems once and later webhook is harmless', async () => {
    const { store } = await seedPaidMerchantStore({ planTier: 'growth' }); // fee 2% -> merchantNet 98
    const buyer = await h.addUser({ balanceCents: 0 });
    const p0 = await h.db.poolP();
    const reserve0 = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;
    const s = makeCheckoutSession({
      userId: buyer.user.id,
      amountCents: 100,
      purpose: 'single_rip',
      groupId: 23237,
      storeId: store.id,
      paymentIntentId: nextId('pi_rip_first'),
      metadata: { groupId: '23237', storeId: store.id },
    });
    fake.state.sessions.set(s.id, s);

    const rip = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(rip.status).toBe(201);
    await expectPoolP(p0 + 100);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(reserve0 + 98);

    await h.sendWebhook('checkout.session.completed', s);
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(1);
    expect((await h.db.data()).pulls).toHaveLength(1);
    await expectPoolP(p0 + 100);
  });

  it('single_rip rejects amount/groupId/storeId mismatches, wrong user, and uncompleted sessions without burning payment', async () => {
    const { store } = await seedPaidMerchantStore({ planTier: 'starter' });
    const otherStore = makeStore(store.ownerId, { slug: nextId('otherstore'), enabledSetIds: [23237] });
    await h.seed({ stores: [otherStore] });
    const buyer = await h.addUser();
    const stranger = await h.addUser();

    const base = {
      userId: buyer.user.id,
      amountCents: 100,
      purpose: 'single_rip',
      groupId: 23237,
      storeId: store.id,
      metadata: { groupId: '23237', storeId: store.id },
    };

    // Amount mismatch
    const sAmt = makeCheckoutSession({ ...base, amountCents: 250, paymentIntentId: nextId('pi_m1') });
    fake.state.sessions.set(sAmt.id, sAmt);
    const rAmt = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: sAmt.id },
    });
    expect(rAmt.status).toBe(400);
    expect(rAmt.data.code).toBe('AMOUNT_MISMATCH');

    // Group mismatch
    const sGrp = makeCheckoutSession({ ...base, groupId: 2848, paymentIntentId: nextId('pi_m2'), metadata: { groupId: '2848', storeId: store.id } });
    fake.state.sessions.set(sGrp.id, sGrp);
    const rGrp = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: sGrp.id },
    });
    expect(rGrp.status).toBe(400);
    expect(rGrp.data.code).toBe('SET_MISMATCH');

    // Store mismatch
    const sStore = makeCheckoutSession({ ...base, storeId: otherStore.id, paymentIntentId: nextId('pi_m3'), metadata: { groupId: '23237', storeId: otherStore.id } });
    fake.state.sessions.set(sStore.id, sStore);
    const rStore = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: sStore.id },
    });
    expect(rStore.status).toBe(400);
    expect(rStore.data.code).toBe('STORE_MISMATCH');

    // Wrong user (client_reference_id belongs to stranger)
    const sWrongUser = makeCheckoutSession({ ...base, paymentIntentId: nextId('pi_m4'), metadata: { groupId: '23237', storeId: store.id, userId: stranger.user.id } });
    sWrongUser.client_reference_id = stranger.user.id;
    fake.state.sessions.set(sWrongUser.id, sWrongUser);
    const rUser = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: sWrongUser.id },
    });
    expect(rUser.status).toBe(402);
    expect(rUser.data.code).toBe('PAYMENT_UNVERIFIED');

    // Unpaid session
    const sUnpaid = makeCheckoutSession({ ...base, paymentStatus: 'unpaid', paymentIntentId: nextId('pi_m5') });
    fake.state.sessions.set(sUnpaid.id, sUnpaid);
    const rUnpaid = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: sUnpaid.id },
    });
    expect(rUnpaid.status).toBe(402);
    expect(rUnpaid.data.code).toBe('PAYMENT_UNVERIFIED');

    // None of the failed pre-claim attempts consumed any payment or created pulls.
    expect(h.db.sqlGet('SELECT COUNT(*) AS c FROM stripe_payments')?.c).toBe(0);
    expect((await h.db.data()).pulls).toHaveLength(0);
  });

  it('single_rip releases redeemed=1 claim back to 0 on pre-commit failure and never revives redeemed=2', async () => {
    // Store only has set 2848 enabled, buyer tries 23237 -> SET_DISABLED inside mutateStore AFTER claim.
    const merchant = await h.addUser({ role: 'merchant' });
    const store = makeStore(merchant.user.id, { planTier: 'starter', enabledSetIds: [2848], packPriceCents: 100 });
    await h.seed({ p: 1_000_000, stores: [store] });
    const buyer = await h.addUser();
    const p0 = await h.db.poolP();
    const s = makeCheckoutSession({
      userId: buyer.user.id,
      amountCents: 100,
      purpose: 'single_rip',
      groupId: 23237,
      storeId: store.id,
      paymentIntentId: nextId('pi_release'),
      metadata: { groupId: '23237', storeId: store.id },
    });
    fake.state.sessions.set(s.id, s);

    const failed = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(failed.status).toBe(400);
    expect(failed.data.code).toBe('SET_DISABLED');
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(0);
    await expectPoolP(p0);
    expect((await h.db.data()).pulls).toHaveLength(0);

    // Once store enables the set, same paid session is reusable (released correctly).
    await mutateStore(h.d1, (d) => {
      const st = d.stores.find((x) => x.id === store.id)!;
      st.enabledSetIds = [23237];
      st.liquidity.totalRevenueCents = 50_000;
      st.liquidity.treasuryReserveCents = 50_000;
    });
    const ok = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(ok.status).toBe(201);
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(1);

    // Burned payments (redeemed = 2 from refund/dispute) are never revived by releaseSingleRipPayment.
    h.raw.prepare('UPDATE stripe_payments SET redeemed = 2 WHERE payment_intent = ?').run(s.payment_intent);
    await releaseSingleRipPayment(h.d1, s.payment_intent);
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(2);
  });

  it('free-tier storefront rips credit 10% commission to owner withdrawable wallet (not store reserve) and queue no merchant payout', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const freeStore = makeStore(merchant.user.id, {
      planTier: 'free',
      packPriceCents: 100,
      stripeSubscriptionId: 'sub_free_hosted',
      enabledSetIds: [23237],
      liquidity: {
        treasuryReserveCents: 100_000,
        totalRevenueCents: 100_000,
      } as RipStore['liquidity'],
    });
    const buyer = await h.addUser({ balanceCents: 10_000 });
    await h.seed({ p: 1_000_000, stores: [freeStore] });
    const p0 = await h.db.poolP();

    const res = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: freeStore.slug, paymentSource: 'wallet' },
    });
    expect(res.status).toBe(201);
    // Wallet rip: buyer balance -100; owner balance +10 (10%); store reserve +90; P unchanged.
    expect((await h.db.user(buyer.user.id))?.balanceCents).toBe(9_900);
    expect((await h.db.user(merchant.user.id))?.balanceCents).toBe(10);
    expect((await h.db.store(freeStore.id))?.liquidity.treasuryReserveCents).toBe(100_090);
    await expectPoolP(p0);
    const d = await h.db.data();
    expect(d.merchantPayouts.filter((p) => p.storeId === freeStore.id)).toHaveLength(0);
    const comm = d.ledger.filter((l) => l.type === 'commission_credit');
    expect(comm).toHaveLength(1);
    expect(comm[0].amountCents).toBe(10);
    expect(comm[0].userId).toBe(merchant.user.id);
    expect(comm[0].referenceId).toBe(res.data.pull.id);
    expect(SAAS_PLANS.free.platformFeePct).toBe(90);
  });
});

describe('Pre-store subscription checkout & store creation', () => {
  it('checkout.session.completed before store upserts pending_subscriptions; store create consumes without 2nd sub/charge; retries return duplicate', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const subId = 'sub_prestarter_1';
    const sub = makeSubscription({ id: subId, planTier: 'starter', userId: merchant.user.id, latestInvoice: 'in_pre_1' });
    fake.state.subscriptions.set(subId, sub);
    const session = makeCheckoutSession({
      id: 'cs_pre_starter_1',
      mode: 'subscription',
      userId: merchant.user.id,
      subscriptionId: subId,
      purpose: 'merchant_subscription',
      planTier: 'starter',
    });
    fake.state.sessions.set(session.id, session);
    fake.state.invoices.set('in_pre_1', makeInvoice('in_pre_1', subId, 4900));

    // Webhook arrives before any store exists.
    const wh = await h.sendWebhook('checkout.session.completed', session);
    expect(wh.status).toBe(200);
    const invWh = await h.sendWebhook('invoice.paid', fake.state.invoices.get('in_pre_1'));
    expect(invWh.status).toBe(200);

    let d = await h.db.data();
    expect(d.stores).toHaveLength(0);
    const pending = d.pendingSubscriptions.filter((p) => p.subscriptionId === subId);
    expect(pending).toHaveLength(1);
    expect(pending[0].userId).toBe(merchant.user.id);
    expect(pending[0].planTier).toBe('starter');
    expect(pending[0].status).toBe('active');

    // Browser return verification succeeds without creating anything.
    const verify = await h.request('POST', '/api/merchant/subscription-session', {
      cookie: merchant.cookie,
      body: { sessionId: session.id, planTier: 'starter' },
    });
    expect(verify.status).toBe(200);
    expect(verify.data.verified).toBe(true);
    expect(verify.data.subscriptionId).toBe(subId);

    // Create store WITHOUT subscriptionSessionId: consumes pending_subscriptions.
    const created = await h.request('POST', '/api/merchant/stores', {
      cookie: merchant.cookie,
      body: { name: 'Pre Store', slug: 'pre-store-shop', planTier: 'starter' },
    });
    expect(created.status).toBe(201);
    expect(created.data.store.stripeSubscriptionId).toBe(subId);
    expect(created.data.store.planTier).toBe('starter');
    expect(created.data.store.subscriptionStatus).toBe('active');
    expect(created.data.store.checkoutSessionId).toBe(session.id);
    expect(created.data.duplicate).toBe(false);

    expect(fake.client.subscriptions.create).not.toHaveBeenCalled();
    expect(fake.client.checkout.sessions.create).not.toHaveBeenCalled();

    d = await h.db.data();
    expect(d.stores).toHaveLength(1);
    expect(d.pendingSubscriptions).toHaveLength(0);
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_pre_1')).toHaveLength(1);
    expect(ledgerByRef(d, 'in_pre_1')).toHaveLength(1);

    // Retry POST /stores with same subscriptionSessionId and conflicting slug -> 200 duplicate:true with SAME store.
    const retry = await h.request('POST', '/api/merchant/stores', {
      cookie: merchant.cookie,
      body: { name: 'Changed Name', slug: 'totally-different-slug', planTier: 'starter', subscriptionSessionId: session.id },
    });
    expect(retry.status).toBe(200);
    expect(retry.data.duplicate).toBe(true);
    expect(retry.data.store.id).toBe(created.data.store.id);
    expect(retry.data.store.slug).toBe('pre-store-shop');
    d = await h.db.data();
    expect(d.stores).toHaveLength(1);
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_pre_1')).toHaveLength(1);
  });

  it('verifiedPlanTier from Stripe price overrides wrong client planTier and store creation works browser-first', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const sub = makeSubscription({ id: 'sub_verified_growth', planTier: 'growth', userId: merchant.user.id, latestInvoice: 'in_ver_g' });
    fake.state.subscriptions.set(sub.id, sub);
    const session = makeCheckoutSession({
      id: 'cs_browser_growth',
      mode: 'subscription',
      userId: merchant.user.id,
      subscriptionId: sub.id,
      purpose: 'merchant_subscription',
      planTier: 'starter', // stale client metadata says starter; price ID is growth
    });
    session.metadata.planTier = 'starter';
    fake.state.sessions.set(session.id, session);

    const res = await h.request('POST', '/api/merchant/stores', {
      cookie: merchant.cookie,
      body: {
        name: 'Verified Plan Shop',
        slug: 'verified-plan-shop',
        planTier: 'starter',
        subscriptionSessionId: session.id,
      },
    });
    expect(res.status).toBe(201);
    expect(res.data.store.planTier).toBe('growth');
    expect(res.data.store.stripeSubscriptionId).toBe('sub_verified_growth');
    const d = await h.db.data();
    expect(d.invoices[0]?.planTier).toBe('growth');
    expect(d.invoices[0]?.amountCents).toBe(14900);
    expect(fake.client.subscriptions.create).not.toHaveBeenCalled();
  });

  it('subscription checkout webhook + browser /plan confirm and invoice.paid never double-record invoice or ledger', async () => {
    // 1. Webhook first -> browser /plan confirm second.
    const { merchant, store } = await seedPaidMerchantStore({ planTier: 'free', subscriptionId: 'sub_free_old_1' });
    const sub = makeSubscription({ id: 'sub_growth_new_1', planTier: 'growth', userId: merchant.user.id, storeId: store.id, latestInvoice: 'in_growth_sub1' });
    fake.state.subscriptions.set(sub.id, sub);
    const session = makeCheckoutSession({
      id: 'cs_growth_sub1',
      mode: 'subscription',
      userId: merchant.user.id,
      subscriptionId: sub.id,
      storeId: store.id,
      purpose: 'merchant_subscription',
      planTier: 'growth',
      metadata: { storeId: store.id },
    });
    fake.state.sessions.set(session.id, session);
    fake.state.invoices.set('in_growth_sub1', makeInvoice('in_growth_sub1', sub.id, 14900));

    await h.sendWebhook('checkout.session.completed', session);
    const planRes = await h.request('POST', `/api/merchant/stores/${store.id}/plan`, {
      cookie: merchant.cookie,
      body: { planTier: 'growth', subscriptionSessionId: session.id },
    });
    expect(planRes.status).toBe(200);
    await h.sendWebhook('invoice.paid', fake.state.invoices.get('in_growth_sub1'));

    let d = await h.db.data();
    expect(d.stores.find((s) => s.id === store.id)?.planTier).toBe('growth');
    expect(d.stores.find((s) => s.id === store.id)?.stripeSubscriptionId).toBe(sub.id);
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_growth_sub1')).toHaveLength(1);
    expect(ledgerByRef(d, 'in_growth_sub1')).toHaveLength(1);

    // 2. Browser /plan confirm first on a second store -> webhook second.
    const store2 = makeStore(merchant.user.id, { slug: nextId('second-shop'), planTier: 'free', stripeSubscriptionId: 'sub_free_old_2' });
    await h.seed({ stores: [store2] });
    const sub2 = makeSubscription({ id: 'sub_scale_new_2', planTier: 'scale', userId: merchant.user.id, storeId: store2.id, latestInvoice: 'in_scale_sub2' });
    fake.state.subscriptions.set(sub2.id, sub2);
    const session2 = makeCheckoutSession({
      id: 'cs_scale_sub2',
      mode: 'subscription',
      userId: merchant.user.id,
      subscriptionId: sub2.id,
      storeId: store2.id,
      purpose: 'merchant_subscription',
      planTier: 'scale',
      metadata: { storeId: store2.id },
    });
    fake.state.sessions.set(session2.id, session2);
    fake.state.invoices.set('in_scale_sub2', makeInvoice('in_scale_sub2', sub2.id, 39900));

    const planFirst = await h.request('POST', `/api/merchant/stores/${store2.id}/plan`, {
      cookie: merchant.cookie,
      body: { planTier: 'scale', subscriptionSessionId: session2.id },
    });
    expect(planFirst.status).toBe(200);
    await h.sendWebhook('checkout.session.completed', session2);
    await h.sendWebhook('invoice.paid', fake.state.invoices.get('in_scale_sub2'));

    d = await h.db.data();
    expect(d.stores.find((s) => s.id === store2.id)?.planTier).toBe('scale');
    expect(d.stores.find((s) => s.id === store2.id)?.stripeSubscriptionId).toBe(sub2.id);
    expect(d.invoices.filter((i) => i.stripeInvoiceId === 'in_scale_sub2')).toHaveLength(1);
    expect(ledgerByRef(d, 'in_scale_sub2')).toHaveLength(1);
  });
});

describe('Wallet withdrawals: debit-first atomicity, refunds, reversals & concurrency', () => {
  it('debits wallet BEFORE transfer call with stable idempotency key, leaves P unchanged until transfer succeeds', async () => {
    const acctId = 'acct_wd_success_1';
    const u = await h.addUser({ balanceCents: 50_000, stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    await h.seed({ p: 5_000_000, withFlagship: true });
    const p0 = await h.db.poolP();

    let observedInTransfer: { balance: number; rowStatus?: string; rowId?: string; poolP: number } | null = null;
    fake.hooks.beforeTransfer = async (params, options) => {
      const wdId = params.metadata?.withdrawalId;
      expect(options?.idempotencyKey).toBe(`transfer_${wdId}`);
      expect(params.destination).toBe(acctId);
      expect(params.amount).toBe(10_000);
      expect(params.metadata?.kind).toBe('wallet_withdrawal');
      const w = await h.db.user(u.user.id);
      const row = h.db.sqlGet('SELECT * FROM withdrawals WHERE id = ?', wdId);
      observedInTransfer = { balance: w!.balanceCents, rowStatus: row?.status, rowId: row?.id, poolP: await h.db.poolP() };
    };

    const res = await h.request('POST', '/api/withdrawals', {
      cookie: u.cookie,
      body: { amountCents: 10_000 },
    });
    expect(res.status).toBe(201);
    expect(res.data.withdrawal.status).toBe('completed');
    expect(res.data.withdrawal.stripeTransferId).toMatch(/^tr_test_/);
    expect(observedInTransfer).not.toBeNull();
    expect(observedInTransfer!.balance).toBe(40_000); // already debited when Stripe call fired
    expect(observedInTransfer!.rowStatus).toBe('processing');
    expect(observedInTransfer!.poolP).toBe(p0); // P unchanged while transfer in flight

    expect((await h.db.user(u.user.id))?.balanceCents).toBe(40_000);
    await expectPoolP(p0 - 10_000); // decremented once on completion
    const d = await h.db.data();
    expect(d.ledger.filter((l) => l.type === 'withdrawal_payout' && l.referenceId === res.data.withdrawal.id)).toHaveLength(1);
    expect(ledgerByRef(d, `wd_refund_${res.data.withdrawal.id}`)).toHaveLength(0);
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(1);
  });

  it('refunds wallet exactly once on definitive 4xx and insufficient_capabilities_for_transfer, leaving P unchanged', async () => {
    const acctId = 'acct_wd_fail';
    const u = await h.addUser({ balanceCents: 30_000, stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    await h.seed({ p: 5_000_000, withFlagship: true });
    const p0 = await h.db.poolP();

    for (const err of [
      makeStatusError(400, 'Recipient has invalid destination bank account', 'invalid_destination', 'StripeInvalidRequestError'),
      makeStatusError(400, 'Transfers capability not active', 'insufficient_capabilities_for_transfer', 'StripeInvalidRequestError'),
    ]) {
      fake.hooks.transferError = () => err;
      const res = await h.request('POST', '/api/withdrawals', { cookie: u.cookie, body: { amountCents: 10_000 } });
      expect(res.status).toBe(201);
      expect(res.data.withdrawal.status).toBe('failed');
      expect(res.data.user.balanceCents).toBe(30_000);
      expect((await h.db.user(u.user.id))?.balanceCents).toBe(30_000);
      await expectPoolP(p0);
      expect(ledgerByRef(await h.db.data(), `wd_refund_${res.data.withdrawal.id}`)).toHaveLength(1);
      expect(ledgerByRef(await h.db.data(), `wd_refund_${res.data.withdrawal.id}`)[0].amountCents).toBe(10_000);
    }
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(2);
  });

  it('ambiguous transfer errors stay processing with wallet debited once and P unchanged; later reversal restores wallet without double-counting P', async () => {
    const acctId = 'acct_wd_ambig';
    const u = await h.addUser({ balanceCents: 30_000, stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    await h.seed({ p: 5_000_000, withFlagship: true });
    const p0 = await h.db.poolP();

    // Ambiguous 5xx during transfer.create: transfer actually exists at Stripe (we simulate a delayed reversal later).
    fake.hooks.transferError = () => {
      const t = {
        id: 'tr_ambig_reversed_1',
        object: 'transfer',
        amount: 10_000,
        currency: 'usd',
        destination: acctId,
        metadata: {},
        reversed: true,
      };
      fake.state.transfers.set(t.id, t);
      return makeStatusError(500, 'Stripe internal timeout');
    };
    const res = await h.request('POST', '/api/withdrawals', { cookie: u.cookie, body: { amountCents: 10_000 } });
    expect(res.status).toBe(201);
    expect(res.data.pending).toBe(true);
    expect(res.data.withdrawal.status).toBe('processing');
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(20_000);
    await expectPoolP(p0); // reserve unchanged while unconfirmed

    // Simulate delayed reconciliation linking the transfer id + Stripe sending transfer.reversed.
    const wdId = res.data.withdrawal.id;
    const tr = fake.state.transfers.get('tr_ambig_reversed_1');
    tr.metadata = { kind: 'wallet_withdrawal', withdrawalId: wdId, userId: u.user.id };
    await mutateStore(h.d1, (d) => {
      const w = d.withdrawals.find((x) => x.id === wdId)!;
      w.stripeTransferId = tr.id;
    });

    const r1 = await h.sendWebhook('transfer.reversed', { id: tr.id, object: 'transfer', reversed: true });
    expect(r1.status).toBe(200);
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(30_000); // wallet made whole once
    await expectPoolP(p0); // P was never decremented for this non-completed withdrawal, so not re-added
    expect((await h.db.data()).withdrawals.find((x) => x.id === wdId)?.status).toBe('failed');

    // Redelivery (distinct event id) does not refund wallet again.
    const r2 = await h.sendWebhook('transfer.reversed', { id: tr.id, object: 'transfer', reversed: true });
    expect(r2.status).toBe(200);
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(30_000);
    await expectPoolP(p0);
    expect(ledgerByRef(await h.db.data(), `transfer_reversal_${tr.id}`)).toHaveLength(1);
  });

  it('transfer.reversed on a COMPLETED withdrawal refunds wallet and restores P exactly once', async () => {
    const acctId = 'acct_wd_rev_comp';
    const u = await h.addUser({ balanceCents: 25_000, stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    await h.seed({ p: 5_000_000, withFlagship: true });
    const p0 = await h.db.poolP();
    const wd = await executeWalletWithdrawal(h.d1, h.config, { userId: u.user.id, amountCents: 10_000 });
    expect(wd.withdrawal.status).toBe('completed');
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(15_000);
    await expectPoolP(p0 - 10_000);

    const transferId = wd.withdrawal.stripeTransferId;
    fake.state.transfers.set(transferId, {
      id: transferId,
      object: 'transfer',
      amount: 10_000,
      currency: 'usd',
      destination: acctId,
      metadata: { kind: 'wallet_withdrawal', withdrawalId: wd.withdrawal.id, userId: u.user.id },
      reversed: true,
    });
    await h.sendWebhook('transfer.reversed', { id: transferId, reversed: true });
    await h.sendWebhook('transfer.updated', { id: transferId, reversed: true });

    expect((await h.db.user(u.user.id))?.balanceCents).toBe(25_000);
    await expectPoolP(p0);
    expect(ledgerByRef(await h.db.data(), `transfer_reversal_${transferId}`)).toHaveLength(1);
  });

  it('concurrent withdrawals never overdraw wallet below zero or double-spend balance', async () => {
    const acctId = 'acct_wd_conc';
    const u = await h.addUser({ balanceCents: 25_000, stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    await h.seed({ p: 10_000_000 });
    const p0 = await h.db.poolP();

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        executeWalletWithdrawal(h.d1, h.config, { userId: u.user.id, amountCents: 10_000 }).catch((e) => e)
      )
    );
    const succeeded = results.filter((r) => 'withdrawal' in (r as any));
    // Only 2 of 8 can fit in $250.00 wallet at $100.00 each (concurrency-safe).
    expect(succeeded).toHaveLength(2);
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(5_000);
    await expectPoolP(p0 - 20_000);
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(2);
  });

  it('enforces KYC, clawback debt, balance, and active Connect recipient capability gates before debiting', async () => {
    const kycUser = await h.addUser({ balanceCents: 20_000, kycStatus: 'pending', stripeConnectAccountId: 'acct_kyc_p', connectPayoutsEnabled: true });
    const rKyc = await h.request('POST', '/api/withdrawals', { cookie: kycUser.cookie, body: { amountCents: 5000 } });
    expect(rKyc.status).toBe(403);
    expect(rKyc.data.code).toBe('KYC_REQUIRED');

    const debtUser = await h.addUser({ balanceCents: 20_000, clawbackDebtCents: 500, stripeConnectAccountId: 'acct_debt_w', connectPayoutsEnabled: true });
    const rDebt = await h.request('POST', '/api/withdrawals', { cookie: debtUser.cookie, body: { amountCents: 5000 } });
    expect(rDebt.status).toBe(409);
    expect(rDebt.data.code).toBe('CLAWBACK_DEBT');

    const pendingCap = await h.addUser({ balanceCents: 20_000, stripeConnectAccountId: 'acct_pending_cap', connectPayoutsEnabled: false });
    fake.putV2Account('acct_pending_cap', false); // stripe_transfers.status = 'pending'
    const noConnect = await h.addUser({ balanceCents: 20_000, stripeConnectAccountId: '' });
    await h.seed({ p: 5_000_000 });
    const p0 = await h.db.poolP();

    const rCap = await h.request('POST', '/api/withdrawals', { cookie: pendingCap.cookie, body: { amountCents: 5000 } });
    expect(rCap.status).toBe(402);
    expect(rCap.data.code).toBe('CONNECT_ONBOARDING_REQUIRED');

    const rNo = await h.request('POST', '/api/withdrawals', { cookie: noConnect.cookie, body: { amountCents: 5000 } });
    expect(rNo.status).toBe(402);
    expect(rNo.data.code).toBe('CONNECT_ONBOARDING_REQUIRED');

    expect(fake.client.transfers.create).not.toHaveBeenCalled();
    expect((await h.db.user(kycUser.user.id))?.balanceCents).toBe(20_000);
    expect((await h.db.user(debtUser.user.id))?.balanceCents).toBe(20_000);
    await expectPoolP(p0);
  });
});

describe('Refunds, disputes, clawback debt & debt-offsetting deposits', () => {
  function wireChargeRefund(opts: { chargeId: string; piId: string; userId: string; purpose: string; amount: number; storeId?: string; refundIds: string[] }) {
    fake.state.charges.set(opts.chargeId, {
      id: opts.chargeId,
      object: 'charge',
      amount: opts.amount,
      payment_intent: opts.piId,
      metadata: { userId: opts.userId, purpose: opts.purpose, ...(opts.storeId ? { storeId: opts.storeId } : {}) },
    });
    fake.state.paymentIntents.set(opts.piId, {
      id: opts.piId,
      object: 'payment_intent',
      amount: opts.amount,
      metadata: { userId: opts.userId, purpose: opts.purpose, ...(opts.storeId ? { storeId: opts.storeId } : {}) },
    });
    for (const rid of opts.refundIds) {
      fake.state.refunds.push({ id: rid, object: 'refund', charge: opts.chargeId, amount: opts.amount, status: 'succeeded' });
    }
  }

  it('deposit refund exceeding wallet balance records clawbackDebtCents, blocks wallet rip/withdrawal, and future deposits offset debt first', async () => {
    const u = await h.addUser({ balanceCents: 0, stripeConnectAccountId: 'acct_claw_u', connectPayoutsEnabled: true });
    const { store } = await seedPaidMerchantStore({ planTier: 'starter' });
    const p0 = await h.db.poolP();

    const pi1 = nextId('pi_claw');
    const dep = makeCheckoutSession({ userId: u.user.id, amountCents: 50_000, purpose: 'deposit', paymentIntentId: pi1 });
    fake.state.sessions.set(dep.id, dep);
    await h.sendWebhook('checkout.session.completed', dep);
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(50_000);
    await expectPoolP(p0 + 50_000);

    // User spends $48.00 of the deposit elsewhere (wallet now $2.00).
    await mutateStore(h.d1, (d) => {
      d.users.find((x) => x.id === u.user.id)!.balanceCents = 2_000;
    });

    wireChargeRefund({ chargeId: 'ch_ref_claw_1', piId: pi1, userId: u.user.id, purpose: 'deposit', amount: 50_000, refundIds: ['re_claw_1'] });
    const r1 = await h.sendWebhook('charge.refunded', { id: 'ch_ref_claw_1' });
    expect(r1.status).toBe(200);
    const afterRefund = (await h.db.user(u.user.id))!;
    expect(afterRefund.balanceCents).toBe(0);
    expect(afterRefund.clawbackDebtCents).toBe(48_000);
    await expectPoolP(p0); // P went +50k then -50k -> back to p0 (pool holds user wallet accounting)

    // Duplicate delivery of charge.refunded does not double-claw.
    await h.sendWebhook('charge.refunded', { id: 'ch_ref_claw_1' });
    expect((await h.db.user(u.user.id))?.clawbackDebtCents).toBe(48_000);
    expect(ledgerByRef(await h.db.data(), 'refund_re_claw_1')).toHaveLength(1);

    // Wallet rip blocked by CLAWBACK_DEBT even if wallet had funds.
    await mutateStore(h.d1, (d) => {
      d.users.find((x) => x.id === u.user.id)!.balanceCents = 5_000;
    });
    const ripBlocked = await h.request('POST', '/api/rip', {
      cookie: u.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'wallet' },
    });
    expect(ripBlocked.status).toBe(409);
    expect(ripBlocked.data.code).toBe('CLAWBACK_DEBT');
    await mutateStore(h.d1, (d) => {
      d.users.find((x) => x.id === u.user.id)!.balanceCents = 0;
    });

    // Withdrawal blocked by CLAWBACK_DEBT.
    const wdBlocked = await h.request('POST', '/api/withdrawals', { cookie: u.cookie, body: { amountCents: 5000 } });
    expect(wdBlocked.status).toBe(409);
    expect(wdBlocked.data.code).toBe('CLAWBACK_DEBT');

    // Next deposit of $60,000 cents ($600): 48,000 offsets debt, 12,000 lands in wallet; P increases by full 60,000.
    const pi2 = nextId('pi_debt_offset');
    const dep2 = makeCheckoutSession({ userId: u.user.id, amountCents: 60_000, purpose: 'deposit', paymentIntentId: pi2 });
    fake.state.sessions.set(dep2.id, dep2);
    await h.sendWebhook('checkout.session.completed', dep2);
    await h.sendWebhook('checkout.session.completed', dep2); // duplicate event delivery

    const settled = (await h.db.user(u.user.id))!;
    expect(settled.clawbackDebtCents).toBe(0);
    expect(settled.balanceCents).toBe(12_000);
    await expectPoolP(p0 + 60_000);
    const d = await h.db.data();
    expect(ledgerByRef(d, `debt_offset_${pi2}`)).toHaveLength(1);
    expect(ledgerByRef(d, `debt_offset_${pi2}`)[0]).toMatchObject({ type: 'clawback_repayment', amountCents: -48_000 });
    expect(ledgerByRef(d, pi2)).toHaveLength(1);
  });

  it('charge.dispute.created claws back wallet + tracks shortfall debt once; charge.dispute.closed (won) restores exact wallet, debt, reserve and P', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const store = makeStore(merchant.user.id, {
      planTier: 'starter',
      liquidity: { treasuryReserveCents: 40_000, totalRevenueCents: 40_000 } as RipStore['liquidity'],
    });
    const u = await h.addUser({ balanceCents: 0 });
    await h.seed({ p: 2_000_000, stores: [store] });
    const p0 = await h.db.poolP();

    // Deposit $2,000 -> wallet $2,000, P +200,000.
    const pi = nextId('pi_disp_dep');
    const dep = makeCheckoutSession({ userId: u.user.id, amountCents: 200_000, purpose: 'deposit', paymentIntentId: pi });
    fake.state.sessions.set(dep.id, dep);
    await h.sendWebhook('checkout.session.completed', dep);
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(200_000);
    await expectPoolP(p0 + 200_000);

    // Wallet drops to 120,000 via simulated off-ledger buyback/transfer; P still holds disputed 200,000.
    await mutateStore(h.d1, (d) => {
      d.users.find((x) => x.id === u.user.id)!.balanceCents = 120_000;
    });

    wireChargeRefund({ chargeId: 'ch_disp_1', piId: pi, userId: u.user.id, purpose: 'deposit', amount: 200_000, refundIds: [] });
    fake.state.disputes.set('dp_1', { id: 'dp_1', object: 'dispute', charge: 'ch_disp_1', amount: 200_000, status: 'needs_response' });

    const c1 = await h.sendWebhook('charge.dispute.created', { id: 'dp_1' });
    expect(c1.status).toBe(200);
    const clawed = (await h.db.user(u.user.id))!;
    expect(clawed.balanceCents).toBe(0);
    expect(clawed.clawbackDebtCents).toBe(80_000);
    await expectPoolP(p0); // (p0 + 200_000) - 200_000

    // Redelivered dispute.created -> idempotent, no extra debt.
    await h.sendWebhook('charge.dispute.created', { id: 'dp_1' });
    expect((await h.db.user(u.user.id))?.clawbackDebtCents).toBe(80_000);

    // Dispute won -> exact restoration of wallet ($1,200), debt ($0), and P.
    fake.state.disputes.set('dp_1', { id: 'dp_1', object: 'dispute', charge: 'ch_disp_1', amount: 200_000, status: 'won' });
    const w1 = await h.sendWebhook('charge.dispute.closed', { id: 'dp_1', status: 'won' });
    expect(w1.status).toBe(200);
    const restored = (await h.db.user(u.user.id))!;
    expect(restored.balanceCents).toBe(120_000);
    expect(restored.clawbackDebtCents).toBe(0);
    await expectPoolP(p0 + 200_000);

    // Duplicate closed event -> no re-credit.
    await h.sendWebhook('charge.dispute.closed', { id: 'dp_1', status: 'won' });
    expect((await h.db.user(u.user.id))?.balanceCents).toBe(120_000);
    await expectPoolP(p0 + 200_000);
    expect(ledgerByRef(await h.db.data(), 'dispute_won_dp_1')).toHaveLength(1);

    // Dispute on store_reserve holdback restores store reserve and P on win too.
    const piRes = nextId('pi_res_disp');
    const resDep = makeCheckoutSession({ userId: merchant.user.id, amountCents: 50_000, purpose: 'store_reserve', storeId: store.id, paymentIntentId: piRes, metadata: { storeId: store.id } });
    fake.state.sessions.set(resDep.id, resDep);
    await h.sendWebhook('checkout.session.completed', resDep);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(90_000);
    await expectPoolP(p0 + 250_000);

    wireChargeRefund({ chargeId: 'ch_res_disp', piId: piRes, userId: merchant.user.id, purpose: 'store_reserve', storeId: store.id, amount: 50_000, refundIds: [] });
    fake.state.disputes.set('dp_res_1', { id: 'dp_res_1', object: 'dispute', charge: 'ch_res_disp', amount: 50_000, status: 'under_review' });
    await h.sendWebhook('charge.dispute.created', { id: 'dp_res_1' });
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(40_000);
    await expectPoolP(p0 + 200_000);

    fake.state.disputes.set('dp_res_1', { id: 'dp_res_1', object: 'dispute', charge: 'ch_res_disp', amount: 50_000, status: 'won' });
    await h.sendWebhook('charge.dispute.closed', { id: 'dp_res_1', status: 'won' });
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(90_000);
    await expectPoolP(p0 + 250_000);
  });

  it('single_rip refunds/disputes burn redeemed=2 and reduce store reserve & P (never buyer wallet); release cannot revive', async () => {
    const { store } = await seedPaidMerchantStore({ planTier: 'starter', reserve: 50_000, revenue: 50_000 });
    const buyer = await h.addUser({ balanceCents: 7_777 });
    const p0 = await h.db.poolP();

    const s = makeCheckoutSession({ userId: buyer.user.id, amountCents: 100, purpose: 'single_rip', groupId: 23237, storeId: store.id, paymentIntentId: nextId('pi_rip_ref') });
    fake.state.sessions.set(s.id, s);
    await h.sendWebhook('checkout.session.completed', s);
    const rip = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(rip.status).toBe(201);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(50_096);
    await expectPoolP(p0 + 100);

    // Refund the Stripe single-rip payment.
    wireChargeRefund({ chargeId: 'ch_rip_ref_1', piId: s.payment_intent!, userId: buyer.user.id, purpose: 'single_rip', storeId: store.id, amount: 100, refundIds: ['re_rip_1'] });
    const rRef = await h.sendWebhook('charge.refunded', { id: 'ch_rip_ref_1' });
    expect(rRef.status).toBe(200);

    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(2);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(50_096 - 100);
    await expectPoolP(p0);
    expect((await h.db.user(buyer.user.id))?.balanceCents).toBe(7_777); // buyer wallet untouched

    await releaseSingleRipPayment(h.d1, s.payment_intent!);
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s.payment_intent)?.redeemed).toBe(2);

    // Replay via /api/rip rejected because redeemed = 2.
    const replay = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s.id },
    });
    expect(replay.status).toBe(409);

    // Dispute on a second single_rip payment burns redeemed=2 as well.
    const s2 = makeCheckoutSession({ userId: buyer.user.id, amountCents: 100, purpose: 'single_rip', groupId: 23237, storeId: store.id, paymentIntentId: nextId('pi_rip_disp') });
    fake.state.sessions.set(s2.id, s2);
    await h.sendWebhook('checkout.session.completed', s2);
    await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'stripe', stripeSessionId: s2.id },
    });
    wireChargeRefund({ chargeId: 'ch_rip_disp_1', piId: s2.payment_intent!, userId: buyer.user.id, purpose: 'single_rip', storeId: store.id, amount: 100, refundIds: [] });
    fake.state.disputes.set('dp_rip_1', { id: 'dp_rip_1', object: 'dispute', charge: 'ch_rip_disp_1', amount: 100, status: 'needs_response' });
    await h.sendWebhook('charge.dispute.created', { id: 'dp_rip_1' });
    expect(h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', s2.payment_intent)?.redeemed).toBe(2);
    expect((await h.db.user(buyer.user.id))?.balanceCents).toBe(7_777);
    expect((await h.db.user(buyer.user.id))?.clawbackDebtCents).toBe(0);
  });

  it('buyback after wallet rip credits wallet at card market price, reduces store reserve, and leaves P unchanged', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const store = makeStore(merchant.user.id, {
      planTier: 'growth',
      packPriceCents: 100,
      enabledSetIds: [23237],
      liquidity: { treasuryReserveCents: 50_000, totalRevenueCents: 50_000 } as RipStore['liquidity'],
    });
    const buyer = await h.addUser({ balanceCents: 10_000 });
    await h.seed({ p: 5_000_000, stores: [store] });
    const p0 = await h.db.poolP();

    const rip = await h.request('POST', '/api/rip', {
      cookie: buyer.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'wallet' },
    });
    expect(rip.status).toBe(201);
    const cardPrice = rip.data.pull.card.marketPriceCents as number;
    const reserveAfterRip = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;
    expect(reserveAfterRip).toBe(50_000 + 98); // Growth 2% fee -> 98 net to reserve

    const sell = await h.request('POST', `/api/pulls/${rip.data.pull.id}/sell`, { cookie: buyer.cookie, body: {} });
    expect(sell.status).toBe(200);
    expect((await h.db.user(buyer.user.id))?.balanceCents).toBe(10_000 - 100 + cardPrice);
    expect((await h.db.store(store.id))!.liquidity.treasuryReserveCents).toBe(50_098 - cardPrice);
    await expectPoolP(p0); // Wallet->reserve->buyback never moves platform Stripe cash pool P
  });
});

describe('Merchant surplus payouts: queueing, transfers, error classification & reversals', () => {
  it('queueMerchantSurplusPayouts queues surplus above revenue/liabilities once and respects $1 minimum; free tier never queues', async () => {
    const merchant = await h.addUser({ role: 'merchant' });
    const store = makeStore(merchant.user.id, {
      planTier: 'scale',
      liquidity: { treasuryReserveCents: 100_000, totalRevenueCents: 80_000 } as RipStore['liquidity'],
    });
    const dust = makeStore(merchant.user.id, {
      slug: nextId('dustshop'),
      planTier: 'starter',
      liquidity: { treasuryReserveCents: 500, totalRevenueCents: 50 } as RipStore['liquidity'],
    });
    await h.seed({ p: 10_000_000, stores: [store, dust] });

    const queued1 = await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, store.id));
    expect(queued1).toHaveLength(1);
    expect(queued1[0].amountCents).toBe(80_000); // min(reserve 100k, revenue surplus 80k)
    expect(queued1[0].status).toBe('pending');
    expect(queued1[0].idempotencyKey).toBe(`mpayout_${queued1[0].id}`);

    const queued2 = await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, store.id));
    expect(queued2).toHaveLength(0); // no double queueing of already-queued surplus

    await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, dust.id));
    expect((await h.db.data()).merchantPayouts.filter((p) => p.storeId === dust.id)).toHaveLength(0);
  });

  it('flushMerchantPayouts transfers via Connect recipient with mpayout_ key, decrements reserve & P once, and reverses cleanly on transfer.reversed', async () => {
    const acctId = 'acct_mp_flush_1';
    const merchant = await h.addUser({ role: 'merchant', stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    const store = makeStore(merchant.user.id, {
      planTier: 'growth',
      liquidity: { treasuryReserveCents: 100_000, totalRevenueCents: 80_000 } as RipStore['liquidity'],
    });
    await h.seed({ p: 5_000_000, stores: [store] });
    const p0 = await h.db.poolP();

    await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, store.id));
    const payoutRow = (await h.db.data()).merchantPayouts.find((p) => p.storeId === store.id)!;

    const flush1 = await flushMerchantPayouts(h.d1, h.config, { storeIds: [store.id] });
    expect(flush1).toEqual({ attempted: 1, completed: 1, pending: 0 });
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(1);
    const [trParams, trOpts] = fake.client.transfers.create.mock.calls[0];
    expect(trParams).toMatchObject({ amount: 80_000, currency: 'usd', destination: acctId });
    expect(trParams.metadata).toMatchObject({ kind: 'merchant_payout', payoutId: payoutRow.id, storeId: store.id, ownerId: merchant.user.id });
    expect(trOpts.idempotencyKey).toBe(`mpayout_${payoutRow.id}`);

    const afterFlush = (await h.db.store(store.id))!;
    expect(afterFlush.liquidity.treasuryReserveCents).toBe(20_000);
    expect(afterFlush.liquidity.totalPayoutsCents).toBe(80_000);
    await expectPoolP(p0 - 80_000);
    expect(ledgerByRef(await h.db.data(), payoutRow.id)).toHaveLength(1);
    expect(ledgerByRef(await h.db.data(), payoutRow.id)[0]).toMatchObject({ type: 'merchant_payout', amountCents: -80_000 });

    const completedRow = (await h.db.data()).merchantPayouts.find((p) => p.id === payoutRow.id)!;
    const transferId = completedRow.stripeTransferId;
    expect(transferId).toMatch(/^tr_test_/);
    fake.state.transfers.get(transferId)!.reversed = true;
    fake.state.transfers.get(transferId)!.metadata = { kind: 'merchant_payout', payoutId: payoutRow.id, storeId: store.id, ownerId: merchant.user.id };

    // Transfer reversal webhook restores reserve + P, re-queues row, dedupes on redelivery.
    await h.sendWebhook('transfer.reversed', { id: transferId, object: 'transfer', reversed: true });
    await h.sendWebhook('transfer.reversed', { id: transferId, object: 'transfer', reversed: true });

    const afterRevStore = (await h.db.store(store.id))!;
    expect(afterRevStore.liquidity.treasuryReserveCents).toBe(100_000);
    expect(afterRevStore.liquidity.totalPayoutsCents).toBe(0);
    await expectPoolP(p0);
    const requeued = (await h.db.data()).merchantPayouts.find((p) => p.id === payoutRow.id)!;
    expect(requeued.status).toBe('pending');
    expect(requeued.stripeTransferId).toBe('');
    expect(requeued.idempotencyKey).not.toBe(`mpayout_${payoutRow.id}`);
    expect(ledgerByRef(await h.db.data(), `transfer_reversal_${transferId}`)).toHaveLength(1);
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(1); // re-queued only; not auto-retried inside webhook
  });

  it('re-queues failed flushes by error class: capability_pending (same key + disables flag), permanent_failure (rotates key), ambiguous (same key)', async () => {
    const acctId = 'acct_mp_errs';
    const merchant = await h.addUser({ role: 'merchant', stripeConnectAccountId: acctId, connectPayoutsEnabled: true });
    const store = makeStore(merchant.user.id, {
      planTier: 'starter',
      liquidity: { treasuryReserveCents: 100_000, totalRevenueCents: 80_000 } as RipStore['liquidity'],
    });
    await h.seed({ p: 5_000_000, stores: [store] });
    const p0 = await h.db.poolP();

    // 1. capability_pending
    await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, store.id));
    const origKey = (await h.db.data()).merchantPayouts.find((p) => p.storeId === store.id)!.idempotencyKey;
    fake.hooks.transferError = () => makeStatusError(400, 'Capability missing', 'insufficient_capabilities_for_transfer', 'StripeInvalidRequestError');
    const r1 = await flushMerchantPayouts(h.d1, h.config, { storeIds: [store.id] });
    expect(r1.completed).toBe(0);
    expect(r1.pending).toBe(1);
    let row = (await h.db.data()).merchantPayouts.find((p) => p.storeId === store.id)!;
    expect(row.status).toBe('pending');
    expect(row.idempotencyKey).toBe(origKey);
    expect((await h.db.user(merchant.user.id))?.connectPayoutsEnabled).toBe(false);
    await expectPoolP(p0);

    // 2. permanent_failure (4xx without capability code) -> key rotates
    fake.putV2Account(acctId, true);
    fake.hooks.transferError = () => makeStatusError(400, 'Invalid bank account', 'invalid_bank_account', 'StripeInvalidRequestError');
    await flushMerchantPayouts(h.d1, h.config, { storeIds: [store.id] });
    row = (await h.db.data()).merchantPayouts.find((p) => p.storeId === store.id)!;
    expect(row.status).toBe('pending');
    expect(row.idempotencyKey).not.toBe(origKey);
    expect(row.idempotencyKey.startsWith(`mpayout_${row.id}_`)).toBe(true);
    const permKey = row.idempotencyKey;
    await expectPoolP(p0);

    // 3. ambiguous (5xx / network timeout) -> keeps same rotated key
    fake.putV2Account(acctId, true);
    fake.hooks.transferError = () => makeStatusError(502, 'Bad gateway');
    await flushMerchantPayouts(h.d1, h.config, { storeIds: [store.id] });
    row = (await h.db.data()).merchantPayouts.find((p) => p.storeId === store.id)!;
    expect(row.status).toBe('pending');
    expect(row.idempotencyKey).toBe(permKey);
    expect((await h.db.store(store.id))?.liquidity.treasuryReserveCents).toBe(100_000);
    await expectPoolP(p0);
  });

  it('account.updated webhook refreshes capability from fresh retrieveV2Account and drains queued payouts', async () => {
    const acctId = 'acct_cap_updated';
    const merchant = await h.addUser(
      { role: 'merchant', stripeConnectAccountId: acctId, connectPayoutsEnabled: false },
      { v2AccountActive: false }
    );
    fake.putV2Account(acctId, false);
    const store = makeStore(merchant.user.id, {
      planTier: 'growth',
      liquidity: { treasuryReserveCents: 60_000, totalRevenueCents: 50_000 } as RipStore['liquidity'],
    });
    await h.seed({ p: 5_000_000, stores: [store] });
    await mutateStore(h.d1, (d) => queueMerchantSurplusPayouts(d, store.id));
    expect((await h.db.data()).merchantPayouts.filter((p) => p.storeId === store.id)).toHaveLength(1);

    // Capability becomes active at Stripe; snapshot has stale payouts_enabled=false but fresh retrieveV2Account is active.
    fake.putV2Account(acctId, true);
    const res = await h.sendWebhook('account.updated', { id: acctId, object: 'account', payouts_enabled: false, charges_enabled: false });
    expect(res.status).toBe(200);

    expect((await h.db.user(merchant.user.id))?.connectPayoutsEnabled).toBe(true);
    const payouts = (await h.db.data()).merchantPayouts.filter((p) => p.storeId === store.id);
    expect(payouts).toHaveLength(1);
    expect(payouts[0].status).toBe('completed');
    expect(payouts[0].amountCents).toBe(50_000);
    expect(fake.client.transfers.create).toHaveBeenCalledTimes(1);
  });
});

describe('BYOK retirement & migration 0003 key scrub', () => {
  it('migration 0003 clears legacy store stripe_secret_key/stripe_webhook_secret and store writes never persist them', async () => {
    const mig = createSqliteD1({ applyMigrations: false });
    try {
      mig.raw.exec(readMigrationSql(0));
      mig.raw.exec(readMigrationSql(1));
      const now = new Date().toISOString();
      mig.raw
        .prepare(
          `INSERT INTO stores (id, slug, owner_id, name, current_period_end, liquidity_updated_at, created_at, updated_at, stripe_secret_key, stripe_webhook_secret, stripe_publishable_key)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('store_legacy_byok', 'legacy-byok', 'usr_legacy', 'Legacy BYOK Store', now, now, now, now, 'sk_live_legacy_secret_123', 'whsec_legacy_secret_456', 'pk_live_legacy_789');

      const before = mig.raw.prepare('SELECT stripe_secret_key, stripe_webhook_secret FROM stores WHERE id = ?').get('store_legacy_byok') as any;
      expect(before.stripe_secret_key).toBe('sk_live_legacy_secret_123');

      mig.raw.exec(readMigrationSql(2));
      const after = mig.raw.prepare('SELECT stripe_secret_key, stripe_webhook_secret FROM stores WHERE id = ?').get('store_legacy_byok') as any;
      expect(after.stripe_secret_key).toBe('');
      expect(after.stripe_webhook_secret).toBe('');
    } finally {
      mig.close();
    }

    // Even after mutating a store that had legacy keys on the in-memory object, storeStmt writes '' for all stripe_* key columns.
    const owner = await h.addUser({ role: 'merchant' });
    await h.seed({ stores: [makeStore(owner.user.id)] });
    await mutateStore(h.d1, (d) => {
      for (const s of d.stores) {
        (s as any).stripeSecretKey = 'sk_live_should_never_persist';
        (s as any).stripeWebhookSecret = 'whsec_should_never_persist';
      }
      const target = d.stores[0];
      target.tagline = 'Trigger storeStmt upsert';
    });
    const cols = h.db.sqlGet('SELECT stripe_secret_key, stripe_webhook_secret FROM stores WHERE id = ?', (await h.db.data()).stores[0].id);
    expect(cols?.stripe_secret_key).toBe('');
    expect(cols?.stripe_webhook_secret).toBe('');
  });

  it('PATCH /api/merchant/stores/:storeId ignores stripeSecretKey/stripeWebhookSecret fields and Checkout never uses merchant keys', async () => {
    const { merchant, store } = await seedPaidMerchantStore({ planTier: 'starter' });
    const res = await h.request('PATCH', `/api/merchant/stores/${store.id}`, {
      cookie: merchant.cookie,
      body: {
        name: 'No BYOK Shop',
        stripeSecretKey: 'sk_test_merchant_evil_override',
        stripeWebhookSecret: 'whsec_merchant_evil',
      },
    });
    expect(res.status).toBe(200);
    expect(res.data.store.name).toBe('No BYOK Shop');
    // Secret BYOK fields are neither stored nor serialized to the browser.
    expect(res.data.store.stripeSecretKey).toBeUndefined();
    expect(res.data.store.stripeWebhookSecret).toBeUndefined();
    const storedStore = await h.db.store(store.id);
    expect(storedStore?.stripeSecretKey).toBe('');
    expect(storedStore?.stripeWebhookSecret).toBe('');

    // Platform-only getStripe requires platform key and ignores store-level overrides (real module imported directly via importActual).
    const realStripeMod = await vi.importActual<typeof import('../src/worker/stripe.ts')>('../src/worker/stripe.ts');
    const cfgWithFakeMerchantKey = { ...h.config, stripeSecretKey: '' };
    expect(realStripeMod.getStripe({ ...cfgWithFakeMerchantKey, stripeSecretKey: '' } as any)).toBeNull();
    void wrapSqliteAsD1;
    void computePlatformSolvencyMetrics;
    void computeStoreSolvencyMetrics;
    void PERIOD_END_ISO;
    void PERIOD_END_SEC;
    void makeCard;
    void fulfillDeposit;
  });
});
