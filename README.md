# GrailRip — White-Label Pokémon TCG Pack-Rip SaaS

GrailRip lets merchants launch branded, white-label card pack-opening storefronts on Cloudflare Workers. Collectors rip $1 packs from live storefronts, win cards priced from live TCGplayer market data, and cash out or receive physical fulfillment.

## Architecture

- **Frontend:** React 19 + Vite + Tailwind CSS 4 SPA served via Cloudflare Workers Static Assets.
- **Backend:** Hono on Cloudflare Workers (`src/worker/`), bundled by `@cloudflare/vite-plugin` with `cloudflare.config.ts`.
- **Database:** Cloudflare D1 (`migrations/0001_initial.sql`). All domain writes go through `mutateStore`, which applies diff-based atomic `db.batch` commits guarded by a short-lived `data_locks` lease.
- **Payments:** Stripe Checkout (deposits, single-pack rips, store reserves, SaaS subscriptions) + Stripe Connect Express for collector payouts. Webhook signature verification and event deduplication are in `src/worker/routes/webhooks.ts`.
- **Security:** PBKDF2-SHA256 (100,000 iterations — max supported by Cloudflare Workers WebCrypto) password hashes, HMAC-signed HttpOnly `SameSite=Lax` cookie sessions stored in D1, per-role cookies (`gr_collector_session`, `gr_merchant_session`), CSRF origin checks, D1-backed rate limiting, strict CSP, and Zod input validation.

## Plans & merchant economics

| Plan | Monthly | Platform fee / rip | Merchant share | Controls |
| --- | --- | --- | --- | --- |
| Free (hosted affiliate) | $0 | 90% | 10% ($0.10 on a $1 pack) | Brand name/colors/artwork, 1 store, 2 sets; platform sets pack price, EV target, and reserves |
| Starter | $49 | 4% | 96% | Custom pack price & margin controls, 1 store, 3 sets |
| Growth | $149 | 2% | 98% | Custom domain, custom pricing, 1 store, 25 sets |
| Scale | $399 | 0.75% | 99.25% | Up to 5 stores, 100 sets/store, priority fulfillment |

The $0 tier is explicitly a hosted affiliate: pricing, odds, and liquidity are platform-managed and server-enforced (`src/worker/routes/merchant.ts`). Paid plans unlock financial control and custom domains.

Public pages include `/terms`, `/privacy`, and `/contact` for merchant/customer-facing legal and sales flows.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # if provided, or create .dev.vars as below
npm run db:migrations:local
npm run dev
```

Create a gitignored `.dev.vars` for local development:

```dotenv
DEV_MODE=true
APP_URL=http://localhost:5173
SESSION_SECRET=<at least 32 random characters>
```

With `DEV_MODE=true`, local development seeds demo accounts and three starter storefronts:

| Role | Email | Password |
| --- | --- | --- |
| Merchant | `merchant@grailrip.io` | `merchant123` |
| Collector | `ash.collector@grailrip.io` | `collector123` |

Seeded storefronts: `/s/grailrip`, `/s/prism-vault`, `/s/pallet-drops`. Demo login buttons and free test credits ($1–$500 via `POST /api/debug/test-credit`) are **only** available when `DEV_MODE=true`. Without a Stripe key in DEV mode, checkout uses a preview flow; no real charges occur.

Local checks:

```bash
npm run typecheck
npm test
npm run build
```

## Production setup

### 1. Apply D1 migrations

The D1 database `open-rip-db` is bound as `DB` in `cloudflare.config.ts`:

```bash
npm run db:migrations:remote
```

### 2. Configure Worker secrets

`DEV_MODE` and `APP_URL` are declared as `bindings.secret()` so they can be overridden per environment. Set them as Worker secrets for production:

```bash
cf workers secrets update SESSION_SECRET --worker open-rip          # 32+ random chars
cf workers secrets update DEV_MODE --worker open-rip               # false
cf workers secrets update APP_URL --worker open-rip                # https://your-domain.com
cf workers secrets update ADMIN_PASSCODE --worker open-rip         # strong admin passcode
```

Optional secrets:

| Secret | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY` | Enables real Stripe Checkout, Billing, and Connect instead of DEV preview |
| `STRIPE_WEBHOOK_SECRET` | Verifies `Stripe-Signature` on `/api/stripe/webhook` |
| `TCGPLAYER_PUBLIC_KEY`, `TCGPLAYER_PRIVATE_KEY` | Live TCGplayer market pricing and order procurement |
| `SHIPPO_API_KEY` | Shipping label generation |

To set many at once, pass `--secrets-file <json>` to `cf deploy` or use `cf workers secrets bulk-edit`.

### 3. Deploy

```bash
npm run deploy
```

After deploy, verify production DEV gating:

```bash
curl https://your-domain.com/api/health
# { "ok": true, "devMode": false, "testCreditsEnabled": false, ... }

curl -X POST https://your-domain.com/api/auth/demo-collector   # 404
curl -X POST https://your-domain.com/api/debug/test-credit     # 404
```

### 4. Stripe webhook endpoint

Point Stripe at `https://your-domain.com/api/stripe/webhook` and subscribe to:

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`
- `invoice.paid`, `invoice.payment_failed`
- `customer.subscription.updated`, `customer.subscription.deleted`
- `account.updated`

Webhook events are deduplicated via the `stripe_events` table; failures delete the marker so Stripe retries safely.

### 5. Custom domains and SEO

Each merchant store is served at `/s/:slug`, with per-store `<title>`, `<meta name="description">`, canonical URL, Open Graph tags, and `<meta name="grailrip-store-slug">` injected into the HTML by the Worker. A custom domain attached to the Worker resolves the store by `custom_domain` and returns a 404 with SEO-safe HTML if no live store matches.

## Security notes

- Sessions are revocable D1 rows; cookies are `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, and never exposed to JavaScript.
- Production state-changing requests are rejected unless the `Origin` matches `APP_URL`.
- Never enable `DEV_MODE=true` in production: it seeds demo accounts, demo login endpoints, and free test credits.
- First-run admin claiming (`/api/auth/admin-claim`) is DEV-only; production requires the `ADMIN_PASSCODE` secret.
