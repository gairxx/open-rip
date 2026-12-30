-- Platform-managed Stripe integration (Payments + Connect Accounts v2 + Billing):
-- atomic withdrawals, merchant auto-payout queue, pre-store subscription holding, plan period-end flag.

-- Rebuild withdrawals so in-flight withdrawals can exist before a Stripe transfer ID is assigned
-- (the old schema had `stripe_transfer_id TEXT NOT NULL UNIQUE`, which collided on '').
CREATE TABLE withdrawals_new (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  destination_label TEXT NOT NULL,
  stripe_transfer_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('processing', 'completed', 'failed')),
  failure_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

INSERT INTO withdrawals_new
  (id, user_id, user_email, amount_cents, destination_label, stripe_transfer_id, status, created_at, updated_at)
SELECT id, user_id, user_email, amount_cents, destination_label, NULLIF(stripe_transfer_id, ''), status, created_at, created_at
FROM withdrawals;

DROP TABLE withdrawals;
ALTER TABLE withdrawals_new RENAME TO withdrawals;

CREATE INDEX idx_withdrawals_user ON withdrawals(user_id, created_at DESC);
CREATE UNIQUE INDEX idx_withdrawals_stripe_transfer
  ON withdrawals(stripe_transfer_id)
  WHERE stripe_transfer_id IS NOT NULL AND stripe_transfer_id != '';

ALTER TABLE stores ADD COLUMN cancel_at_period_end INTEGER NOT NULL DEFAULT 0;

-- Portion of a refund/dispute clawback that could not be recovered from a user's current wallet
-- balance (balance_cents has a CHECK >= 0). Blocks rips/withdrawals and is offset by new deposits.
ALTER TABLE users ADD COLUMN clawback_debt_cents INTEGER NOT NULL DEFAULT 0;

-- BYOK retirement: platform Stripe keys power all storefront rips. Erase any stored merchant keys.
UPDATE stores SET stripe_secret_key = '', stripe_webhook_secret = '', stripe_publishable_key = '';

-- Net merchant proceeds owed on paid storefronts. Platform charges on Stripe and transfers these
-- to the owner's Accounts v2 recipient balance once liabilities are covered and transfers are active.
CREATE TABLE IF NOT EXISTS merchant_payouts (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'completed', 'failed')),
  stripe_transfer_id TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL UNIQUE,
  reference_id TEXT NOT NULL DEFAULT '',
  failure_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_merchant_payouts_store_status ON merchant_payouts(store_id, status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_merchant_payouts_owner ON merchant_payouts(owner_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_merchant_payouts_transfer
  ON merchant_payouts(stripe_transfer_id)
  WHERE stripe_transfer_id != '';

-- Subscriptions created in Checkout before the merchant has a store (or awaiting first payment).
-- Store creation consumes these rows instead of creating a second Stripe subscription.
CREATE TABLE IF NOT EXISTS pending_subscriptions (
  subscription_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  plan_tier TEXT NOT NULL CHECK (plan_tier IN ('starter', 'growth', 'scale')),
  status TEXT NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  stripe_invoice_id TEXT NOT NULL DEFAULT '',
  current_period_end TEXT NOT NULL DEFAULT '',
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  store_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pending_subscriptions_user ON pending_subscriptions(user_id, created_at DESC);
