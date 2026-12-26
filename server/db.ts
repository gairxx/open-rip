import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import { PACK_ARTWORK_PRESETS, SAAS_PLANS } from './plans.ts';
import type { RipStore, StoreData } from './types.ts';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STORE_PATH = path.join(DATA_DIR, 'store.json');

export const FLAGSHIP_STORE_ID = 'store_grailrip_flagship';

let storeCache: StoreData | null = null;
let mutexQueue: Promise<void> = Promise.resolve();

function buildSeedMonthlyHistory(scale = 1) {
  const base = [
    { month: '2026-07', label: 'Jul', gross: 184200, cost: 121500, rips: 1842, ships: 74 },
    { month: '2026-08', label: 'Aug', gross: 249800, cost: 168400, rips: 2498, ships: 103 },
    { month: '2026-09', label: 'Sep', gross: 312500, cost: 214900, rips: 3125, ships: 138 },
    { month: '2026-10', label: 'Oct', gross: 389000, cost: 267200, rips: 3890, ships: 164 },
    { month: '2026-11', label: 'Nov', gross: 462400, cost: 319800, rips: 4624, ships: 192 },
    { month: '2026-12', label: 'Dec', gross: 128400, cost: 86100, rips: 1284, ships: 49 },
  ];
  return base.map((b) => {
    const grossSalesCents = Math.round(b.gross * scale);
    const buybackAndFulfillmentCents = Math.round(b.cost * scale);
    return {
      month: b.month,
      label: b.label,
      grossSalesCents,
      buybackAndFulfillmentCents,
      netProfitCents: grossSalesCents - buybackAndFulfillmentCents,
      ripsCount: Math.round(b.rips * scale),
      shipmentsCount: Math.max(1, Math.round(b.ships * scale)),
    };
  });
}

function createDefaultStores(ownerId: string, now: Date): RipStore[] {
  const periodEnd = new Date(now.getTime() + 86400000 * 30).toISOString();
  const flagship: RipStore = {
    id: FLAGSHIP_STORE_ID,
    slug: 'grailrip',
    ownerId,
    name: 'GrailRip',
    tagline: 'Instant digital packs across Pokémon, One Piece, Magic, Yu-Gi-Oh! & Lorcana.',
    accentColor: '#e11d48',
    packArtworkUrl: PACK_ARTWORK_PRESETS[0].url,
    packPriceCents: 100,
    enabledSetIds: [
      23237, 23821, 23651, 2848, 604, // Pokémon
      23213, 23589, 3188, // One Piece
      24219, 23848, 23447, // Magic: The Gathering
      23656, 23416, 23233, // Yu-Gi-Oh!
      22937, 23536, // Disney Lorcana
    ],
    customDomain: 'rip.grailrip.io',
    status: 'live',
    planTier: 'scale',
    subscriptionStatus: 'active',
    stripeSubscriptionId: 'sub_flagship_grailrip',
    currentPeriodEnd: periodEnd,
    liquidity: {
      treasuryReserveCents: 125000,
      safetyBufferCents: 25000,
      targetMaxEvCents: 78,
      totalRevenueCents: 1726300,
      totalPayoutsCents: 1177900,
      totalFulfillmentSpendCents: 318400,
      lastUpdatedAt: now.toISOString(),
    },
    monthlyHistory: buildSeedMonthlyHistory(1),
    createdAt: new Date(now.getTime() - 86400000 * 180).toISOString(),
    updatedAt: now.toISOString(),
  };

  const prismVault: RipStore = {
    id: 'store_prism_vault',
    slug: 'prism-vault',
    ownerId,
    name: 'Prism Vault',
    tagline: 'High-stakes $2.00 chase packs across Pokémon, One Piece, Magic & Lorcana.',
    accentColor: '#2563eb',
    packArtworkUrl: PACK_ARTWORK_PRESETS[0].url,
    packPriceCents: 200,
    enabledSetIds: [23237, 23821, 23213, 24219, 23656, 22937],
    customDomain: 'packs.prismvault.shop',
    status: 'live',
    planTier: 'growth',
    subscriptionStatus: 'active',
    stripeSubscriptionId: 'sub_demo_prism_vault',
    currentPeriodEnd: periodEnd,
    liquidity: {
      treasuryReserveCents: 98000,
      safetyBufferCents: 15000,
      targetMaxEvCents: 152,
      totalRevenueCents: 942000,
      totalPayoutsCents: 635000,
      totalFulfillmentSpendCents: 128000,
      lastUpdatedAt: now.toISOString(),
    },
    monthlyHistory: buildSeedMonthlyHistory(0.55),
    createdAt: new Date(now.getTime() - 86400000 * 95).toISOString(),
    updatedAt: now.toISOString(),
  };

  const palletDrops: RipStore = {
    id: 'store_pallet_drops',
    slug: 'pallet-drops',
    ownerId,
    name: 'Pallet Drops',
    tagline: 'Daily multi-game pack rips with instant market buyback.',
    accentColor: '#d97706',
    packArtworkUrl: PACK_ARTWORK_PRESETS[1].url,
    packPriceCents: 100,
    enabledSetIds: [23237, 23213, 22937],
    customDomain: '',
    status: 'live',
    planTier: 'starter',
    subscriptionStatus: 'active',
    stripeSubscriptionId: 'sub_demo_pallet_drops',
    currentPeriodEnd: periodEnd,
    liquidity: {
      treasuryReserveCents: 54000,
      safetyBufferCents: 10000,
      targetMaxEvCents: 74,
      totalRevenueCents: 468000,
      totalPayoutsCents: 311000,
      totalFulfillmentSpendCents: 62000,
      lastUpdatedAt: now.toISOString(),
    },
    monthlyHistory: buildSeedMonthlyHistory(0.28),
    createdAt: new Date(now.getTime() - 86400000 * 48).toISOString(),
    updatedAt: now.toISOString(),
  };

  return [flagship, prismVault, palletDrops];
}

function createInitialStore(): StoreData {
  const now = new Date();
  const demoUserId = 'usr_collector_demo';
  const demoMerchantId = 'usr_merchant_demo';

  const monthlyHistory = buildSeedMonthlyHistory(1);

  const demoSalt = crypto.randomBytes(16).toString('hex');
  const demoHash = `${demoSalt}:${crypto.scryptSync('collector123', demoSalt, 64).toString('hex')}`;
  const merchantSalt = crypto.randomBytes(16).toString('hex');
  const merchantHash = `${merchantSalt}:${crypto.scryptSync('merchant123', merchantSalt, 64).toString('hex')}`;

  const stores = createDefaultStores(demoMerchantId, now);

  return {
    stores,
    invoices: stores.map((s, idx) => ({
      id: `inv_seed_${idx + 1}`,
      storeId: s.id,
      ownerId: demoMerchantId,
      planTier: s.planTier,
      amountCents: SAAS_PLANS[s.planTier].monthlyPriceCents,
      status: 'paid',
      stripeInvoiceId: `in_seed_${s.slug}`,
      periodStart: new Date(now.getTime() - 86400000 * 2).toISOString(),
      periodEnd: s.currentPeriodEnd,
      createdAt: new Date(now.getTime() - 86400000 * 2).toISOString(),
    })),
    users: [
      {
        id: demoMerchantId,
        email: 'merchant@grailrip.io',
        displayName: 'Jordan Lee',
        passwordHash: merchantHash,
        role: 'merchant',
        balanceCents: 2500,
        kycStatus: 'verified',
        kycSubmittedAt: new Date(now.getTime() - 86400000 * 30).toISOString(),
        kycDocumentType: 'US Driver License',
        kycDocumentLast4: '7741',
        createdAt: new Date(now.getTime() - 86400000 * 180).toISOString(),
      },
      {
        id: demoUserId,
        email: 'ash.collector@grailrip.io',
        displayName: 'Ash Ketchum',
        passwordHash: demoHash,
        role: 'collector',
        balanceCents: 1500,
        kycStatus: 'verified',
        kycSubmittedAt: new Date(now.getTime() - 86400000 * 5).toISOString(),
        kycDocumentType: 'US Driver License',
        kycDocumentLast4: '4829',
        shippingAddress: {
          fullName: 'Ash Ketchum',
          line1: '101 Pallet Town Way',
          city: 'Austin',
          state: 'TX',
          postalCode: '78701',
          country: 'US',
        },
        createdAt: new Date(now.getTime() - 86400000 * 14).toISOString(),
      },
      {
        id: 'usr_pending_kyc_1',
        email: 'misty.water@example.com',
        displayName: 'Misty Williams',
        passwordHash: demoHash,
        role: 'collector',
        balanceCents: 840,
        kycStatus: 'pending',
        kycSubmittedAt: new Date(now.getTime() - 3600000 * 4).toISOString(),
        kycDocumentType: 'Passport',
        kycDocumentLast4: '9104',
        shippingAddress: {
          fullName: 'Misty Williams',
          line1: '450 Cerulean Harbor Blvd, Apt 4B',
          city: 'Seattle',
          state: 'WA',
          postalCode: '98101',
          country: 'US',
        },
        createdAt: new Date(now.getTime() - 86400000 * 2).toISOString(),
      },
    ],
    pulls: [
      {
        id: 'pull_seed_01',
        storeId: FLAGSHIP_STORE_ID,
        userId: demoUserId,
        userEmail: 'ash.collector@grailrip.io',
        groupId: 23237,
        setName: 'Scarlet & Violet: 151',
        card: {
          productId: 517045,
          groupId: 23237,
          setName: 'Scarlet & Violet: 151',
          name: 'Pikachu - 173/165',
          number: '173/165',
          rarityLabel: 'Illustration Rare',
          rarityTier: 'ultra',
          holoStyle: 'cosmos',
          marketPriceCents: 2640,
          lowPriceCents: 2390,
          midPriceCents: 2710,
          imageUrl: 'https://tcgplayer-cdn.tcgplayer.com/product/517045_in_1000x1000.jpg',
          tcgplayerUrl: 'https://www.tcgplayer.com/product/517045',
          inStock: true,
          availableListings: 42,
          hp: '60',
          cardType: 'Lightning',
        },
        packCostCents: 100,
        paymentSource: 'wallet',
        status: 'shipping_requested',
        maxAffordableAtPullCents: 98500,
        expectedValueAtPullCents: 74,
        fairOddsProbability: 0.052,
        createdAt: new Date(now.getTime() - 86400000 * 2).toISOString(),
        resolvedAt: new Date(now.getTime() - 86400000 * 1).toISOString(),
        shipmentId: 'ship_seed_01',
      },
      {
        id: 'pull_seed_02',
        storeId: 'store_prism_vault',
        userId: demoUserId,
        userEmail: 'ash.collector@grailrip.io',
        groupId: 23237,
        setName: 'Scarlet & Violet: 151',
        card: {
          productId: 517045,
          groupId: 23237,
          setName: 'Scarlet & Violet: 151',
          name: 'Pikachu - 173/165',
          number: '173/165',
          rarityLabel: 'Illustration Rare',
          rarityTier: 'ultra',
          holoStyle: 'cosmos',
          marketPriceCents: 2640,
          lowPriceCents: 2390,
          midPriceCents: 2710,
          imageUrl: 'https://tcgplayer-cdn.tcgplayer.com/product/517045_in_1000x1000.jpg',
          tcgplayerUrl: 'https://www.tcgplayer.com/product/517045',
          inStock: true,
          availableListings: 42,
        },
        packCostCents: 200,
        paymentSource: 'wallet',
        status: 'sold_back',
        maxAffordableAtPullCents: 78000,
        expectedValueAtPullCents: 148,
        fairOddsProbability: 0.068,
        createdAt: new Date(now.getTime() - 3600000 * 5).toISOString(),
        resolvedAt: new Date(now.getTime() - 3600000 * 4).toISOString(),
      },
    ],
    shipments: [
      {
        id: 'ship_seed_01',
        storeId: FLAGSHIP_STORE_ID,
        pullId: 'pull_seed_01',
        userId: demoUserId,
        userEmail: 'ash.collector@grailrip.io',
        card: {
          productId: 517045,
          groupId: 23237,
          setName: 'Scarlet & Violet: 151',
          name: 'Pikachu - 173/165',
          number: '173/165',
          rarityLabel: 'Illustration Rare',
          rarityTier: 'ultra',
          holoStyle: 'cosmos',
          marketPriceCents: 2640,
          lowPriceCents: 2390,
          midPriceCents: 2710,
          imageUrl: 'https://tcgplayer-cdn.tcgplayer.com/product/517045_in_1000x1000.jpg',
          tcgplayerUrl: 'https://www.tcgplayer.com/product/517045',
          inStock: true,
          availableListings: 42,
        },
        shippingAddress: {
          fullName: 'Ash Ketchum',
          line1: '101 Pallet Town Way',
          city: 'Austin',
          state: 'TX',
          postalCode: '78701',
          country: 'US',
        },
        tcgpOrderId: 'TCGP-2026-884102',
        tcgpStockVerified: true,
        tcgpWholesaleCostCents: 2390,
        carrier: 'USPS Priority',
        trackingNumber: '9405511899562849103842',
        labelId: 'LBL-GR-884102',
        weightOz: 4.2,
        postageCostCents: 465,
        status: 'tcgp_ordered',
        createdAt: new Date(now.getTime() - 86400000 * 1).toISOString(),
        updatedAt: new Date(now.getTime() - 3600000 * 6).toISOString(),
      },
    ],
    withdrawals: [],
    ledger: [
      {
        id: 'led_seed_1',
        storeId: FLAGSHIP_STORE_ID,
        type: 'treasury_injection',
        amountCents: 125000,
        referenceId: 'TREASURY-INIT',
        description: 'Initial Platform Solvency Reserve Capital ($1,250.00)',
        createdAt: new Date(now.getTime() - 86400000 * 15).toISOString(),
      },
      {
        id: 'led_seed_2',
        storeId: FLAGSHIP_STORE_ID,
        type: 'stripe_deposit',
        amountCents: 2000,
        userId: demoUserId,
        referenceId: 'pi_seed_deposit_001',
        description: 'Stripe wallet deposit by ash.collector@grailrip.io',
        createdAt: new Date(now.getTime() - 86400000 * 10).toISOString(),
      },
    ],
    monthlyHistory,
    liquidity: {
      treasuryReserveCents: 125000,
      safetyBufferCents: 25000,
      targetMaxEvCents: 78,
      totalRevenueCents: 1726300,
      totalPayoutsCents: 1177900,
      totalFulfillmentSpendCents: 318400,
      lastUpdatedAt: now.toISOString(),
    },
  };
}

/**
 * Seamlessly upgrades an existing single-tenant store.json snapshot into multi-tenant SaaS format.
 */
function migrateStoreData(data: StoreData): { data: StoreData; changed: boolean } {
  let changed = false;
  const now = new Date();

  let merchantUser = data.users.find((u) => u.id === 'usr_merchant_demo');
  if (!merchantUser) {
    const merchantSalt = crypto.randomBytes(16).toString('hex');
    const merchantHash = `${merchantSalt}:${crypto.scryptSync('merchant123', merchantSalt, 64).toString('hex')}`;
    merchantUser = {
      id: 'usr_merchant_demo',
      email: 'merchant@grailrip.io',
      displayName: 'Jordan Lee',
      passwordHash: merchantHash,
      role: 'merchant',
      balanceCents: 2500,
      kycStatus: 'verified',
      kycSubmittedAt: now.toISOString(),
      kycDocumentType: 'US Driver License',
      kycDocumentLast4: '7741',
      createdAt: now.toISOString(),
    };
    data.users.push(merchantUser);
    changed = true;
  }

  if (!Array.isArray(data.stores) || data.stores.length === 0) {
    data.stores = createDefaultStores(merchantUser.id, now);
    // Preserve existing global liquidity/history on flagship store
    data.stores[0].liquidity = { ...data.liquidity };
    data.stores[0].monthlyHistory = data.monthlyHistory.map((m) => ({ ...m }));
    changed = true;
  }

  if (!Array.isArray(data.invoices)) {
    data.invoices = data.stores.map((s, idx) => ({
      id: `inv_mig_${idx + 1}`,
      storeId: s.id,
      ownerId: s.ownerId,
      planTier: s.planTier,
      amountCents: SAAS_PLANS[s.planTier].monthlyPriceCents,
      status: 'paid',
      stripeInvoiceId: `in_mig_${s.slug}`,
      periodStart: now.toISOString(),
      periodEnd: s.currentPeriodEnd,
      createdAt: now.toISOString(),
    }));
    changed = true;
  }

  for (const pull of data.pulls) {
    if (!pull.storeId) {
      pull.storeId = FLAGSHIP_STORE_ID;
      changed = true;
    }
  }
  for (const shipment of data.shipments) {
    if (!shipment.storeId) {
      shipment.storeId = FLAGSHIP_STORE_ID;
      changed = true;
    }
  }

  // Upgrade legacy seeded stores that still reference deprecated set IDs
  const legacySetIds = new Set([23286, 23381, 22873, 23120]);
  for (const s of data.stores) {
    if (s.enabledSetIds.some((id) => legacySetIds.has(id))) {
      if (s.id === FLAGSHIP_STORE_ID) {
        s.enabledSetIds = [
          23237, 23821, 23651, 2848, 604,
          23213, 23589, 3188,
          24219, 23848, 23447,
          23656, 23416, 23233,
          22937, 23536,
        ];
        s.tagline = 'Instant digital packs across Pokémon, One Piece, Magic, Yu-Gi-Oh! & Lorcana.';
        changed = true;
      } else if (s.id === 'store_prism_vault') {
        s.enabledSetIds = [23237, 23821, 23213, 24219, 23656, 22937];
        s.tagline = 'High-stakes $2.00 chase packs across Pokémon, One Piece, Magic & Lorcana.';
        changed = true;
      } else if (s.id === 'store_pallet_drops') {
        s.enabledSetIds = [23237, 23213, 22937];
        s.tagline = 'Daily multi-game pack rips with instant market buyback.';
        changed = true;
      }
    }
  }

  return { data, changed };
}

async function ensureStoreLoaded(): Promise<StoreData> {
  if (storeCache) return storeCache;
  try {
    const raw = await fs.readFile(STORE_PATH, 'utf8');
    const parsed = JSON.parse(raw) as StoreData;
    const { data, changed } = migrateStoreData(parsed);
    if (changed) {
      await persistStore(data);
    }
    storeCache = data;
    return storeCache;
  } catch {
    await fs.mkdir(DATA_DIR, { recursive: true });
    const initial = createInitialStore();
    await persistStore(initial);
    storeCache = initial;
    return storeCache;
  }
}

async function persistStore(data: StoreData): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tempPath = `${STORE_PATH}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(data, null, 2), 'utf8');
  await fs.rename(tempPath, STORE_PATH);
}

export async function readStore<T>(fn: (store: StoreData) => T | Promise<T>): Promise<T> {
  const store = await ensureStoreLoaded();
  return fn(store);
}

export async function mutateStore<T>(fn: (store: StoreData) => T | Promise<T>): Promise<T> {
  let release!: () => void;
  const nextLock = new Promise<void>((resolve) => {
    release = resolve;
  });
  const prevLock = mutexQueue;
  mutexQueue = prevLock.then(() => nextLock);

  await prevLock;
  try {
    const store = await ensureStoreLoaded();
    const result = await fn(store);
    await persistStore(store);
    return result;
  } finally {
    release();
  }
}

/**
 * Computes global solvency metrics (legacy admin compatibility & platform roll-up).
 */
export function computeSolvencyMetrics(store: StoreData) {
  const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || store.stores[0];
  if (flagship) {
    return computeStoreSolvencyMetrics(store, flagship.id);
  }
  const totalUserWalletsCents = store.users.reduce((sum, u) => sum + Math.max(0, u.balanceCents), 0);
  const pendingWithdrawalsCents = store.withdrawals
    .filter((w) => w.status === 'processing')
    .reduce((sum, w) => sum + w.amountCents, 0);
  const unredeemedVaultLiabilityCents = store.pulls
    .filter((p) => p.status === 'pulled' || p.status === 'vaulted')
    .reduce((sum, p) => sum + p.card.marketPriceCents, 0);
  const pendingFulfillmentCents = store.shipments
    .filter((s) => s.status === 'label_generated' || s.status === 'tcgp_ordered')
    .reduce((sum, s) => sum + s.tcgpWholesaleCostCents + s.postageCostCents, 0);
  const totalLiabilitiesCents =
    totalUserWalletsCents +
    pendingWithdrawalsCents +
    unredeemedVaultLiabilityCents +
    pendingFulfillmentCents;
  const cashHeadroomCents = Math.max(
    0,
    store.liquidity.treasuryReserveCents -
      totalLiabilitiesCents -
      store.liquidity.safetyBufferCents
  );
  const ripSurplusCents = Math.max(
    0,
    store.liquidity.totalRevenueCents -
      store.liquidity.totalPayoutsCents -
      store.liquidity.totalFulfillmentSpendCents -
      unredeemedVaultLiabilityCents -
      store.liquidity.safetyBufferCents
  );
  const maxAffordableCardCents = Math.min(cashHeadroomCents, ripSurplusCents);
  return {
    treasuryReserveCents: store.liquidity.treasuryReserveCents,
    safetyBufferCents: store.liquidity.safetyBufferCents,
    totalUserWalletsCents,
    pendingWithdrawalsCents,
    unredeemedVaultLiabilityCents,
    pendingFulfillmentCents,
    totalLiabilitiesCents,
    maxAffordableCardCents,
    targetMaxEvCents: store.liquidity.targetMaxEvCents,
    solvencyRatio:
      totalLiabilitiesCents > 0
        ? Number((store.liquidity.treasuryReserveCents / totalLiabilitiesCents).toFixed(2))
        : 99.9,
    isSolvent: maxAffordableCardCents >= 500,
  };
}

/**
 * Per-tenant solvency engine so each merchant store's reserve and rip profit ceiling are isolated.
 */
export function computeStoreSolvencyMetrics(store: StoreData, storeId: string) {
  const ripStore = store.stores.find((s) => s.id === storeId);
  const liquidity = ripStore ? ripStore.liquidity : store.liquidity;

  const storePulls = store.pulls.filter((p) => p.storeId === storeId);
  const storeShipments = store.shipments.filter((s) => s.storeId === storeId);

  const totalUserWalletsCents = store.users.reduce((sum, u) => sum + Math.max(0, u.balanceCents), 0);
  const pendingWithdrawalsCents = store.withdrawals
    .filter((w) => w.status === 'processing')
    .reduce((sum, w) => sum + w.amountCents, 0);
  const unredeemedVaultLiabilityCents = storePulls
    .filter((p) => p.status === 'pulled' || p.status === 'vaulted')
    .reduce((sum, p) => sum + p.card.marketPriceCents, 0);
  const pendingFulfillmentCents = storeShipments
    .filter((s) => s.status === 'label_generated' || s.status === 'tcgp_ordered')
    .reduce((sum, s) => sum + s.tcgpWholesaleCostCents + s.postageCostCents, 0);

  const scopedWalletLiability = storeId === FLAGSHIP_STORE_ID ? totalUserWalletsCents : 0;
  const scopedWithdrawals = storeId === FLAGSHIP_STORE_ID ? pendingWithdrawalsCents : 0;

  const totalLiabilitiesCents =
    scopedWalletLiability +
    scopedWithdrawals +
    unredeemedVaultLiabilityCents +
    pendingFulfillmentCents;

  const cashHeadroomCents = Math.max(
    0,
    liquidity.treasuryReserveCents - totalLiabilitiesCents - liquidity.safetyBufferCents
  );

  const ripSurplusCents = Math.max(
    0,
    liquidity.totalRevenueCents -
      liquidity.totalPayoutsCents -
      liquidity.totalFulfillmentSpendCents -
      unredeemedVaultLiabilityCents -
      liquidity.safetyBufferCents
  );

  const maxAffordableCardCents = Math.min(cashHeadroomCents, ripSurplusCents);
  const solvencyRatio =
    totalLiabilitiesCents > 0
      ? Number((liquidity.treasuryReserveCents / totalLiabilitiesCents).toFixed(2))
      : 99.9;

  return {
    treasuryReserveCents: liquidity.treasuryReserveCents,
    safetyBufferCents: liquidity.safetyBufferCents,
    totalUserWalletsCents: scopedWalletLiability,
    pendingWithdrawalsCents: scopedWithdrawals,
    unredeemedVaultLiabilityCents,
    pendingFulfillmentCents,
    totalLiabilitiesCents,
    maxAffordableCardCents,
    targetMaxEvCents: liquidity.targetMaxEvCents,
    solvencyRatio,
    isSolvent: maxAffordableCardCents >= 200,
  };
}

export function computeSetSolvencyMetrics(store: StoreData, groupId: number, storeId?: string) {
  const targetStoreId = storeId || FLAGSHIP_STORE_ID;
  const globalMetrics = computeStoreSolvencyMetrics(store, targetStoreId);
  const setPulls = store.pulls.filter(
    (p) => p.groupId === groupId && p.storeId === targetStoreId
  );
  const setShipments = store.shipments.filter(
    (s) => s.card.groupId === groupId && s.storeId === targetStoreId
  );

  const collectedRevenueCents = setPulls.reduce((sum, p) => sum + p.packCostCents, 0);
  const buybackPaidCents = setPulls
    .filter((p) => p.status === 'sold_back')
    .reduce((sum, p) => sum + p.card.marketPriceCents, 0);
  const fulfillmentPaidCents = setShipments.reduce(
    (sum, s) => sum + s.tcgpWholesaleCostCents + s.postageCostCents,
    0
  );
  const unredeemedVaultCents = setPulls
    .filter((p) => p.status === 'pulled' || p.status === 'vaulted')
    .reduce((sum, p) => sum + p.card.marketPriceCents, 0);

  const allocatedSeedCents = Math.round(globalMetrics.maxAffordableCardCents * 0.35);
  const paidOutCents = buybackPaidCents + fulfillmentPaidCents;
  const netAvailableForSetCents = Math.max(
    0,
    allocatedSeedCents + collectedRevenueCents - paidOutCents - unredeemedVaultCents
  );

  const effectiveMaxPayoutCents = Math.min(
    globalMetrics.maxAffordableCardCents,
    netAvailableForSetCents
  );

  return {
    groupId,
    collectedRevenueCents,
    allocatedSeedCents,
    paidOutCents,
    unredeemedVaultCents,
    netAvailableForSetCents,
    effectiveMaxPayoutCents,
    totalRips: setPulls.length,
  };
}

export function sanitizeStoreForPublic(ripStore: RipStore) {
  return {
    id: ripStore.id,
    slug: ripStore.slug,
    name: ripStore.name,
    tagline: ripStore.tagline,
    accentColor: ripStore.accentColor,
    packArtworkUrl: ripStore.packArtworkUrl,
    packPriceCents: ripStore.packPriceCents,
    enabledSetIds: ripStore.enabledSetIds,
    customDomain: ripStore.customDomain,
    status: ripStore.status,
    totalRips: ripStore.monthlyHistory.reduce((sum, m) => sum + m.ripsCount, 0),
    createdAt: ripStore.createdAt,
  };
}
