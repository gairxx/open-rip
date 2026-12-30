-- Free Play mode: rip packs at $0 cost with boosted showcase odds.
-- Unclaimed pulls sit in status = 'unclaimed' (no store liability, not shippable, not buyback-eligible).
-- Claiming a Free Play pull to the vault charges claim_price_cents (locked TCGplayer market value)
-- via wallet balance or Stripe Checkout (purpose = 'free_play_claim') and moves it to 'vaulted'.
-- Cards claimed through Free Play are excluded from instant buyback to prevent cash-out arbitrage.

CREATE TABLE pulls_new (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_email TEXT NOT NULL,
  group_id INTEGER NOT NULL,
  set_name TEXT NOT NULL,
  card_json TEXT NOT NULL,
  pack_cost_cents INTEGER NOT NULL,
  payment_source TEXT NOT NULL CHECK (payment_source IN ('wallet', 'stripe', 'free_play')),
  stripe_payment_id TEXT UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('pulled', 'unclaimed', 'vaulted', 'sold_back', 'shipping_requested', 'shipped', 'delivered', 'revoked')),
  max_affordable_at_pull_cents INTEGER NOT NULL,
  expected_value_at_pull_cents INTEGER NOT NULL,
  fair_odds_probability REAL NOT NULL,
  created_at TEXT NOT NULL,
  resolved_at TEXT,
  shipment_id TEXT,
  pull_kind TEXT NOT NULL DEFAULT 'paid' CHECK (pull_kind IN ('paid', 'free_play')),
  claim_price_cents INTEGER,
  claimed_at TEXT
);

INSERT INTO pulls_new (
  id, store_id, user_id, user_email, group_id, set_name, card_json,
  pack_cost_cents, payment_source, stripe_payment_id, status,
  max_affordable_at_pull_cents, expected_value_at_pull_cents, fair_odds_probability,
  created_at, resolved_at, shipment_id, pull_kind, claim_price_cents, claimed_at
)
SELECT
  id, store_id, user_id, user_email, group_id, set_name, card_json,
  pack_cost_cents, payment_source, stripe_payment_id, status,
  max_affordable_at_pull_cents, expected_value_at_pull_cents, fair_odds_probability,
  created_at, resolved_at, shipment_id, 'paid', NULL, NULL
FROM pulls;

DROP TABLE pulls;
ALTER TABLE pulls_new RENAME TO pulls;

CREATE INDEX IF NOT EXISTS idx_pulls_store_created ON pulls(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pulls_user_created ON pulls(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pulls_status ON pulls(status);
CREATE INDEX IF NOT EXISTS idx_pulls_store_status ON pulls(store_id, status);

-- DEV preview sessions (DEV_MODE=true without Stripe keys) can reference a specific Free Play pull.
ALTER TABLE dev_checkout_sessions ADD COLUMN pull_id TEXT;
