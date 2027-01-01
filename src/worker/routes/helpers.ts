import { getAuth, type AuthContext } from '../auth.ts';
import { AppError, type AppContext } from '../security.ts';
import type { RipStore, StoreData } from '../types.ts';

export { getAuth };

/** Accepts either a collector or merchant session cookie (for shared end-user/wallet endpoints). */
export async function requireAnyAuth(
  c: AppContext,
  prefer: 'collector' | 'merchant' = 'collector'
): Promise<AuthContext> {
  const first = prefer === 'merchant' ? 'merchant' : 'collector';
  const second = first === 'collector' ? 'merchant' : 'collector';
  const primary = await getAuth(c.req.raw, c.env.DB, c.get('config'), first);
  if (primary) {
    c.set('auth', primary);
    return primary;
  }
  const secondary = await getAuth(c.req.raw, c.env.DB, c.get('config'), second);
  if (!secondary) throw new AppError(401, 'Authentication required.', 'UNAUTHENTICATED');
  c.set('auth', secondary);
  return secondary;
}

export function requireDevMode(c: AppContext): void {
  if (!c.get('config').devMode) {
    throw new AppError(404, 'Not found.', 'NOT_FOUND');
  }
}

export async function getOptionalAuth(c: AppContext, prefer: 'collector' | 'merchant' = 'collector') {
  const auth = await getAuth(c.req.raw, c.env.DB, c.get('config'), prefer);
  c.set('auth', auth);
  return auth;
}

export async function requireAuth(c: AppContext, prefer: 'collector' | 'merchant' = 'collector'): Promise<AuthContext> {
  const auth = await getOptionalAuth(c, prefer);
  if (!auth) throw new AppError(401, 'Authentication required.', 'UNAUTHENTICATED');
  return auth;
}

/**
 * Tenant-operator guard (merchant only).
 * Platform admins are intentionally NOT allowed on merchant tenant routes.
 */
export async function requireMerchant(c: AppContext): Promise<AuthContext> {
  const auth = await requireAuth(c, 'merchant');
  if (auth.role !== 'merchant') {
    throw new AppError(403, 'Merchant operator account required.', 'FORBIDDEN');
  }
  return auth;
}

/** Platform-admin guard for /api/admin/* only. */
export async function requireAdmin(c: AppContext): Promise<AuthContext> {
  const auth = await requireAuth(c, 'merchant');
  if (auth.role !== 'admin') {
    throw new AppError(403, 'Administrator privileges required.', 'FORBIDDEN');
  }
  return auth;
}

export function currentMonthInfo(now = new Date()): { month: string; label: string } {
  return {
    month: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`,
    label: now.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
  };
}

export function touchPlatformMonthlyMetric(data: StoreData, now = new Date()) {
  const { month, label } = currentMonthInfo(now);
  let metric = data.monthlyHistory.find((m) => m.month === month);
  if (!metric) {
    metric = {
      month,
      label,
      grossSalesCents: 0,
      buybackAndFulfillmentCents: 0,
      netProfitCents: 0,
      ripsCount: 0,
      shipmentsCount: 0,
    };
    data.monthlyHistory.push(metric);
    data.monthlyHistory.sort((a, b) => a.month.localeCompare(b.month));
  }
  return metric;
}

export function touchMonthlyMetric(store: RipStore, now = new Date()) {
  const { month, label } = currentMonthInfo(now);
  let metric = store.monthlyHistory.find((m) => m.month === month);
  if (!metric) {
    metric = {
      month,
      label,
      grossSalesCents: 0,
      buybackAndFulfillmentCents: 0,
      netProfitCents: 0,
      ripsCount: 0,
      shipmentsCount: 0,
    };
    store.monthlyHistory.push(metric);
    store.monthlyHistory.sort((a, b) => a.month.localeCompare(b.month));
  }
  return metric;
}

export function findStoreBySlug(snapshot: StoreData, slug: string): RipStore | undefined {
  return snapshot.stores.find((s) => s.slug === slug);
}

export function resolveActiveStore(snapshot: StoreData, storeSlug?: string): RipStore | undefined {
  if (storeSlug) return findStoreBySlug(snapshot, storeSlug);
  return (
    snapshot.stores.find((s) => s.status === 'live') || snapshot.stores[0]
  );
}
