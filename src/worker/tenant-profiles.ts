import { randomId } from './auth.ts';
import type { KycStatus, ShippingAddress, User } from './types.ts';

export interface TenantCustomerProfileRow {
  storeId: string;
  userId: string;
  kycStatus: KycStatus;
  kycSubmittedAt?: string;
  kycDocumentType?: string;
  kycDocumentLast4?: string;
  kycNotes?: string;
  shippingAddress?: ShippingAddress;
  createdAt: string;
  updatedAt: string;
}

function parseJson<T>(raw: string | null | undefined): T | undefined {
  if (!raw) return undefined;
  try { return JSON.parse(raw) as T; } catch { return undefined; }
}

export async function getTenantCustomerProfile(
  db: D1Database,
  storeId: string,
  userId: string
): Promise<TenantCustomerProfileRow | null> {
  const row = await db
    .prepare(
      `SELECT store_id, user_id, kyc_status, kyc_submitted_at, kyc_document_type,
              kyc_document_last4, kyc_notes, shipping_address_json, created_at, updated_at
         FROM tenant_customer_profiles
        WHERE store_id = ? AND user_id = ?`
    )
    .bind(storeId, userId)
    .first<Record<string, unknown>>();
  if (!row) return null;
  return {
    storeId: String(row.store_id),
    userId: String(row.user_id),
    kycStatus: (row.kyc_status as KycStatus) || 'unverified',
    kycSubmittedAt: (row.kyc_submitted_at as string) || undefined,
    kycDocumentType: (row.kyc_document_type as string) || undefined,
    kycDocumentLast4: (row.kyc_document_last4 as string) || undefined,
    kycNotes: (row.kyc_notes as string) || undefined,
    shippingAddress: parseJson<ShippingAddress>(row.shipping_address_json as string),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function listTenantCustomerProfiles(
  db: D1Database,
  storeId: string,
  userIds: string[]
): Promise<Map<string, TenantCustomerProfileRow>> {
  const out = new Map<string, TenantCustomerProfileRow>();
  if (userIds.length === 0) return out;
  // D1/SQLite: parameterized IN list.
  const placeholders = userIds.map(() => '?').join(',');
  const res = await db
    .prepare(
      `SELECT store_id, user_id, kyc_status, kyc_submitted_at, kyc_document_type,
              kyc_document_last4, kyc_notes, shipping_address_json, created_at, updated_at
         FROM tenant_customer_profiles
        WHERE store_id = ? AND user_id IN (${placeholders})`
    )
    .bind(storeId, ...userIds)
    .all<Record<string, unknown>>();
  for (const row of res.results || []) {
    const p: TenantCustomerProfileRow = {
      storeId: String(row.store_id),
      userId: String(row.user_id),
      kycStatus: (row.kyc_status as KycStatus) || 'unverified',
      kycSubmittedAt: (row.kyc_submitted_at as string) || undefined,
      kycDocumentType: (row.kyc_document_type as string) || undefined,
      kycDocumentLast4: (row.kyc_document_last4 as string) || undefined,
      kycNotes: (row.kyc_notes as string) || undefined,
      shippingAddress: parseJson<ShippingAddress>(row.shipping_address_json as string),
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
    out.set(p.userId, p);
  }
  return out;
}

export async function upsertTenantCustomerProfile(
  db: D1Database,
  storeId: string,
  userId: string,
  patch: Partial<Pick<TenantCustomerProfileRow,
    'kycStatus' | 'kycSubmittedAt' | 'kycDocumentType' | 'kycDocumentLast4' | 'kycNotes' | 'shippingAddress'
  >>
): Promise<void> {
  const now = new Date().toISOString();
  const existing = await getTenantCustomerProfile(db, storeId, userId);
  const next = {
    kycStatus: patch.kycStatus ?? existing?.kycStatus ?? 'unverified',
    kycSubmittedAt: patch.kycSubmittedAt ?? existing?.kycSubmittedAt ?? null,
    kycDocumentType: patch.kycDocumentType ?? existing?.kycDocumentType ?? null,
    kycDocumentLast4: patch.kycDocumentLast4 ?? existing?.kycDocumentLast4 ?? null,
    kycNotes: patch.kycNotes ?? existing?.kycNotes ?? null,
    shippingAddressJson: JSON.stringify(patch.shippingAddress ?? existing?.shippingAddress ?? null),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await db
    .prepare(
      `INSERT INTO tenant_customer_profiles (
         store_id, user_id, kyc_status, kyc_submitted_at, kyc_document_type,
         kyc_document_last4, kyc_notes, shipping_address_json, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(store_id, user_id) DO UPDATE SET
         kyc_status=excluded.kyc_status,
         kyc_submitted_at=excluded.kyc_submitted_at,
         kyc_document_type=excluded.kyc_document_type,
         kyc_document_last4=excluded.kyc_document_last4,
         kyc_notes=excluded.kyc_notes,
         shipping_address_json=excluded.shipping_address_json,
         updated_at=excluded.updated_at`
    )
    .bind(
      storeId,
      userId,
      next.kycStatus,
      next.kycSubmittedAt,
      next.kycDocumentType,
      next.kycDocumentLast4,
      next.kycNotes,
      next.shippingAddressJson,
      next.createdAt,
      next.updatedAt
    )
    .run();
}

/** Ensure a tenant profile exists when a user interacts with a store. */
export async function ensureTenantCustomerProfile(
  db: D1Database,
  storeId: string,
  user: Pick<User, 'id' | 'kycStatus' | 'kycSubmittedAt' | 'kycDocumentType' | 'kycDocumentLast4' | 'shippingAddress'>
): Promise<void> {
  const existing = await getTenantCustomerProfile(db, storeId, user.id);
  if (existing) return;
  await upsertTenantCustomerProfile(db, storeId, user.id, {
    kycStatus: user.kycStatus || 'unverified',
    kycSubmittedAt: user.kycSubmittedAt,
    kycDocumentType: user.kycDocumentType,
    kycDocumentLast4: user.kycDocumentLast4,
    shippingAddress: user.shippingAddress,
  });
}
