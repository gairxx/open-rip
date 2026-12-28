import { hashPassword, randomId } from './auth.ts';
import { FLAGSHIP_STORE_ID, mutateStore, readStore } from './db.ts';
import { PACK_ARTWORK_PRESETS } from './plans.ts';
import type { RipStore, StoreData, User } from './types.ts';

/**
 * DEV_MODE-only demo dataset. Never invoked in production.
 * Provides predictable accounts & funded storefronts for local development.
 */
export const DEMO_COLLECTOR_ID = 'usr_collector_demo';
export const DEMO_MERCHANT_ID = 'usr_merchant_demo';

function buildSeedMonthly(scale: number) {
  const now = new Date();
  const months = [
    { offset: 5, label: 'Jul' },
    { offset: 4, label: 'Aug' },
    { offset: 3, label: 'Sep' },
    { offset: 2, label: 'Oct' },
    { offset: 1, label: 'Nov' },
    { offset: 0, label: 'Dec' },
  ];
  return months.map((m, idx) => {
    const d = new Date(now.getFullYear(), now.getMonth() - m.offset, 1);
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const gross = Math.round((38000 + idx * 14000) * scale);
    const cost = Math.round(gross * 0.68);
    return {
      month,
      label: m.label,
      grossSalesCents: gross,
      buybackAndFulfillmentCents: cost,
      netProfitCents: gross - cost,
      ripsCount: Math.round((420 + idx * 160) * scale),
      shipmentsCount: Math.max(1, Math.round((18 + idx * 7) * scale)),
    };
  });
}

export async function ensureDevSeed(db: D1Database): Promise<void> {
  const hasUsers = await readStore(db, (s) => s.users.length > 0);
  if (!hasUsers) {
    await seedDevData(db);
  }
}

export async function seedDevData(db: D1Database): Promise<void> {
  const now = new Date();
  const nowIso = now.toISOString();
  const periodEnd = new Date(now.getTime() + 86400000 * 30).toISOString();
  const [collectorHash, merchantHash] = await Promise.all([
    hashPassword('collector123'),
    hashPassword('merchant123'),
  ]);

  await mutateStore(db, (store: StoreData) => {
    if (store.users.some((u) => u.id === DEMO_MERCHANT_ID)) return;
    const merchant: User = {
      id: DEMO_MERCHANT_ID,
      email: 'merchant@grailrip.io',
      displayName: 'Jordan Lee',
      passwordHash: merchantHash,
      role: 'merchant',
      balanceCents: 2500,
      kycStatus: 'verified',
      kycSubmittedAt: nowIso,
      kycDocumentType: 'US Driver License',
      kycDocumentLast4: '7741',
      createdAt: new Date(now.getTime() - 86400000 * 180).toISOString(),
    };
    const collector: User = {
      id: DEMO_COLLECTOR_ID,
      email: 'ash.collector@grailrip.io',
      displayName: 'Ash Ketchum',
      passwordHash: collectorHash,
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
    };
    store.users.push(merchant, collector);

    const makeStore = (
      id: string,
      slug: string,
      name: string,
      tagline: string,
      accentColor: string,
      packPriceCents: number,
      enabledSetIds: number[],
      planTier: RipStore['planTier'],
      treasuryReserveCents: number,
      scale: number
    ): RipStore => ({
      id,
      slug,
      ownerId: DEMO_MERCHANT_ID,
      name,
      tagline,
      accentColor,
      packArtworkUrl: PACK_ARTWORK_PRESETS[0].url,
      packPriceCents,
      enabledSetIds,
      customDomain: '',
      status: 'live',
      planTier,
      subscriptionStatus: 'active',
      stripeSubscriptionId: `sub_dev_${slug}`,
      currentPeriodEnd: periodEnd,
      liquidity: {
        treasuryReserveCents,
        safetyBufferCents: Math.round(treasuryReserveCents * 0.2),
        targetMaxEvCents: Math.round(packPriceCents * 0.78),
        totalRevenueCents: Math.round(treasuryReserveCents * 8.5),
        totalPayoutsCents: Math.round(treasuryReserveCents * 5.6),
        totalFulfillmentSpendCents: Math.round(treasuryReserveCents * 1.4),
        lastUpdatedAt: nowIso,
      },
      monthlyHistory: buildSeedMonthly(scale),
      createdAt: new Date(now.getTime() - 86400000 * 120).toISOString(),
      updatedAt: nowIso,
      stripeSecretKey: '',
      stripeWebhookSecret: '',
      stripePublishableKey: '',
      supportEmail: '',
      heroBadge: 'Verified Packs · Live Market Pricing',
      seoTitle: '',
      seoDescription: '',
      trackingGaId: '',
      trackingMetaPixelId: '',
      trackingTiktokPixelId: '',
      pages: [],
      promoCodes: [],
    });

    store.stores.push(
      makeStore(
        FLAGSHIP_STORE_ID,
        'grailrip',
        'GrailRip',
        'Instant digital packs across Pokémon, One Piece, Magic, Yu-Gi-Oh! & Lorcana.',
        '#e11d48',
        100,
        [23237, 23821, 23651, 2848, 604, 23213, 23589, 3188, 24219, 23848, 23447, 23656, 23416, 23233, 22937, 23536],
        'scale',
        125000,
        1
      ),
      makeStore(
        'store_prism_vault',
        'prism-vault',
        'Prism Vault',
        'High-stakes $2.00 chase packs across Pokémon, One Piece, Magic & Lorcana.',
        '#2563eb',
        200,
        [23237, 23821, 23213, 24219, 23656, 22937],
        'growth',
        98000,
        0.55
      ),
      makeStore(
        'store_pallet_drops',
        'pallet-drops',
        'Pallet Drops',
        'Daily multi-game pack rips with instant market buyback.',
        '#d97706',
        100,
        [23237, 23213, 22937],
        'starter',
        54000,
        0.28
      )
    );

    store.liquidity = {
      treasuryReserveCents: 125000,
      safetyBufferCents: 25000,
      targetMaxEvCents: 78,
      totalRevenueCents: 1726300,
      totalPayoutsCents: 1177900,
      totalFulfillmentSpendCents: 318400,
      lastUpdatedAt: nowIso,
    };
    store.monthlyHistory = store.stores[0].monthlyHistory.map((m) => ({ ...m }));

    store.ledger.push({
      id: `led_${randomId('')}`,
      storeId: FLAGSHIP_STORE_ID,
      type: 'treasury_injection',
      amountCents: 125000,
      referenceId: 'DEV-TREASURY-INIT',
      description: 'DEV MODE demo solvency reserve',
      createdAt: nowIso,
    });
  });
}
