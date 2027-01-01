import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildStripeModuleMocks,
  createHarness,
  fake,
  makeCard,
  makeStore,
  nextId,
  tcgpState,
  type Harness,
} from './helpers/stripe-fakes.ts';
import {
  computeSetSolvencyMetrics,
  computeStoreSolvencyMetrics,
  mutateStore,
} from '../src/worker/db.ts';
import {
  evaluateFreePlayShowcaseOdds,
  evaluateSetOddsAndSolvency,
} from '../src/worker/solvency.ts';
import { freePlayStoreReserveShareCents } from '../src/worker/free-play.ts';
import type { PokemonCard, RipStore } from '../src/worker/types.ts';
import worker from '../src/worker/index.ts';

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
      set: {
        groupId,
        categoryId: 3,
        game: 'pokemon',
        gameLabel: 'Pokémon',
        name: `Test Set ${groupId}`,
        abbreviation: 'TST',
        publishedOn: '2024-01-01',
        series: 'Test',
        cardCount: fakes.tcgpState.cards.length,
        source: 'curated_vault',
      },
      cards: fakes.tcgpState.cards.map((c) => ({ ...c, groupId })),
      source: 'curated_vault',
    })),
    listPokemonSets: vi.fn(async () => [
      {
        groupId: 23237,
        categoryId: 3,
        game: 'pokemon',
        gameLabel: 'Pokémon',
        name: 'Scarlet & Violet: 151',
        abbreviation: 'MEW',
        publishedOn: '2023-09-22',
        series: 'Scarlet & Violet',
        cardCount: 207,
        source: 'curated_vault',
      },
    ]),
  };
});

let h: Harness;

function resetPoolCards(): PokemonCard[] {
  const cards: PokemonCard[] = [];
  for (let i = 0; i < 12; i++) {
    cards.push(
      makeCard({
        productId: 1000 + i,
        marketPriceCents: 50,
        lowPriceCents: 45,
        midPriceCents: 50,
        rarityTier: 'common',
        rarityLabel: 'Common',
        inStock: true,
      })
    );
  }
  for (let i = 0; i < 8; i++) {
    cards.push(
      makeCard({
        productId: 2000 + i,
        marketPriceCents: 500,
        lowPriceCents: 450,
        midPriceCents: 500,
        rarityTier: 'holo',
        rarityLabel: 'Holo Rare',
        inStock: true,
      })
    );
  }
  for (let i = 0; i < 4; i++) {
    cards.push(
      makeCard({
        productId: 3000 + i,
        marketPriceCents: 2500,
        lowPriceCents: 2400,
        midPriceCents: 2500,
        rarityTier: 'secret',
        rarityLabel: 'Secret Rare',
        inStock: true,
      })
    );
  }
  cards.push(
    makeCard({
      productId: 4000,
      marketPriceCents: 12_000,
      lowPriceCents: 11_000,
      midPriceCents: 12_000,
      rarityTier: 'grail',
      rarityLabel: 'Chase Grail',
      inStock: true,
    })
  );
  // Ineligible cards: out of stock grail and zero-price card.
  cards.push(
    makeCard({
      productId: 5000,
      marketPriceCents: 50_000,
      rarityTier: 'grail',
      inStock: false,
    })
  );
  cards.push(
    makeCard({
      productId: 5001,
      marketPriceCents: 0,
      rarityTier: 'common',
      inStock: true,
    })
  );
  return cards;
}

beforeEach(async () => {
  fake.reset();
  tcgpState.cards = resetPoolCards();
  h = createHarness(worker.fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  h.close();
  vi.restoreAllMocks();
});

async function setupStore(overrides: Partial<RipStore> = {}, opts: { poolP?: number } = {}) {
  const merchant = await h.addUser({ role: 'merchant' });
  const store = makeStore(merchant.user.id, {
    slug: 'free-play-shop',
    packPriceCents: 100,
    enabledSetIds: [23237],
    status: 'live',
    subscriptionStatus: 'active',
    planTier: 'starter',
    ...overrides,
  });
  await h.seed({ p: opts.poolP ?? 10_000_000, stores: [store], withFlagship: true });
  return { merchant, store };
}

async function ripFree(cookie: string, storeSlug = 'free-play-shop', groupId = 23237) {
  const res = await h.request('POST', '/api/rip', {
    cookie,
    body: { groupId, storeSlug, paymentSource: 'free_play' },
  });
  expect(res.status).toBe(201);
  return res.data.pull as import('../src/worker/types.ts').PullRecord;
}

function simulatePaidSession(sessionId: string, piId = nextId('pi'), chId = nextId('ch')) {
  const existing = fake.state.sessions.get(sessionId);
  if (!existing) throw new Error(`Missing fake session ${sessionId}`);
  const metadata = { ...(existing.metadata || {}) };
  const updated = {
    ...existing,
    status: 'complete',
    payment_status: 'paid',
    payment_intent: piId,
    metadata,
  };
  fake.state.sessions.set(sessionId, updated);
  const amount = existing.amount_total;
  fake.state.paymentIntents.set(piId, {
    id: piId,
    object: 'payment_intent',
    amount,
    currency: 'usd',
    status: 'succeeded',
    metadata,
  });
  fake.state.charges.set(chId, {
    id: chId,
    object: 'charge',
    amount,
    currency: 'usd',
    status: 'succeeded',
    paid: true,
    refunded: false,
    payment_intent: piId,
    metadata,
  });
  return { session: updated, piId, chId };
}

async function sendCheckoutCompletedWebhook(sessionId: string, opts: { id?: string } = {}) {
  const session = fake.state.sessions.get(sessionId);
  if (!session) throw new Error(`Session ${sessionId} missing from fake state`);
  return h.sendWebhook('checkout.session.completed', session, opts);
}

async function createStripeClaimCheckout(cookie: string, pullId: string, storeSlug?: string, extra: Record<string, unknown> = {}) {
  const res = await h.request('POST', '/api/stripe/checkout', {
    cookie,
    body: { purpose: 'free_play_claim', pullId, storeSlug, ...extra },
  });
  expect(res.status).toBe(200);
  expect(res.data.mode).toBe('live_stripe');
  return res.data as { sessionId: string; checkoutUrl: string; amountCents: number; pullId: string };
}

describe('Free Play showcase math & public odds separation', () => {
  it('boosts EV and chase card probabilities over paid packs using real prices and excludes non-in-stock/zero-price cards', async () => {
    await setupStore();
    const cards = tcgpState.cards;
    const paid = evaluateSetOddsAndSolvency(cards, 10_000, 78);
    const showcase = evaluateFreePlayShowcaseOdds(cards);

    expect(showcase.expectedValueCents).toBeGreaterThan(paid.expectedValueCents * 2);
    expect(showcase.eligibleCards.every((c) => c.inStock && c.marketPriceCents > 0)).toBe(true);
    expect(showcase.cardOdds[5000]).toBe(0); // out of stock
    expect(showcase.cardOdds[5001]).toBe(0); // zero price

    const sumExact = showcase.exactProbs.reduce((a, b) => a + b, 0);
    expect(sumExact).toBeCloseTo(1, 8);
    const sumRounded = Object.values(showcase.cardOdds).reduce((a, b) => a + b, 0);
    expect(sumRounded).toBeCloseTo(1, 3);
    const sumTier = showcase.tierOdds.reduce((sum, r) => sum + r.probability, 0);
    expect(sumTier).toBeCloseTo(1, 3);

    // High-value grail drawn far more often in Free Play showcase than a $0.50 common.
    expect(showcase.cardOdds[4000]).toBeGreaterThan(showcase.cardOdds[1000] * 10);
    // Displayed card prices themselves are never inflated.
    expect(cards.find((c) => c.productId === 4000)!.marketPriceCents).toBe(12_000);
  });

  it('GET /api/sets/:groupId/cards returns Free Play odds separately and never alters paid pack odds', async () => {
    const { store } = await setupStore();
    const res = await h.request('GET', `/api/sets/23237/cards?storeSlug=${store.slug}`);
    expect(res.status).toBe(200);
    const cards = tcgpState.cards.map((c) => ({ ...c }));
    const snapshot = await h.db.data();
    const storeMetrics = computeStoreSolvencyMetrics(snapshot, store.id);
    const setMetrics = computeSetSolvencyMetrics(snapshot, 23237, store.id);
    const expectedPaid = evaluateSetOddsAndSolvency(
      cards,
      setMetrics.effectiveMaxPayoutCents,
      storeMetrics.targetMaxEvCents
    );
    expect(res.data.expectedValueCents).toBe(expectedPaid.expectedValueCents);
    expect(res.data.freePlay.expectedValueCents).toBeGreaterThan(res.data.expectedValueCents);
    expect(res.data.freePlay.eligibleCount).toBe(25);
    expect(res.data.freePlay.boostExponent).toBe(1.5);
    expect(res.data.freePlay.cardOdds['4000']).toBeCloseTo(
      evaluateFreePlayShowcaseOdds(cards).cardOdds[4000],
      5
    );
  });
});

describe('Free Play $0 rip invariants', () => {
  it('costs $0, locks market claim price, leaves wallet/pool/store reserve/revenue/liability untouched, and is not public until claimed', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector', balanceCents: 0 });
    const before = await h.db.data();
    const beforeMetrics = computeSetSolvencyMetrics(before, 23237, store.id);

    const pull = await ripFree(collector.cookie, store.slug);

    expect(pull.pullKind).toBe('free_play');
    expect(pull.paymentSource).toBe('free_play');
    expect(pull.packCostCents).toBe(0);
    expect(pull.status).toBe('unclaimed');
    expect(pull.claimPriceCents).toBe(Math.round(pull.card.marketPriceCents * 1.25));
    expect(pull.card.marketPriceCents).toBeGreaterThan(0);
    expect(pull.card.inStock).toBe(true);

    const after = await h.db.data();
    expect(after.users.find((u) => u.id === collector.user.id)!.balanceCents).toBe(0);
    expect(after.liquidity.treasuryReserveCents).toBe(10_000_000);
    const afterStore = after.stores.find((s) => s.id === store.id)!;
    expect(afterStore.liquidity.treasuryReserveCents).toBe(store.liquidity.treasuryReserveCents);
    expect(afterStore.liquidity.totalRevenueCents).toBe(store.liquidity.totalRevenueCents);
    const afterMetrics = computeSetSolvencyMetrics(after, 23237, store.id);
    expect(afterMetrics.totalRips).toBe(beforeMetrics.totalRips);
    expect(afterMetrics.unredeemedVaultCents).toBe(beforeMetrics.unredeemedVaultCents);
    expect(computeStoreSolvencyMetrics(after, store.id).unredeemedVaultLiabilityCents).toBe(
      computeStoreSolvencyMetrics(before, store.id).unredeemedVaultLiabilityCents
    );
    expect(afterMetrics.collectedRevenueCents).toBe(beforeMetrics.collectedRevenueCents);
    expect(after.ledger.length).toBe(before.ledger.length);

    // Unclaimed free pulls never show in public community highlights.
    const feed = await h.request('GET', `/api/recent-pulls?storeSlug=${store.slug}`);
    expect(feed.data.pulls.some((p: any) => p.id === pull.id)).toBe(false);
  });

  it('rejects sell-back, shipping, and claims by other users while unclaimed', async () => {
    const { store } = await setupStore();
    const owner = await h.addUser({ role: 'collector', balanceCents: 100_000 });
    const stranger = await h.addUser({ role: 'collector', balanceCents: 100_000 });
    const pull = await ripFree(owner.cookie, store.slug);

    const sell = await h.request('POST', `/api/pulls/${pull.id}/sell`, { cookie: owner.cookie });
    expect(sell.status).toBe(409);
    expect(sell.data.error?.code || sell.data.code).toBe('FREE_PLAY_NO_BUYBACK');

    const ship = await h.request('POST', `/api/pulls/${pull.id}/ship`, { cookie: owner.cookie, body: {} });
    expect(ship.status).toBe(409);

    const otherClaim = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: stranger.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(otherClaim.status).toBe(403);
  });

  it('returns 409 FREE_PLAY_POOL_EMPTY when no in-stock priced cards exist', async () => {
    const { store } = await setupStore();
    tcgpState.cards = tcgpState.cards.map((c) => ({ ...c, inStock: false }));
    const collector = await h.addUser({ role: 'collector' });
    const res = await h.request('POST', '/api/rip', {
      cookie: collector.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'free_play' },
    });
    expect(res.status).toBe(409);
    expect(res.data.error?.code || res.data.code).toBe('FREE_PLAY_POOL_EMPTY');
  });
});

describe('Free Play wallet claims & anti-arbitrage buyback rule', () => {
  it('claims via wallet at exact locked price, credits reserves once, and blocks double claim or buyback', async () => {
    const { store } = await setupStore();
    const claimShare = (cents: number) => freePlayStoreReserveShareCents('starter', cents);
    const collector = await h.addUser({ role: 'collector', balanceCents: 50_000 });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;
    expect(claimCents).toBeGreaterThan(0);

    // Simulate TCGplayer market price moving after pull: claim must stay locked at pull-time price.
    await mutateStore(h.d1, (d) => {
      // Keep store snapshot unchanged; price change happens in external TCGplayer feed below.
    });
    tcgpState.cards = tcgpState.cards.map((c) =>
      c.productId === pull.card.productId ? { ...c, marketPriceCents: c.marketPriceCents * 5 } : c
    );

    const poolPBefore = await h.db.poolP();
    const storeBefore = (await h.db.store(store.id))!;
    const userBefore = (await h.db.user(collector.user.id))!;

    const res = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: collector.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(res.status).toBe(200);
    expect(res.data.pull.status).toBe('vaulted');
    expect(res.data.pull.paymentSource).toBe('wallet');
    expect(res.data.pull.claimedAt).toBeTruthy();
    expect(res.data.user.balanceCents).toBe(userBefore.balanceCents - claimCents);

    // Pool P cash does not increase on wallet claims (cash was already deposited earlier).
    expect(await h.db.poolP()).toBe(poolPBefore);
    const storeAfter = (await h.db.store(store.id))!;
    expect(storeAfter.liquidity.treasuryReserveCents).toBe(
      storeBefore.liquidity.treasuryReserveCents + claimShare(claimCents)
    );
    expect(storeAfter.liquidity.totalRevenueCents).toBe(
      storeBefore.liquidity.totalRevenueCents + claimCents
    );
    const metrics = computeSetSolvencyMetrics(await h.db.data(), 23237, store.id);
    expect(metrics.totalRips).toBe(0); // Free Play claims do not count as paid pack rips
    expect(metrics.collectedRevenueCents).toBe(claimCents);

    // Claimed Free Play cards appear in public feed tagged with pullKind.
    const feed = await h.request('GET', `/api/recent-pulls?storeSlug=${store.slug}`);
    const highlight = feed.data.pulls.find((p: any) => p.id === pull.id);
    expect(highlight).toBeTruthy();
    expect(highlight.pullKind).toBe('free_play');

    // Never eligible for buyback even after claiming (prevents card->wallet cash-out arbitrage).
    const sell = await h.request('POST', `/api/pulls/${pull.id}/sell`, { cookie: collector.cookie });
    expect(sell.status).toBe(409);
    expect(sell.data.error?.code || sell.data.code).toBe('FREE_PLAY_NO_BUYBACK');

    // Second wallet claim never double-charges wallet.
    const walletMid = (await h.db.user(collector.user.id))!.balanceCents;
    const second = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: collector.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(second.status).toBe(200);
    expect(second.data.duplicate).toBe(true);
    expect((await h.db.user(collector.user.id))!.balanceCents).toBe(walletMid);
  });

  it('rejects wallet claim on insufficient balance (402) or clawback debt (409)', async () => {
    const { store } = await setupStore();
    const poor = await h.addUser({ role: 'collector', balanceCents: 0 });
    const pull = await ripFree(poor.cookie, store.slug);

    const insufficient = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: poor.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(insufficient.status).toBe(402);
    const stillUnclaimed = await h.db.data();
    expect(stillUnclaimed.pulls.find((p) => p.id === pull.id)!.status).toBe('unclaimed');

    await mutateStore(h.d1, (d) => {
      const u = d.users.find((x) => x.id === poor.user.id)!;
      u.balanceCents = 50_000;
      u.clawbackDebtCents = 500;
    });
    const debt = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: poor.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(debt.status).toBe(409);
  });

  it('keeps paid pack buyback and free vault-keeping unchanged (paid /vault works with empty body)', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector', balanceCents: 5_000 });
    const rip = await h.request('POST', '/api/rip', {
      cookie: collector.cookie,
      body: { groupId: 23237, storeSlug: store.slug, paymentSource: 'wallet' },
    });
    expect(rip.status).toBe(201);
    const paidPull = rip.data.pull;
    expect(paidPull.pullKind).toBe('paid');

    // Paid /vault with no JSON body still works.
    const keep = await h.request('POST', `/api/pulls/${paidPull.id}/vault`, {
      cookie: collector.cookie,
    });
    expect(keep.status).toBe(200);
    expect(keep.data.pull.status).toBe('vaulted');

    const sell = await h.request('POST', `/api/pulls/${paidPull.id}/sell`, { cookie: collector.cookie });
    expect(sell.status).toBe(200);
  });
});

describe('Free Play Stripe Checkout claims, idempotency, refunds & disputes', () => {
  it('derives checkout amount server-side from locked claimPriceCents (ignores client amountCents), allows paused storefront, and rejects < $0.50 for Stripe', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector' });
    const stranger = await h.addUser({ role: 'collector' });
    const strangerPull = await ripFree(stranger.cookie, store.slug);

    // Someone else's pull cannot be used to start claim checkout.
    const otherCheckout = await h.request('POST', '/api/stripe/checkout', {
      cookie: collector.cookie,
      body: { purpose: 'free_play_claim', pullId: strangerPull.id },
    });
    // IDOR hardening: do not leak existence of another user's pull.
    expect(otherCheckout.status).toBe(404);

    const pull = await ripFree(collector.cookie, store.slug);
    // Pausing the storefront after the pull must not strand a paid claim (card can still be claimed).
    await mutateStore(h.d1, (d) => {
      d.stores.find((s) => s.id === store.id)!.status = 'paused';
    });

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, undefined, {
      amountCents: 500_000, // malicious client amount ignored
    });
    expect(checkout.amountCents).toBe(pull.claimPriceCents);
    expect(pull.claimPriceCents).toBe(Math.round(pull.card.marketPriceCents * 1.25));
    const session = fake.state.sessions.get(checkout.sessionId);
    expect(session.amount_total).toBe(pull.claimPriceCents);
    expect(session.metadata.purpose).toBe('free_play_claim');
    expect(session.metadata.pullId).toBe(pull.id);
    expect(session.success_url).toContain(`pullId=${encodeURIComponent(pull.id)}`);
    expect(session.success_url).toContain('stripe_session_id={CHECKOUT_SESSION_ID}');

    // Below $0.50 rejected for Stripe with clear code.
    await mutateStore(h.d1, (d) => {
      const p = d.pulls.find((x) => x.id === pull.id)!;
      p.claimPriceCents = 40;
    });
    const belowMin = await h.request('POST', '/api/stripe/checkout', {
      cookie: collector.cookie,
      body: { purpose: 'free_play_claim', pullId: pull.id },
    });
    expect(belowMin.status).toBe(400);
    expect(belowMin.data.error?.code || belowMin.data.code).toBe('CLAIM_BELOW_STRIPE_MINIMUM');
  });

  it('fulfills via webhook even when browser never returns, and browser confirm afterwards is idempotent (no double reserve credit)', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector' });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;

    const poolBefore = await h.db.poolP();
    const storeReserveBefore = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;
    const share = freePlayStoreReserveShareCents('starter', claimCents);

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { chId } = simulatePaidSession(checkout.sessionId, nextId('pi_claim'), nextId('ch_claim'));
    const piId = fake.state.sessions.get(checkout.sessionId).payment_intent as string;

    const webhookRes = await sendCheckoutCompletedWebhook(checkout.sessionId);
    expect(webhookRes.status).toBe(200);

    let data = await h.db.data();
    let pulled = data.pulls.find((p) => p.id === pull.id)!;
    expect(pulled.status).toBe('vaulted');
    expect(pulled.paymentSource).toBe('stripe');
    expect(pulled.stripePaymentId).toBe(piId);
    expect(data.liquidity.treasuryReserveCents).toBe(poolBefore + claimCents);
    expect(data.stores.find((s) => s.id === store.id)!.liquidity.treasuryReserveCents).toBe(
      storeReserveBefore + share
    );
    expect(
      h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', piId)?.redeemed
    ).toBe(1);

    // Browser returns from Stripe Checkout afterwards and confirms via /vault.
    const confirm = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: collector.cookie,
      body: { paymentSource: 'stripe', stripeSessionId: checkout.sessionId },
    });
    expect(confirm.status).toBe(200);
    expect(confirm.data.pull.status).toBe('vaulted');

    // Duplicate webhook delivery also stays idempotent.
    await sendCheckoutCompletedWebhook(checkout.sessionId, { id: nextId('evt_dup') });

    data = await h.db.data();
    expect(data.liquidity.treasuryReserveCents).toBe(poolBefore + claimCents);
    expect(data.stores.find((s) => s.id === store.id)!.liquidity.treasuryReserveCents).toBe(
      storeReserveBefore + share
    );
    expect(
      data.ledger.filter((l) => l.type === 'free_play_claim' && l.referenceId === `claim_${piId}`)
    ).toHaveLength(1);
    void chId;
  });

  it('browser-first confirm works via verifyPaymentSession and later webhook is a no-op', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector' });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;
    const poolBefore = await h.db.poolP();

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId } = simulatePaidSession(checkout.sessionId, nextId('pi_browser'));

    const confirm = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: collector.cookie,
      body: { paymentSource: 'stripe', stripeSessionId: checkout.sessionId },
    });
    expect(confirm.status).toBe(200);
    expect(confirm.data.pull.status).toBe('vaulted');
    expect(confirm.data.pull.stripePaymentId).toBe(piId);
    expect(await h.db.poolP()).toBe(poolBefore + claimCents);

    const wh = await sendCheckoutCompletedWebhook(checkout.sessionId);
    expect(wh.status).toBe(200);
    expect(await h.db.poolP()).toBe(poolBefore + claimCents);
  });

  it('auto-refunds an unclaimable Stripe payment (already claimed via wallet), never credits reserves, and its refund webhook does not deduct reserves', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector', balanceCents: 50_000 });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId, chId } = simulatePaidSession(checkout.sessionId);

    // Wallet claim wins the race before Stripe webhook arrives.
    const walletClaim = await h.request('POST', `/api/pulls/${pull.id}/vault`, {
      cookie: collector.cookie,
      body: { paymentSource: 'wallet' },
    });
    expect(walletClaim.status).toBe(200);
    expect(walletClaim.data.pull.paymentSource).toBe('wallet');

    const poolAfterWallet = await h.db.poolP();
    const storeAfterWallet = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;

    // Now Stripe webhook arrives for the duplicate claim payment.
    const wh = await sendCheckoutCompletedWebhook(checkout.sessionId);
    expect(wh.status).toBe(200);

    expect(fake.client.refunds.create).toHaveBeenCalledTimes(1);
    expect(fake.state.refunds).toHaveLength(1);
    expect(fake.state.refunds[0].payment_intent).toBe(piId);
    expect(fake.state.refunds[0].metadata.reasonTag).toBe('free_play_claim_unclaimable');
    expect(
      h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', piId)?.redeemed
    ).toBe(3);

    expect(await h.db.poolP()).toBe(poolAfterWallet);
    expect((await h.db.store(store.id))!.liquidity.treasuryReserveCents).toBe(storeAfterWallet);

    // Stripe fires charge.refunded for that auto-refund: must NOT touch reserves or wallet.
    const refundWh = await h.sendWebhook('charge.refunded', { id: chId });
    expect(refundWh.status).toBe(200);
    expect(await h.db.poolP()).toBe(poolAfterWallet);
    expect((await h.db.store(store.id))!.liquidity.treasuryReserveCents).toBe(storeAfterWallet);
    expect((await h.db.user(collector.user.id))!.clawbackDebtCents || 0).toBe(0);

    // Replay webhook for the old checkout session: still never double-refunds or revives pull.
    await sendCheckoutCompletedWebhook(checkout.sessionId, { id: nextId('evt_replay') });
    expect(fake.client.refunds.create).toHaveBeenCalledTimes(1);
    const finalPull = (await h.db.data()).pulls.find((p) => p.id === pull.id)!;
    expect(finalPull.status).toBe('vaulted');
    expect(finalPull.paymentSource).toBe('wallet');

    // A dispute raised on an unapplied auto-refunded claim that is later WON must never mint pool cash.
    const disputeId = nextId('dp_unapplied');
    fake.state.disputes.set(disputeId, {
      id: disputeId,
      object: 'dispute',
      charge: chId,
      payment_intent: piId,
      amount: claimCents,
      status: 'needs_response',
      metadata: {},
    });
    await h.sendWebhook('charge.dispute.created', { id: disputeId });
    expect(await h.db.poolP()).toBe(poolAfterWallet);
    fake.state.disputes.set(disputeId, { ...fake.state.disputes.get(disputeId), status: 'won' });
    await h.sendWebhook('charge.dispute.closed', { id: disputeId });
    expect(await h.db.poolP()).toBe(poolAfterWallet);
  });

  it('auto-refunds Stripe claim if pull was already claimed via Stripe under a different payment intent', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector' });
    const pull = await ripFree(collector.cookie, store.slug);

    const first = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId: pi1 } = simulatePaidSession(first.sessionId);
    await sendCheckoutCompletedWebhook(first.sessionId);
    expect((await h.db.data()).pulls.find((p) => p.id === pull.id)!.status).toBe('vaulted');
    const poolAfterFirst = await h.db.poolP();

    // Simulate a second Checkout Session paid for the same pull (e.g. user opened checkout twice).
    const second = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug).catch(() => null);
    void second;
    const cs2 = `cs_manual_${Date.now()}`;
    fake.state.sessions.set(cs2, {
      id: cs2,
      object: 'checkout.session',
      mode: 'payment',
      status: 'complete',
      payment_status: 'paid',
      client_reference_id: collector.user.id,
      amount_total: pull.claimPriceCents,
      currency: 'usd',
      payment_intent: nextId('pi_second'),
      metadata: {
        userId: collector.user.id,
        purpose: 'free_play_claim',
        pullId: pull.id,
        storeId: store.id,
      },
    });
    const pi2 = fake.state.sessions.get(cs2).payment_intent as string;
    fake.state.paymentIntents.set(pi2, {
      id: pi2,
      object: 'payment_intent',
      amount: pull.claimPriceCents,
      metadata: { ...fake.state.sessions.get(cs2).metadata },
    });
    await sendCheckoutCompletedWebhook(cs2);

    expect(fake.state.refunds.some((r) => r.payment_intent === pi2)).toBe(true);
    expect(fake.state.refunds.some((r) => r.payment_intent === pi1)).toBe(false);
    expect(await h.db.poolP()).toBe(poolAfterFirst);
  });

  it('full refund of an applied Stripe claim reverses reserves and revokes unshipped card without wallet clawback', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector', balanceCents: 0 });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;
    const poolBefore = await h.db.poolP();
    const storeReserveBefore = (await h.db.store(store.id))!.liquidity.treasuryReserveCents;

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId, chId } = simulatePaidSession(checkout.sessionId);
    await sendCheckoutCompletedWebhook(checkout.sessionId);
    expect(await h.db.poolP()).toBe(poolBefore + claimCents);

    // Stripe auto-refund created outside our app (dashboard refund): record on fake.
    fake.state.refunds.push({
      id: nextId('re'),
      object: 'refund',
      amount: claimCents,
      charge: chId,
      payment_intent: piId,
      status: 'succeeded',
    });
    const wh1 = await h.sendWebhook('charge.refunded', { id: chId });
    expect(wh1.status).toBe(200);

    let data = await h.db.data();
    expect(data.liquidity.treasuryReserveCents).toBe(poolBefore);
    expect(data.stores.find((s) => s.id === store.id)!.liquidity.treasuryReserveCents).toBe(
      storeReserveBefore
    );
    expect(data.pulls.find((p) => p.id === pull.id)!.status).toBe('revoked');
    expect(data.users.find((u) => u.id === collector.user.id)!.balanceCents).toBe(0);
    expect(data.users.find((u) => u.id === collector.user.id)!.clawbackDebtCents || 0).toBe(0);
    expect(
      h.db.sqlGet('SELECT redeemed FROM stripe_payments WHERE payment_intent = ?', piId)?.redeemed
    ).toBe(2);

    // Duplicate charge.refunded delivery must not deduct twice.
    await h.sendWebhook('charge.refunded', { id: chId }, { id: nextId('evt_refund_dup') });
    expect(await h.db.poolP()).toBe(poolBefore);
  });

  it('dispute on an applied Free Play claim absorbs from pool/reserves (never wallet) and revokes unshipped card; dispute won reinstates', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector', balanceCents: 0 });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;
    const poolBefore = await h.db.poolP();

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId, chId } = simulatePaidSession(checkout.sessionId);
    await sendCheckoutCompletedWebhook(checkout.sessionId);
    expect(await h.db.poolP()).toBe(poolBefore + claimCents);

    const disputeId = nextId('dp');
    fake.state.disputes.set(disputeId, {
      id: disputeId,
      object: 'dispute',
      charge: chId,
      payment_intent: piId,
      amount: claimCents,
      status: 'needs_response',
      metadata: {},
    });
    const d1 = await h.sendWebhook('charge.dispute.created', { id: disputeId });
    expect(d1.status).toBe(200);

    let data = await h.db.data();
    expect(data.liquidity.treasuryReserveCents).toBe(poolBefore);
    expect(data.pulls.find((p) => p.id === pull.id)!.status).toBe('revoked');
    expect(data.users.find((u) => u.id === collector.user.id)!.balanceCents).toBe(0);
    expect(data.users.find((u) => u.id === collector.user.id)!.clawbackDebtCents || 0).toBe(0);

    // Dispute won -> pool restored and card un-revoked back to vaulted.
    fake.state.disputes.set(disputeId, {
      ...fake.state.disputes.get(disputeId),
      status: 'won',
    });
    const d2 = await h.sendWebhook('charge.dispute.closed', { id: disputeId });
    expect(d2.status).toBe(200);
    data = await h.db.data();
    expect(data.liquidity.treasuryReserveCents).toBe(poolBefore + claimCents);
    expect(data.pulls.find((p) => p.id === pull.id)!.status).toBe('vaulted');
  });

  it('partial refunds never over-reverse across cumulative partial + duplicate events', async () => {
    const { store } = await setupStore();
    const collector = await h.addUser({ role: 'collector' });
    const pull = await ripFree(collector.cookie, store.slug);
    const claimCents = pull.claimPriceCents!;
    const poolBefore = await h.db.poolP();

    const checkout = await createStripeClaimCheckout(collector.cookie, pull.id, store.slug);
    const { piId, chId } = simulatePaidSession(checkout.sessionId);
    await sendCheckoutCompletedWebhook(checkout.sessionId);

    const part1 = Math.max(10, Math.floor(claimCents * 0.3));
    fake.state.refunds.push({
      id: 're_part_1',
      object: 'refund',
      amount: part1,
      charge: chId,
      payment_intent: piId,
      status: 'succeeded',
    });
    await h.sendWebhook('charge.refunded', { id: chId });
    expect(await h.db.poolP()).toBe(poolBefore + claimCents - part1);
    expect((await h.db.data()).pulls.find((p) => p.id === pull.id)!.status).toBe('vaulted');

    // Add a huge second partial refund: capped at remaining un-reversed claim amount and revokes.
    fake.state.refunds.push({
      id: 're_part_2',
      object: 'refund',
      amount: claimCents * 5,
      charge: chId,
      payment_intent: piId,
      status: 'succeeded',
    });
    await h.sendWebhook('charge.refunded', { id: chId });
    expect(await h.db.poolP()).toBe(poolBefore);
    expect((await h.db.data()).pulls.find((p) => p.id === pull.id)!.status).toBe('revoked');
  });
});
