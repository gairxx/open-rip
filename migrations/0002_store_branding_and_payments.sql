-- Store-owned Stripe credentials, branding content, promo codes, and tracking.

ALTER TABLE stores ADD COLUMN stripe_secret_key TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN stripe_webhook_secret TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN stripe_publishable_key TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN support_email TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN hero_badge TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN seo_title TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN seo_description TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN tracking_ga_id TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN tracking_meta_pixel_id TEXT NOT NULL DEFAULT '';
ALTER TABLE stores ADD COLUMN tracking_tiktok_pixel_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS store_pages (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(store_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_store_pages_store ON store_pages(store_id, sort_order ASC);

CREATE TABLE IF NOT EXISTS promo_codes (
  id TEXT PRIMARY KEY,
  store_id TEXT NOT NULL,
  code TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  discount_cents INTEGER NOT NULL DEFAULT 0,
  percent_off INTEGER NOT NULL DEFAULT 0,
  max_redemptions INTEGER NOT NULL DEFAULT 0,
  redeemed_count INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  starts_at TEXT,
  ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(store_id, code)
);

CREATE INDEX IF NOT EXISTS idx_promo_codes_store ON promo_codes(store_id, active, code);
