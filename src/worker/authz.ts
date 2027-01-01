import type { AuthContext } from './auth.ts';
import { getAuth } from './auth.ts';
import { AppError, type AppContext } from './security.ts';

export type Role = 'collector' | 'merchant' | 'admin';

export interface SessionContext {
  userId: string;
  email: string;
  role: Role;
  /** Tenant context for merchant routes (storeId). Only set after ownership is verified. */
  tenantId?: string;
}

export async function resolveSession(
  c: AppContext,
  prefer: 'collector' | 'merchant' = 'collector'
): Promise<AuthContext | null> {
  const auth = await getAuth(c.req.raw, c.env.DB, c.get('config'), prefer);
  c.set('auth', auth);
  return auth;
}

export async function requireSession(
  c: AppContext,
  prefer: 'collector' | 'merchant' = 'collector'
): Promise<AuthContext> {
  const auth = await resolveSession(c, prefer);
  if (!auth) throw new AppError(401, 'Authentication required.', 'UNAUTHENTICATED');
  return auth;
}

/** End-user (collector) session only. */
export async function requireEndUser(c: AppContext): Promise<AuthContext> {
  const auth = await requireSession(c, 'collector');
  if (auth.role !== 'collector') {
    throw new AppError(403, 'Collector account required.', 'FORBIDDEN');
  }
  return auth;
}

/** Any authenticated non-anonymous user (collector or merchant identity owner). */
export async function requireAnyUser(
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

/** Merchant/tenant-operator session only. Platform admins must use /api/admin routes. */
export async function requireTenantOperator(c: AppContext): Promise<AuthContext> {
  const auth = await requireSession(c, 'merchant');
  if (auth.role !== 'merchant') {
    // Default deny: admins and collectors cannot use merchant tenant routes.
    throw new AppError(403, 'Merchant operator account required.', 'FORBIDDEN');
  }
  return auth;
}

/** Platform admin session only. Separate internal role/route surface. */
export async function requirePlatformAdmin(c: AppContext): Promise<AuthContext> {
  const auth = await requireSession(c, 'merchant');
  if (auth.role !== 'admin') {
    throw new AppError(403, 'Administrator privileges required.', 'FORBIDDEN');
  }
  return auth;
}

/**
 * Verifies tenant ownership. Returns tenantId (storeId) only when the authenticated
 * merchant owns the store. Uses 404 to avoid leaking existence across tenants.
 */
export function assertTenantOwnership(
  auth: AuthContext,
  store: { id: string; ownerId: string },
): string {
  if (auth.role !== 'merchant' || store.ownerId !== auth.sub) {
    throw new AppError(404, 'Storefront not found.', 'NOT_FOUND');
  }
  return store.id;
}
