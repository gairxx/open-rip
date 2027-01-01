import { randomId } from './auth.ts';
import { AppError } from './security.ts';
import type { AuthContext } from './auth.ts';
import type { PullRecord, ShipmentOrder, StoreData, RipStore, User } from './types.ts';

/**
 * Tenant-scoped data access helpers.
 * D1/SQLite has no RLS; these helpers make tenant filtering mandatory for
 * merchant/customer-data reads and prevent accidental cross-tenant access.
 */

export function requireTenantStore(
  data: StoreData,
  auth: AuthContext,
  storeId: string
): RipStore {
  const store = data.stores.find((s) => s.id === storeId);
  // 404 on missing OR not-owned to avoid tenant/resource enumeration.
  if (!store || auth.role !== 'merchant' || store.ownerId !== auth.sub) {
    throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
  }
  return store;
}

export function tenantPulls(data: StoreData, tenantId: string): PullRecord[] {
  return data.pulls.filter((p) => p.storeId === tenantId);
}

export function tenantShipments(data: StoreData, tenantId: string): ShipmentOrder[] {
  return data.shipments.filter((s) => s.storeId === tenantId);
}

export function tenantCustomerIds(data: StoreData, tenantId: string): Set<string> {
  const ids = new Set<string>();
  for (const p of data.pulls) if (p.storeId === tenantId) ids.add(p.userId);
  for (const s of data.shipments) if (s.storeId === tenantId) ids.add(s.userId);
  return ids;
}

export function hasTenantRelationship(data: StoreData, tenantId: string, userId: string): boolean {
  return (
    data.pulls.some((p) => p.storeId === tenantId && p.userId === userId) ||
    data.shipments.some((s) => s.storeId === tenantId && s.userId === userId)
  );
}

export function maskEmail(email: string): string {
  const [local = '', domain = ''] = (email || '').split('@');
  if (!domain) return '***';
  const head = local.slice(0, 1) || '*';
  return `${head}***@${domain}`;
}

export interface TenantCustomerSafe {
  id: string;
  displayName: string;
  emailMasked: string;
  kycStatus: User['kycStatus'];
  kycSubmittedAt?: string;
  shippingAddress?: User['shippingAddress'];
  createdAt: string;
}

/** Allowlisted, tenant-safe customer projection. Never includes auth/billing/Stripe secrets. */
export function toTenantCustomerSafe(
  user: User,
  opts: { includeShippingAddress: boolean }
): TenantCustomerSafe {
  return {
    id: user.id,
    displayName: user.displayName,
    emailMasked: maskEmail(user.email),
    kycStatus: user.kycStatus,
    kycSubmittedAt: user.kycSubmittedAt,
    shippingAddress: opts.includeShippingAddress ? user.shippingAddress : undefined,
    createdAt: user.createdAt,
  };
}

export function tenantPullSafe(p: PullRecord) {
  return {
    id: p.id,
    storeId: p.storeId,
    userId: p.userId,
    groupId: p.groupId,
    setName: p.setName,
    card: p.card,
    packCostCents: p.packCostCents,
    paymentSource: p.paymentSource,
    pullKind: p.pullKind,
    claimPriceCents: p.claimPriceCents,
    claimedAt: p.claimedAt,
    status: p.status,
    maxAffordableAtPullCents: p.maxAffordableAtPullCents,
    expectedValueAtPullCents: p.expectedValueAtPullCents,
    fairOddsProbability: p.fairOddsProbability,
    createdAt: p.createdAt,
    resolvedAt: p.resolvedAt,
    shipmentId: p.shipmentId,
  };
}

export function tenantShipmentSafe(s: ShipmentOrder) {
  return {
    id: s.id,
    storeId: s.storeId,
    pullId: s.pullId,
    userId: s.userId,
    card: s.card,
    shippingAddress: s.shippingAddress,
    tcgpOrderId: s.tcgpOrderId,
    tcgpStockVerified: s.tcgpStockVerified,
    tcgpWholesaleCostCents: s.tcgpWholesaleCostCents,
    carrier: s.carrier,
    trackingNumber: s.trackingNumber,
    labelId: s.labelId,
    weightOz: s.weightOz,
    postageCostCents: s.postageCostCents,
    status: s.status,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
  };
}

/**
 * Build a scoped read view. This is the only shape merchant handlers should use.
 * It intentionally does not expose global users list, other stores, or global ledger.
 */
export function scopedTenantView(data: StoreData, auth: AuthContext, storeId: string) {
  const store = requireTenantStore(data, auth, storeId);
  const pulls = tenantPulls(data, storeId);
  const shipments = tenantShipments(data, storeId);
  const customerIds = tenantCustomerIds(data, storeId);
  const activeFulfillmentUserIds = new Set(
    shipments.filter((sh) => sh.status !== 'delivered').map((sh) => sh.userId)
  );
  const usersById = new Map(data.users.map((u) => [u.id, u]));
  const customers = [...customerIds]
    .map((id) => usersById.get(id))
    .filter((u): u is User => Boolean(u))
    .map((u) =>
      toTenantCustomerSafe(u, {
        includeShippingAddress: activeFulfillmentUserIds.has(u.id),
      })
    );

  const invoices = data.invoices.filter((i) => i.storeId === storeId && i.ownerId === store.ownerId);
  const merchantPayouts = data.merchantPayouts.filter((p) => p.storeId === storeId && p.ownerId === store.ownerId);
  const owner = data.users.find((u) => u.id === store.ownerId) || null;
  return { store, pulls, shipments, customers, customerIds, invoices, merchantPayouts, owner };
}

export function newId(prefix: string) {
  return `${prefix}_${randomId('')}`;
}
