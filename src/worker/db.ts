import { randomId } from './auth.ts';
import type {
  LedgerEntry,
  LiquidityPool,
  MerchantPayout,
  MonthlyMetric,
  PendingSubscription,
  PromoCode,
  PullRecord,
  RipStore,
  ShipmentOrder,
  StoreData,
  StorePage,
  SubscriptionInvoice,
  User,
  WithdrawalRequest,
} from './types.ts';

export const FLAGSHIP_STORE_ID = 'store_grailrip_flagship';

const DEFAULT_LIQUIDITY: LiquidityPool = {
  treasuryReserveCents: 0,
  safetyBufferCents: 0,
  targetMaxEvCents: 78,
  totalRevenueCents: 0,
  totalPayoutsCents: 0,
  totalFulfillmentSpendCents: 0,
  lastUpdatedAt: new Date().toISOString(),
};

const LOCK_LEASE_MS = 8000;
type Statement = D1PreparedStatement;

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapUser(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: String(row.display_name),
    passwordHash: String(row.password_hash),
    role: row.role as User['role'],
    balanceCents: Number(row.balance_cents),
    clawbackDebtCents: Number(row.clawback_debt_cents || 0),
    kycStatus: row.kyc_status as User['kycStatus'],
    kycSubmittedAt: (row.kyc_submitted_at as string) || undefined,
    kycDocumentType: (row.kyc_document_type as string) || undefined,
    kycDocumentLast4: (row.kyc_document_last4 as string) || undefined,
    kycNotes: (row.kyc_notes as string) || undefined,
    shippingAddress: parseJson<User['shippingAddress']>(row.shipping_address_json as string, undefined),
    stripeConnectAccountId: (row.stripe_connect_account_id as string) || undefined,
    connectPayoutsEnabled: Boolean(row.connect_payouts_enabled),
    createdAt: String(row.created_at),
  };
}

function mapPage(row: Record<string, unknown>): StorePage {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    slug: String(row.slug),
    title: String(row.title),
    body: String(row.body || ''),
    enabled: Boolean(row.enabled),
    sortOrder: Number(row.sort_order || 0),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPromo(row: Record<string, unknown>): PromoCode {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    code: String(row.code),
    label: String(row.label || ''),
    discountCents: Number(row.discount_cents || 0),
    percentOff: Number(row.percent_off || 0),
    maxRedemptions: Number(row.max_redemptions || 0),
    redeemedCount: Number(row.redeemed_count || 0),
    active: Boolean(row.active),
    startsAt: (row.starts_at as string) || undefined,
    endsAt: (row.ends_at as string) || undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapStore(row: Record<string, unknown>): RipStore {
  return {
    id: String(row.id),
    slug: String(row.slug),
    ownerId: String(row.owner_id),
    name: String(row.name),
    tagline: String(row.tagline),
    accentColor: String(row.accent_color),
    packArtworkUrl: String(row.pack_artwork_url),
    packPriceCents: Number(row.pack_price_cents),
    enabledSetIds: parseJson<number[]>(row.enabled_set_ids_json as string, []),
    customDomain: String(row.custom_domain || ''),
    status: row.status as RipStore['status'],
    planTier: row.plan_tier as RipStore['planTier'],
    subscriptionStatus: row.subscription_status as RipStore['subscriptionStatus'],
    stripeSubscriptionId: (row.stripe_subscription_id as string) || undefined,
    checkoutSessionId: (row.checkout_session_id as string) || undefined,
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    currentPeriodEnd: String(row.current_period_end),
    liquidity: {
      treasuryReserveCents: Number(row.treasury_reserve_cents),
      safetyBufferCents: Number(row.safety_buffer_cents),
      targetMaxEvCents: Number(row.target_max_ev_cents),
      totalRevenueCents: Number(row.total_revenue_cents),
      totalPayoutsCents: Number(row.total_payouts_cents),
      totalFulfillmentSpendCents: Number(row.total_fulfillment_spend_cents),
      lastUpdatedAt: String(row.liquidity_updated_at),
    },
    monthlyHistory: [],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    stripePublishableKey: '',
    supportEmail: String(row.support_email || ''),
    heroBadge: String(row.hero_badge || ''),
    seoTitle: String(row.seo_title || ''),
    seoDescription: String(row.seo_description || ''),
    trackingGaId: String(row.tracking_ga_id || ''),
    trackingMetaPixelId: String(row.tracking_meta_pixel_id || ''),
    trackingTiktokPixelId: String(row.tracking_tiktok_pixel_id || ''),
    pages: [],
    promoCodes: [],
  };
}

function mapPull(row: Record<string, unknown>): PullRecord {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    userId: String(row.user_id),
    userEmail: String(row.user_email),
    groupId: Number(row.group_id),
    setName: String(row.set_name),
    card: parseJson(row.card_json as string, {} as PullRecord['card']),
    packCostCents: Number(row.pack_cost_cents),
    paymentSource: row.payment_source as PullRecord['paymentSource'],
    pullKind: row.pull_kind === 'free_play' ? 'free_play' : 'paid',
    claimPriceCents: row.claim_price_cents === null || row.claim_price_cents === undefined ? undefined : Number(row.claim_price_cents),
    claimedAt: (row.claimed_at as string) || undefined,
    stripePaymentId: (row.stripe_payment_id as string) || undefined,
    status: row.status as PullRecord['status'],
    maxAffordableAtPullCents: Number(row.max_affordable_at_pull_cents),
    expectedValueAtPullCents: Number(row.expected_value_at_pull_cents),
    fairOddsProbability: Number(row.fair_odds_probability),
    createdAt: String(row.created_at),
    resolvedAt: (row.resolved_at as string) || undefined,
    shipmentId: (row.shipment_id as string) || undefined,
  };
}

function mapShipment(row: Record<string, unknown>): ShipmentOrder {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    pullId: String(row.pull_id),
    userId: String(row.user_id),
    userEmail: String(row.user_email),
    card: parseJson(row.card_json as string, {} as ShipmentOrder['card']),
    shippingAddress: parseJson(row.shipping_address_json as string, {} as ShipmentOrder['shippingAddress']),
    tcgpOrderId: String(row.tcgp_order_id),
    tcgpStockVerified: Boolean(row.tcgp_stock_verified),
    tcgpWholesaleCostCents: Number(row.tcgp_wholesale_cost_cents),
    carrier: row.carrier as ShipmentOrder['carrier'],
    trackingNumber: String(row.tracking_number),
    labelId: String(row.label_id),
    weightOz: Number(row.weight_oz),
    postageCostCents: Number(row.postage_cost_cents),
    status: row.status as ShipmentOrder['status'],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapInvoice(row: Record<string, unknown>): SubscriptionInvoice {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    ownerId: String(row.owner_id),
    planTier: row.plan_tier as SubscriptionInvoice['planTier'],
    amountCents: Number(row.amount_cents),
    status: row.status as SubscriptionInvoice['status'],
    stripeInvoiceId: String(row.stripe_invoice_id),
    periodStart: String(row.period_start),
    periodEnd: String(row.period_end),
    createdAt: String(row.created_at),
  };
}

function mapWithdrawal(row: Record<string, unknown>): WithdrawalRequest {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    userEmail: String(row.user_email),
    amountCents: Number(row.amount_cents),
    destinationLabel: String(row.destination_label),
    stripeTransferId: (row.stripe_transfer_id as string) || '',
    status: row.status as WithdrawalRequest['status'],
    failureReason: (row.failure_reason as string) || undefined,
    createdAt: String(row.created_at),
    updatedAt: (row.updated_at as string) || String(row.created_at),
  };
}

function mapMerchantPayout(row: Record<string, unknown>): MerchantPayout {
  return {
    id: String(row.id),
    storeId: String(row.store_id),
    ownerId: String(row.owner_id),
    amountCents: Number(row.amount_cents),
    status: row.status as MerchantPayout['status'],
    stripeTransferId: String(row.stripe_transfer_id || ''),
    idempotencyKey: String(row.idempotency_key),
    referenceId: String(row.reference_id || ''),
    failureReason: String(row.failure_reason || ''),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapPendingSubscription(row: Record<string, unknown>): PendingSubscription {
  return {
    subscriptionId: String(row.subscription_id),
    sessionId: String(row.session_id),
    userId: String(row.user_id),
    planTier: row.plan_tier as PendingSubscription['planTier'],
    status: String(row.status),
    amountCents: Number(row.amount_cents || 0),
    stripeInvoiceId: String(row.stripe_invoice_id || ''),
    currentPeriodEnd: String(row.current_period_end || ''),
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    storeId: (row.store_id as string) || undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapLedger(row: Record<string, unknown>): LedgerEntry {
  return {
    id: String(row.id),
    storeId: (row.store_id as string) || undefined,
    type: row.type as LedgerEntry['type'],
    amountCents: Number(row.amount_cents),
    userId: (row.user_id as string) || undefined,
    referenceId: String(row.reference_id),
    description: String(row.description),
    createdAt: String(row.created_at),
  };
}

function mapMonthly(row: Record<string, unknown>): MonthlyMetric {
  return {
    month: String(row.month),
    label: String(row.label),
    grossSalesCents: Number(row.gross_sales_cents),
    buybackAndFulfillmentCents: Number(row.buyback_and_fulfillment_cents),
    netProfitCents: Number(row.net_profit_cents),
    ripsCount: Number(row.rips_count),
    shipmentsCount: Number(row.shipments_count),
  };
}

/** Loads a consistent relational snapshot from D1 for domain computations. */
export async function loadSnapshot(db: D1Database): Promise<StoreData> {
  const [configRows, userRows, storeRows, monthlyRows, invoiceRows, pullRows, shipmentRows, withdrawalRows, ledgerRows, pageRows, promoRows, payoutRows, pendingSubRows] =
    await Promise.all([
      db.prepare('SELECT key, value FROM kv_config').all<{ key: string; value: string }>(),
      db.prepare('SELECT * FROM users ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM stores ORDER BY created_at ASC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM store_monthly_metrics ORDER BY month ASC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM invoices ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM pulls ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM shipments ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM ledger ORDER BY created_at DESC').all<Record<string, unknown>>(),
      db.prepare('SELECT * FROM store_pages ORDER BY sort_order ASC, created_at ASC').all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
      db.prepare('SELECT * FROM promo_codes ORDER BY created_at DESC').all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
      db.prepare('SELECT * FROM merchant_payouts ORDER BY created_at ASC').all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
      db.prepare('SELECT * FROM pending_subscriptions ORDER BY created_at DESC').all<Record<string, unknown>>().catch(() => ({ results: [] as Record<string, unknown>[] })),
    ]);

  const config = new Map((configRows.results || []).map((r) => [r.key, r.value]));
  const monthlyByStore = new Map<string, MonthlyMetric[]>();
  for (const row of monthlyRows.results || []) {
    const list = monthlyByStore.get(String(row.store_id)) || [];
    list.push(mapMonthly(row));
    monthlyByStore.set(String(row.store_id), list);
  }

  const pagesByStore = new Map<string, StorePage[]>();
  for (const row of (pageRows as any).results || []) {
    const list = pagesByStore.get(String(row.store_id)) || [];
    list.push(mapPage(row));
    pagesByStore.set(String(row.store_id), list);
  }
  const promosByStore = new Map<string, PromoCode[]>();
  for (const row of (promoRows as any).results || []) {
    const list = promosByStore.get(String(row.store_id)) || [];
    list.push(mapPromo(row));
    promosByStore.set(String(row.store_id), list);
  }

  const stores = (storeRows.results || []).map((row) => {
    const store = mapStore(row);
    store.monthlyHistory = monthlyByStore.get(store.id) || [];
    store.pages = pagesByStore.get(store.id) || [];
    store.promoCodes = promosByStore.get(store.id) || [];
    return store;
  });

  return {
    adminCredentialHash: config.get('admin_credential_hash') || undefined,
    stores,
    invoices: (invoiceRows.results || []).map(mapInvoice),
    users: (userRows.results || []).map(mapUser),
    pulls: (pullRows.results || []).map(mapPull),
    shipments: (shipmentRows.results || []).map(mapShipment),
    withdrawals: (withdrawalRows.results || []).map(mapWithdrawal),
    merchantPayouts: ((payoutRows as { results?: Record<string, unknown>[] }).results || []).map(mapMerchantPayout),
    pendingSubscriptions: ((pendingSubRows as { results?: Record<string, unknown>[] }).results || []).map(mapPendingSubscription),
    ledger: (ledgerRows.results || []).map(mapLedger),
    monthlyHistory: parseJson<MonthlyMetric[]>(config.get('platform_monthly_history'), []),
    liquidity: parseJson<LiquidityPool>(config.get('platform_liquidity'), { ...DEFAULT_LIQUIDITY }),
  };
}

export async function readStore<T>(db: D1Database, fn: (store: StoreData) => T | Promise<T>): Promise<T> {
  const snapshot = await loadSnapshot(db);
  return fn(snapshot);
}

async function acquireLock(db: D1Database, key: string): Promise<string> {
  const owner = randomId('lock_');
  const now = Date.now();
  for (let attempt = 0; attempt < 8; attempt++) {
    const row = await db
      .prepare(
        `INSERT INTO data_locks (key, owner, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at
         WHERE data_locks.expires_at < ? OR data_locks.owner = ?
         RETURNING owner`
      )
      .bind(key, owner, now + LOCK_LEASE_MS, now, owner)
      .first<{ owner: string }>();
    if (row?.owner === owner) return owner;
    await new Promise((resolve) => setTimeout(resolve, 15 + attempt * 20 + Math.floor(Math.random() * 15)));
  }
  throw new Error('Temporarily busy; please retry your request.');
}

async function releaseLock(db: D1Database, key: string, owner: string): Promise<void> {
  await db.prepare('DELETE FROM data_locks WHERE key = ? AND owner = ?').bind(key, owner).run();
}

function userStmt(db: D1Database, u: User): Statement {
  return db
    .prepare(
      `INSERT INTO users (id, email, display_name, password_hash, role, balance_cents, kyc_status,
       kyc_submitted_at, kyc_document_type, kyc_document_last4, kyc_notes, shipping_address_json,
       stripe_connect_account_id, connect_payouts_enabled, clawback_debt_cents, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
       email=excluded.email, display_name=excluded.display_name, password_hash=excluded.password_hash,
       role=excluded.role, balance_cents=excluded.balance_cents, kyc_status=excluded.kyc_status,
       kyc_submitted_at=excluded.kyc_submitted_at, kyc_document_type=excluded.kyc_document_type,
       kyc_document_last4=excluded.kyc_document_last4, kyc_notes=excluded.kyc_notes,
       shipping_address_json=excluded.shipping_address_json,
       stripe_connect_account_id=excluded.stripe_connect_account_id,
       connect_payouts_enabled=excluded.connect_payouts_enabled,
       clawback_debt_cents=excluded.clawback_debt_cents`
    )
    .bind(
      u.id, u.email, u.displayName, u.passwordHash, u.role, u.balanceCents, u.kycStatus,
      u.kycSubmittedAt ?? null, u.kycDocumentType ?? null, u.kycDocumentLast4 ?? null,
      u.kycNotes ?? null, u.shippingAddress ? JSON.stringify(u.shippingAddress) : null,
      u.stripeConnectAccountId ?? '', u.connectPayoutsEnabled ? 1 : 0, u.clawbackDebtCents || 0, u.createdAt
    );
}

function storeStmt(db: D1Database, s: RipStore): Statement {
  return db
    .prepare(
      `INSERT INTO stores (id, slug, owner_id, name, tagline, accent_color, pack_artwork_url,
       pack_price_cents, enabled_set_ids_json, custom_domain, status, plan_tier, subscription_status,
       stripe_subscription_id, checkout_session_id, current_period_end, treasury_reserve_cents, safety_buffer_cents,
       target_max_ev_cents, total_revenue_cents, total_payouts_cents, total_fulfillment_spend_cents,
       liquidity_updated_at, created_at, updated_at,
       stripe_secret_key, stripe_webhook_secret, stripe_publishable_key, support_email,
       hero_badge, seo_title, seo_description, tracking_ga_id, tracking_meta_pixel_id, tracking_tiktok_pixel_id,
       cancel_at_period_end)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
       slug=excluded.slug, owner_id=excluded.owner_id, name=excluded.name, tagline=excluded.tagline,
       accent_color=excluded.accent_color, pack_artwork_url=excluded.pack_artwork_url,
       pack_price_cents=excluded.pack_price_cents, enabled_set_ids_json=excluded.enabled_set_ids_json,
       custom_domain=excluded.custom_domain, status=excluded.status, plan_tier=excluded.plan_tier,
       subscription_status=excluded.subscription_status, stripe_subscription_id=excluded.stripe_subscription_id,
       checkout_session_id=excluded.checkout_session_id,
       current_period_end=excluded.current_period_end, treasury_reserve_cents=excluded.treasury_reserve_cents,
       safety_buffer_cents=excluded.safety_buffer_cents, target_max_ev_cents=excluded.target_max_ev_cents,
       total_revenue_cents=excluded.total_revenue_cents, total_payouts_cents=excluded.total_payouts_cents,
       total_fulfillment_spend_cents=excluded.total_fulfillment_spend_cents,
       liquidity_updated_at=excluded.liquidity_updated_at, updated_at=excluded.updated_at,
       stripe_secret_key='', stripe_webhook_secret='', stripe_publishable_key='', support_email=excluded.support_email,
       hero_badge=excluded.hero_badge, seo_title=excluded.seo_title, seo_description=excluded.seo_description,
       tracking_ga_id=excluded.tracking_ga_id, tracking_meta_pixel_id=excluded.tracking_meta_pixel_id,
       tracking_tiktok_pixel_id=excluded.tracking_tiktok_pixel_id, cancel_at_period_end=excluded.cancel_at_period_end`
    )
    .bind(
      s.id, s.slug, s.ownerId, s.name, s.tagline, s.accentColor, s.packArtworkUrl,
      s.packPriceCents, JSON.stringify(s.enabledSetIds), s.customDomain || '', s.status,
      s.planTier, s.subscriptionStatus, s.stripeSubscriptionId || '', s.checkoutSessionId || '', s.currentPeriodEnd,
      s.liquidity.treasuryReserveCents, s.liquidity.safetyBufferCents, s.liquidity.targetMaxEvCents,
      s.liquidity.totalRevenueCents, s.liquidity.totalPayoutsCents, s.liquidity.totalFulfillmentSpendCents,
      s.liquidity.lastUpdatedAt, s.createdAt, s.updatedAt,
      '', '', '', s.supportEmail || '',
      s.heroBadge || '', s.seoTitle || '', s.seoDescription || '', s.trackingGaId || '', s.trackingMetaPixelId || '', s.trackingTiktokPixelId || '',
      s.cancelAtPeriodEnd ? 1 : 0
    );
}

function pullStmt(db: D1Database, p: PullRecord): Statement {
  return db
    .prepare(
      `INSERT INTO pulls (id, store_id, user_id, user_email, group_id, set_name, card_json,
       pack_cost_cents, payment_source, stripe_payment_id, status, max_affordable_at_pull_cents,
       expected_value_at_pull_cents, fair_odds_probability, created_at, resolved_at, shipment_id,
       pull_kind, claim_price_cents, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, resolved_at=excluded.resolved_at, shipment_id=excluded.shipment_id,
       card_json=excluded.card_json, payment_source=excluded.payment_source,
       stripe_payment_id=excluded.stripe_payment_id, pack_cost_cents=excluded.pack_cost_cents,
       pull_kind=excluded.pull_kind, claim_price_cents=excluded.claim_price_cents,
       claimed_at=excluded.claimed_at`
    )
    .bind(
      p.id, p.storeId, p.userId, p.userEmail, p.groupId, p.setName, JSON.stringify(p.card),
      p.packCostCents, p.paymentSource, p.stripePaymentId ?? null, p.status,
      p.maxAffordableAtPullCents, p.expectedValueAtPullCents, p.fairOddsProbability,
      p.createdAt, p.resolvedAt ?? null, p.shipmentId ?? null,
      p.pullKind || 'paid', p.claimPriceCents ?? null, p.claimedAt ?? null
    );
}

function shipmentStmt(db: D1Database, s: ShipmentOrder): Statement {
  return db
    .prepare(
      `INSERT INTO shipments (id, store_id, pull_id, user_id, user_email, card_json,
       shipping_address_json, tcgp_order_id, tcgp_stock_verified, tcgp_wholesale_cost_cents,
       carrier, tracking_number, label_id, weight_oz, postage_cost_cents, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at`
    )
    .bind(
      s.id, s.storeId, s.pullId, s.userId, s.userEmail, JSON.stringify(s.card),
      JSON.stringify(s.shippingAddress), s.tcgpOrderId, s.tcgpStockVerified ? 1 : 0,
      s.tcgpWholesaleCostCents, s.carrier, s.trackingNumber, s.labelId, s.weightOz,
      s.postageCostCents, s.status, s.createdAt, s.updatedAt
    );
}

function pageStmt(db: D1Database, p: StorePage): Statement {
  return db
    .prepare(
      `INSERT INTO store_pages (id, store_id, slug, title, body, enabled, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET slug=excluded.slug, title=excluded.title, body=excluded.body,
       enabled=excluded.enabled, sort_order=excluded.sort_order, updated_at=excluded.updated_at`
    )
    .bind(p.id, p.storeId, p.slug, p.title, p.body || '', p.enabled ? 1 : 0, p.sortOrder || 0, p.createdAt, p.updatedAt);
}

function promoStmt(db: D1Database, p: PromoCode): Statement {
  return db
    .prepare(
      `INSERT INTO promo_codes (id, store_id, code, label, discount_cents, percent_off, max_redemptions, redeemed_count, active, starts_at, ends_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET code=excluded.code, label=excluded.label, discount_cents=excluded.discount_cents,
       percent_off=excluded.percent_off, max_redemptions=excluded.max_redemptions, redeemed_count=excluded.redeemed_count,
       active=excluded.active, starts_at=excluded.starts_at, ends_at=excluded.ends_at, updated_at=excluded.updated_at`
    )
    .bind(p.id, p.storeId, p.code, p.label || '', p.discountCents || 0, p.percentOff || 0, p.maxRedemptions || 0, p.redeemedCount || 0, p.active ? 1 : 0, p.startsAt ?? null, p.endsAt ?? null, p.createdAt, p.updatedAt);
}

function invoiceStmt(db: D1Database, i: SubscriptionInvoice): Statement {
  return db
    .prepare(
      `INSERT INTO invoices (id, store_id, owner_id, plan_tier, amount_cents, status,
       stripe_invoice_id, period_start, period_end, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET status=excluded.status, amount_cents=excluded.amount_cents`
    )
    .bind(
      i.id, i.storeId, i.ownerId, i.planTier, i.amountCents, i.status, i.stripeInvoiceId,
      i.periodStart, i.periodEnd, i.createdAt
    );
}

function withdrawalStmt(db: D1Database, w: WithdrawalRequest): Statement {
  return db
    .prepare(
      `INSERT INTO withdrawals (id, user_id, user_email, amount_cents, destination_label,
       stripe_transfer_id, status, failure_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
       stripe_transfer_id=excluded.stripe_transfer_id, status=excluded.status,
       failure_reason=excluded.failure_reason, updated_at=excluded.updated_at`
    )
    .bind(
      w.id, w.userId, w.userEmail, w.amountCents, w.destinationLabel,
      w.stripeTransferId || null, w.status, w.failureReason ?? null,
      w.createdAt, w.updatedAt ?? w.createdAt
    );
}

function merchantPayoutStmt(db: D1Database, p: MerchantPayout): Statement {
  return db
    .prepare(
      `INSERT INTO merchant_payouts (id, store_id, owner_id, amount_cents, status,
       stripe_transfer_id, idempotency_key, reference_id, failure_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
       status=excluded.status, stripe_transfer_id=excluded.stripe_transfer_id,
       idempotency_key=excluded.idempotency_key, reference_id=excluded.reference_id,
       failure_reason=excluded.failure_reason, updated_at=excluded.updated_at`
    )
    .bind(
      p.id, p.storeId, p.ownerId, p.amountCents, p.status,
      p.stripeTransferId || '', p.idempotencyKey, p.referenceId || '',
      p.failureReason || '', p.createdAt, p.updatedAt
    );
}

function pendingSubscriptionStmt(db: D1Database, ps: PendingSubscription): Statement {
  return db
    .prepare(
      `INSERT INTO pending_subscriptions (subscription_id, session_id, user_id, plan_tier, status,
       amount_cents, stripe_invoice_id, current_period_end, cancel_at_period_end, store_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(subscription_id) DO UPDATE SET
       plan_tier=excluded.plan_tier, status=excluded.status, amount_cents=excluded.amount_cents,
       stripe_invoice_id=excluded.stripe_invoice_id, current_period_end=excluded.current_period_end,
       cancel_at_period_end=excluded.cancel_at_period_end, store_id=excluded.store_id, updated_at=excluded.updated_at`
    )
    .bind(
      ps.subscriptionId, ps.sessionId, ps.userId, ps.planTier, ps.status,
      ps.amountCents, ps.stripeInvoiceId || '', ps.currentPeriodEnd || '',
      ps.cancelAtPeriodEnd ? 1 : 0, ps.storeId ?? null, ps.createdAt, ps.updatedAt
    );
}

function ledgerStmt(db: D1Database, l: LedgerEntry): Statement {
  return db
    .prepare(
      `INSERT INTO ledger (id, store_id, type, amount_cents, user_id, reference_id, description, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO NOTHING`
    )
    .bind(l.id, l.storeId ?? null, l.type, l.amountCents, l.userId ?? null, l.referenceId, l.description, l.createdAt);
}

function monthlyStmt(db: D1Database, storeId: string, m: MonthlyMetric): Statement {
  return db
    .prepare(
      `INSERT INTO store_monthly_metrics (store_id, month, label, gross_sales_cents,
       buyback_and_fulfillment_cents, net_profit_cents, rips_count, shipments_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(store_id, month) DO UPDATE SET
       label=excluded.label, gross_sales_cents=excluded.gross_sales_cents,
       buyback_and_fulfillment_cents=excluded.buyback_and_fulfillment_cents,
       net_profit_cents=excluded.net_profit_cents, rips_count=excluded.rips_count,
       shipments_count=excluded.shipments_count`
    )
    .bind(
      storeId, m.month, m.label, m.grossSalesCents, m.buybackAndFulfillmentCents,
      m.netProfitCents, m.ripsCount, m.shipmentsCount
    );
}

function kvStmt(db: D1Database, key: string, value: string): Statement {
  return db
    .prepare(
      `INSERT INTO kv_config (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`
    )
    .bind(key, value, new Date().toISOString());
}

/** Diffs the mutated snapshot against the original and commits all changes in one atomic D1 batch. */
function buildDiffBatch(db: D1Database, before: StoreData, after: StoreData): Statement[] {
  const statements: Statement[] = [];
  const diff = <T>(
    prev: T[],
    next: T[],
    key: (item: T) => string,
    stmt: (item: T) => Statement,
    del: (item: T) => Statement
  ) => {
    const prevMap = new Map(prev.map((item) => [key(item), JSON.stringify(item)]));
    const nextMap = new Map(next.map((item) => [key(item), JSON.stringify(item)]));
    for (const [k, serialized] of prevMap) {
      if (!nextMap.has(k)) statements.push(del(JSON.parse(serialized) as T));
    }
    for (const [k, serialized] of nextMap) {
      if (prevMap.get(k) !== serialized) statements.push(stmt(JSON.parse(serialized) as T));
    }
  };

  diff(before.users, after.users, (x) => x.id, (x) => userStmt(db, x), (x) =>
    db.prepare('DELETE FROM users WHERE id = ?').bind(x.id)
  );
  diff(before.stores, after.stores, (x) => x.id, (x) => storeStmt(db, x), (x) =>
    db.prepare('DELETE FROM stores WHERE id = ?').bind(x.id)
  );
  const beforePages = before.stores.flatMap((s) => s.pages || []);
  const afterPages = after.stores.flatMap((s) => s.pages || []);
  diff(beforePages, afterPages, (x) => x.id, (x) => pageStmt(db, x), (x) =>
    db.prepare('DELETE FROM store_pages WHERE id = ?').bind(x.id)
  );
  const beforePromos = before.stores.flatMap((s) => s.promoCodes || []);
  const afterPromos = after.stores.flatMap((s) => s.promoCodes || []);
  diff(beforePromos, afterPromos, (x) => x.id, (x) => promoStmt(db, x), (x) =>
    db.prepare('DELETE FROM promo_codes WHERE id = ?').bind(x.id)
  );
  diff(before.pulls, after.pulls, (x) => x.id, (x) => pullStmt(db, x), (x) =>
    db.prepare('DELETE FROM pulls WHERE id = ?').bind(x.id)
  );
  diff(before.shipments, after.shipments, (x) => x.id, (x) => shipmentStmt(db, x), (x) =>
    db.prepare('DELETE FROM shipments WHERE id = ?').bind(x.id)
  );
  diff(before.invoices, after.invoices, (x) => x.id, (x) => invoiceStmt(db, x), (x) =>
    db.prepare('DELETE FROM invoices WHERE id = ?').bind(x.id)
  );
  diff(before.withdrawals, after.withdrawals, (x) => x.id, (x) => withdrawalStmt(db, x), (x) =>
    db.prepare('DELETE FROM withdrawals WHERE id = ?').bind(x.id)
  );
  diff(before.merchantPayouts, after.merchantPayouts, (x) => x.id, (x) => merchantPayoutStmt(db, x), (x) =>
    db.prepare('DELETE FROM merchant_payouts WHERE id = ?').bind(x.id)
  );
  diff(before.pendingSubscriptions, after.pendingSubscriptions, (x) => x.subscriptionId, (x) => pendingSubscriptionStmt(db, x), (x) =>
    db.prepare('DELETE FROM pending_subscriptions WHERE subscription_id = ?').bind(x.subscriptionId)
  );
  diff(before.ledger, after.ledger, (x) => x.id, (x) => ledgerStmt(db, x), (x) =>
    db.prepare('DELETE FROM ledger WHERE id = ?').bind(x.id)
  );

  const beforeMonthly = new Map<string, MonthlyMetric[]>();
  for (const s of before.stores) beforeMonthly.set(s.id, s.monthlyHistory);
  const afterMonthly = new Map<string, MonthlyMetric[]>();
  for (const s of after.stores) afterMonthly.set(s.id, s.monthlyHistory);
  const storeIds = new Set([...beforeMonthly.keys(), ...afterMonthly.keys()]);
  for (const storeId of storeIds) {
    const prev = beforeMonthly.get(storeId) || [];
    const next = afterMonthly.get(storeId) || [];
    diff(prev, next, (x) => x.month, (x) => monthlyStmt(db, storeId, x), (x) =>
      db.prepare('DELETE FROM store_monthly_metrics WHERE store_id = ? AND month = ?').bind(storeId, x.month)
    );
  }

  if (before.adminCredentialHash !== after.adminCredentialHash) {
    if (after.adminCredentialHash) {
      statements.push(kvStmt(db, 'admin_credential_hash', after.adminCredentialHash));
    } else {
      statements.push(db.prepare('DELETE FROM kv_config WHERE key = ?').bind('admin_credential_hash'));
    }
  }
  if (JSON.stringify(before.liquidity) !== JSON.stringify(after.liquidity)) {
    statements.push(kvStmt(db, 'platform_liquidity', JSON.stringify(after.liquidity)));
  }
  if (JSON.stringify(before.monthlyHistory) !== JSON.stringify(after.monthlyHistory)) {
    statements.push(kvStmt(db, 'platform_monthly_history', JSON.stringify(after.monthlyHistory)));
  }

  return statements;
}

/**
 * Serialized read-modify-write against D1. Mutations are applied to a fresh snapshot
 * and committed as a single atomic batch; a short-lived D1 lease serializes concurrent
 * writers across isolates.
 */
export async function mutateStore<T>(db: D1Database, fn: (store: StoreData) => T | Promise<T>): Promise<T> {
  const lockKey = 'global_data';
  const owner = await acquireLock(db, lockKey);
  try {
    const before = await loadSnapshot(db);
    const working: StoreData = structuredClone(before);
    const result = await fn(working);
    const statements = buildDiffBatch(db, before, working);
    if (statements.length > 0) {
      await db.batch(statements);
    }
    return result;
  } finally {
    await releaseLock(db, lockKey, owner);
  }
}

/** Platform solvency (collector wallets & withdrawals are platform liabilities). */
export function computePlatformSolvencyMetrics(store: StoreData) {
  const totalUserWalletsCents = store.users.reduce((sum, u) => sum + Math.max(0, u.balanceCents), 0);
  const pendingWithdrawalsCents = store.withdrawals
    .filter((w) => w.status === 'processing')
    .reduce((sum, w) => sum + w.amountCents, 0);
  const earmarkedStoreReservesCents = store.stores
    .filter((s) => s.id !== FLAGSHIP_STORE_ID)
    .reduce((sum, s) => sum + Math.max(0, s.liquidity.treasuryReserveCents), 0);
  const totalLiabilitiesCents = totalUserWalletsCents + pendingWithdrawalsCents + earmarkedStoreReservesCents;
  const headroomCents = Math.max(
    0,
    store.liquidity.treasuryReserveCents - totalLiabilitiesCents - store.liquidity.safetyBufferCents
  );
  return {
    treasuryReserveCents: store.liquidity.treasuryReserveCents,
    safetyBufferCents: store.liquidity.safetyBufferCents,
    totalUserWalletsCents,
    pendingWithdrawalsCents,
    earmarkedStoreReservesCents,
    totalLiabilitiesCents,
    maxAffordableCardCents: headroomCents,
    solvencyRatio:
      totalLiabilitiesCents > 0
        ? Number((store.liquidity.treasuryReserveCents / totalLiabilitiesCents).toFixed(2))
        : 99.9,
    isSolvent: headroomCents >= 500,
  };
}

/** Legacy admin compatibility: platform roll-up including flagship liabilities when present. */
export function computeSolvencyMetrics(store: StoreData) {
  const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
  if (flagship) return computeStoreSolvencyMetrics(store, flagship.id);
  return computePlatformSolvencyMetrics(store);
}

/** Per-tenant solvency engine isolating each merchant store's reserve and liabilities. */
export function computeStoreSolvencyMetrics(store: StoreData, storeId: string) {
  const ripStore = store.stores.find((s) => s.id === storeId);
  if (!ripStore) {
    return {
      treasuryReserveCents: 0,
      safetyBufferCents: 0,
      totalUserWalletsCents: 0,
      pendingWithdrawalsCents: 0,
      unredeemedVaultLiabilityCents: 0,
      pendingFulfillmentCents: 0,
      pendingMerchantPayoutsCents: 0,
      totalLiabilitiesCents: 0,
      maxAffordableCardCents: 0,
      merchantPayoutCapacityCents: 0,
      targetMaxEvCents: 78,
      solvencyRatio: 0,
      isSolvent: false,
    };
  }
  const liquidity = ripStore.liquidity;
  const storePulls = store.pulls.filter((p) => p.storeId === storeId);
  const storeShipments = store.shipments.filter((s) => s.storeId === storeId);

  const isPlatformBacked = storeId === FLAGSHIP_STORE_ID;
  const totalUserWalletsCents = isPlatformBacked
    ? store.users.reduce((sum, u) => sum + Math.max(0, u.balanceCents), 0)
    : 0;
  const pendingWithdrawalsCents = isPlatformBacked
    ? store.withdrawals.filter((w) => w.status === 'processing').reduce((sum, w) => sum + w.amountCents, 0)
    : 0;
  const unredeemedVaultLiabilityCents = storePulls
    .filter((p) => p.status === 'pulled' || p.status === 'vaulted')
    .reduce((sum, p) => sum + p.card.marketPriceCents, 0);
  const pendingFulfillmentCents = storeShipments
    .filter((s) => s.status === 'label_generated' || s.status === 'tcgp_ordered')
    .reduce((sum, s) => sum + s.tcgpWholesaleCostCents + s.postageCostCents, 0);

  const pendingMerchantPayoutsCents = store.merchantPayouts
    .filter((p) => p.storeId === storeId && (p.status === 'pending' || p.status === 'processing'))
    .reduce((sum, p) => sum + p.amountCents, 0);

  const earmarkedStoreReservesCents = isPlatformBacked
    ? store.stores
        .filter((s) => s.id !== FLAGSHIP_STORE_ID)
        .reduce((sum, s) => sum + Math.max(0, s.liquidity.treasuryReserveCents), 0)
    : 0;

  const totalLiabilitiesCents =
    totalUserWalletsCents +
    pendingWithdrawalsCents +
    unredeemedVaultLiabilityCents +
    pendingFulfillmentCents +
    pendingMerchantPayoutsCents +
    earmarkedStoreReservesCents;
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
      pendingMerchantPayoutsCents -
      liquidity.safetyBufferCents
  );
  const maxAffordableCardCents = Math.min(cashHeadroomCents, ripSurplusCents);
  // Total merchant surplus payable right now (inclusive of already queued/processing payouts).
  const merchantCashCapacityCents = Math.max(
    0,
    liquidity.treasuryReserveCents - (totalLiabilitiesCents - pendingMerchantPayoutsCents) - liquidity.safetyBufferCents
  );
  const merchantSurplusCapacityCents = Math.max(
    0,
    liquidity.totalRevenueCents -
      liquidity.totalPayoutsCents -
      liquidity.totalFulfillmentSpendCents -
      unredeemedVaultLiabilityCents -
      liquidity.safetyBufferCents
  );
  const merchantPayoutCapacityCents = Math.max(
    0,
    Math.min(merchantCashCapacityCents, merchantSurplusCapacityCents)
  );
  const solvencyRatio =
    totalLiabilitiesCents > 0
      ? Number((liquidity.treasuryReserveCents / totalLiabilitiesCents).toFixed(2))
      : 99.9;

  return {
    treasuryReserveCents: liquidity.treasuryReserveCents,
    safetyBufferCents: liquidity.safetyBufferCents,
    totalUserWalletsCents,
    pendingWithdrawalsCents,
    unredeemedVaultLiabilityCents,
    pendingFulfillmentCents,
    pendingMerchantPayoutsCents,
    earmarkedStoreReservesCents,
    totalLiabilitiesCents,
    maxAffordableCardCents,
    merchantPayoutCapacityCents,
    targetMaxEvCents: liquidity.targetMaxEvCents,
    solvencyRatio,
    isSolvent: maxAffordableCardCents >= 200,
  };
}

export function computeSetSolvencyMetrics(store: StoreData, groupId: number, storeId?: string) {
  const targetStoreId = storeId || FLAGSHIP_STORE_ID;
  const globalMetrics = computeStoreSolvencyMetrics(store, targetStoreId);
  const setPulls = store.pulls.filter((p) => p.groupId === groupId && p.storeId === targetStoreId);
  const setShipments = store.shipments.filter(
    (s) => s.card.groupId === groupId && s.storeId === targetStoreId
  );

  const collectedRevenueCents = setPulls.reduce(
    (sum, p) => sum + p.packCostCents + (p.claimedAt ? p.claimPriceCents ?? 0 : 0),
    0
  );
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
    totalRips: setPulls.filter((p) => (p.pullKind || 'paid') === 'paid').length,
  };
}

export function sanitizeUserForClient(user: User) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: user.role,
    balanceCents: user.balanceCents,
    kycStatus: user.kycStatus,
    kycSubmittedAt: user.kycSubmittedAt,
    kycDocumentType: user.kycDocumentType,
    kycDocumentLast4: user.kycDocumentLast4,
    kycNotes: user.kycNotes,
    shippingAddress: user.shippingAddress,
    clawbackDebtCents: user.clawbackDebtCents || 0,
    stripeConnectAccountId: user.stripeConnectAccountId,
    connectPayoutsEnabled: user.connectPayoutsEnabled,
    createdAt: user.createdAt,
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
    supportEmail: ripStore.supportEmail || '',
    heroBadge: ripStore.heroBadge || '',
    seoTitle: ripStore.seoTitle || '',
    seoDescription: ripStore.seoDescription || '',
    trackingGaId: ripStore.trackingGaId || '',
    trackingMetaPixelId: ripStore.trackingMetaPixelId || '',
    trackingTiktokPixelId: ripStore.trackingTiktokPixelId || '',
    pages: (ripStore.pages || []).filter((p) => p.enabled).map((p) => ({ id: p.id, slug: p.slug, title: p.title, body: p.body, sortOrder: p.sortOrder })),
  };
}
