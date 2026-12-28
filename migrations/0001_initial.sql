-- GrailRip production schema (Cloudflare D1 / SQLite)

CREATE TABLE IF NOT EXISTS kv_config (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('collector', 'merchant', 'admin')),
  balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
  kyc_status TEXT NOT NULL DEFAULT 'unverified' CHECK (kyc_status IN ('unverified', 'pending', 'verified', 'rejected')),
  kyc_submitted_at TEXT,
  kyc_document_type TEXT,
  kyc_document_last4 TEXT,
  kyc_notes TEXT,
  shipping_address_json TEXT,
  stripe_connect_account_id TEXT NOT NULL DEFAULT '',
  connect_payouts_enabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS stores (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  accent_color TEXT NOT NULL DEFAULT '#e11d48',
  pack_artwork_url TEXT NOT NULL DEFAULT '',
  pack_price_cents INTEGER NOT NULL DEFAULT 100,
  enabled_set_ids_json TEXT NOT NULL DEFAULT '[]',
  custom_domain TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'paused')),
  plan_tier TEXT NOT NULL DEFAULT 'free' CHECK (plan_tier IN ('free', 'starter', 'growth', 'scale')),
  subscription_status TEXT NOT NULL DEFAULT 'active' CHECK (subscription_status IN ('active', 'trialing', 'past_due', 'canceled')),
  stripe_customer_id TEXT NOT NULL DEFAULT '',
  stripe_subscription_id TEXT NOT NULL DEFAULT '',
  checkout_session_id TEXT NOT NULL DEFAULT '',
  current_period_end TEXT NOT NULL,
  treasury_reserve_cents INTEGER NOT NULL DEFAULT 0,
  safety_buffer_cents INTEGER NOT NULL DEFAULT 0,
  target_max_ev_cents INTEGER NOT NULL DEFAULT 78,
  total_revenue_cents INTEGER NOT NULL DEFAULT 0,
  total_payouts_cents INTEGER NOT NULL DEFAULT 0,
  total_fulfillment_spend_cents INTEGER NOT NULL DEFAULT 0,
  liquidity_updated_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_stores_owner ON stores(owner_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_stores_custom_domain ON stores(custom_domain) WHERE custom_domain != '';
CREATE UNIQUE INDEX IF NOT EXISTS idx_stores_checkout_session ON stores(checkout_session_id) WHERE checkout_session_id != '';

CREATE TABLE IF NOT EXISTS store_monthly_metrics (
  store_id TEXT NOT NULL,
  month TEXT NOT NULL,
  label TEXT NOT NULL,
  gross_sales_cents INTEGER NOT NULL DEFAULT 0,
  buyback_and_fulfillment_cents INTEGER NOT NULL DEFAULT 0,
  net_profit_cents INTEGER NOT NULL DEFAULT 0,
  rips_count INTEGER NOT NULL DEFAULT 0,
  shipments_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, month)
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  plan_tier TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('paid', 'pending')),
  stripe_invoice_id TEXT NOT NULL UNIQUE,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoices_owner ON invoices(owner_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_store ON invoices(store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pulls (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  set_name TEXT NOT NULL,
  card_json TEXT NOT NULL,
  pack_cost_cents INTEGER NOT NULL,
  payment_source TEXT NOT NULL CHECK (payment_source IN ('wallet', 'stripe')),
  stripe_payment_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pulled', 'vaulted', 'sold_back', 'shipping_requested', 'shipped', 'delivered')),
  max_affordable_at_pull_cents INTEGER NOT NULL,
  expected_value_at_pull_cents INTEGER NOT NULL,
  fair_odds_probability REAL NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  shipment_id TEXT
);

CREATE INDEX IF NOT EXISTS idx_pulls_store_created ON pulls(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pulls_user_created ON pulls(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pulls_status ON pulls(status);

CREATE TABLE IF NOT EXISTS shipments (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  pull_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  card_json TEXT NOT NULL,
  shipping_address_json TEXT NOT NULL,
  tcgp_order_id TEXT NOT NULL,
  tcgp_stock_verified INTEGER NOT NULL DEFAULT 1,
  tcgp_wholesale_cost_cents INTEGER NOT NULL,
  carrier TEXT NOT NULL,
  tracking_number TEXT NOT NULL,
  label_id TEXT NOT NULL,
  weight_oz REAL NOT NULL,
  postage_cost_cents INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('label_generated', 'tcgp_ordered', 'in_transit', 'delivered')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shipments_store ON shipments(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_user ON shipments(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  destination_label TEXT NOT NULL,
  stripe_transfer_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_user ON withdrawals(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ledger (
  id TEXT PRIMARY KEY,
  store_id TEXT,
  type TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  user_id TEXT,
  reference_id TEXT NOT NULL,
  description TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_created ON ledger(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_store ON ledger(store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS stripe_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  processed_at TEXT NOT NULL
);

-- Server-verified Stripe Checkout payments awaiting redemption (single-rip flow).
CREATE TABLE IF NOT EXISTS stripe_payments (
  payment_intent TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  purpose TEXT NOT NULL,
  group_id INTEGER,
  redeemed INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

-- Used exclusively when DEV_MODE=true and no Stripe key is configured.
CREATE TABLE IF NOT EXISTS dev_checkout_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('deposit', 'single_rip', 'subscription')),
  amount_cents INTEGER NOT NULL,
  purpose TEXT,
  group_id INTEGER,
  plan_tier TEXT,
  stripe_subscription_id TEXT,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- Short-lived lease used to serialize read-modify-write financial mutations across Workers isolates.
CREATE TABLE IF NOT EXISTS data_locks (
  key TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 0,
  window_start INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
