-- Tenant-scoped customer profiles.
-- Global auth identity remains in `users`; store/tenant-visible customer data lives here.
-- Every row is scoped by store_id (tenant). Indexes start with store_id.

CREATE TABLE IF NOT EXISTS tenant_customer_profiles (
  store_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  kyc_status TEXT NOT NULL DEFAULT 'unverified',
  kyc_submitted_at TEXT,
  kyc_document_type TEXT,
  kyc_document_last4 TEXT,
  kyc_notes TEXT,
  shipping_address_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (store_id, user_id),
  FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_tenant_customer_profiles_store_user
  ON tenant_customer_profiles(store_id, user_id);
CREATE INDEX IF NOT EXISTS idx_tenant_customer_profiles_store_kyc
  ON tenant_customer_profiles(store_id, kyc_status);

-- Backfill: create a tenant-scoped profile for any user who already has activity in a store.
INSERT OR IGNORE INTO tenant_customer_profiles (
  store_id, user_id, kyc_status, kyc_submitted_at, kyc_document_type,
  kyc_document_last4, kyc_notes, shipping_address_json, created_at, updated_at
)
SELECT DISTINCT
  p.store_id,
  p.user_id,
  COALESCE(u.kyc_status, 'unverified'),
  u.kyc_submitted_at,
  u.kyc_document_type,
  u.kyc_document_last4,
  NULL,
  u.shipping_address_json,
  COALESCE(u.created_at, datetime('now')),
  datetime('now')
FROM pulls p
JOIN users u ON u.id = p.user_id;

INSERT OR IGNORE INTO tenant_customer_profiles (
  store_id, user_id, kyc_status, kyc_submitted_at, kyc_document_type,
  kyc_document_last4, kyc_notes, shipping_address_json, created_at, updated_at
)
SELECT DISTINCT
  s.store_id,
  s.user_id,
  COALESCE(u.kyc_status, 'unverified'),
  u.kyc_submitted_at,
  u.kyc_document_type,
  u.kyc_document_last4,
  NULL,
  u.shipping_address_json,
  COALESCE(u.created_at, datetime('now')),
  datetime('now')
FROM shipments s
JOIN users u ON u.id = s.user_id;
