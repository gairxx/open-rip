# GrailRip — White-Label Pokémon TCG Pack-Rip SaaS

GrailRip (built on `open-rip`) lets merchants launch branded, white-label card pack-opening storefronts on Cloudflare Workers. Collectors rip packs from live storefronts, win cards priced from live TCGplayer market data, and cash out to a withdrawable wallet or receive physical fulfillment.

## Architecture

- **Frontend:** React 19 + Vite + Tailwind CSS 4 SPA served via Cloudflare Workers Static Assets.
- **Backend:** Hono on Cloudflare Workers (`src/worker/`), bundled by `@cloudflare/vite-plugin` with `cloudflare.config.ts`.
- **Database:** Cloudflare D1 (`migrations/0001_initial.sql`, `0002_store_branding_and_payments.sql`, `0003_stripe_platform_integration.sql`). All domain writes go through `mutateStore`, which applies diff-based atomic `db.batch` commits guarded by a short-lived `data_locks` lease. **Never** `await` Stripe network calls inside `mutateStore` — persist durable state first, call Stripe outside the lock with a stable idempotency key, store Stripe IDs immediately, then CAS status under the lock.
- **Payments (Stripe Payments + Billing + Connect, platform account only):**
  - All storefront pack rips, collector wallet deposits, and merchant reserve top-ups run on **GrailRip's platform Stripe account** via Stripe Checkout (`ui_mode: 'hosted_page'`). Openrip is merchant of record on paid storefronts.
  - **BYOK is retired:** per-store plaintext `sk_` keys are never accepted from the UI or used in the payment path (`getStripe`/`requireStripe` never accept a `secretKey` override). Migration `0003_stripe_platform_integration.sql` scrubs any legacy per-store key columns in D1; API payloads redact them.
  - **Stripe Accounts v2** is used for connected user accounts (`acct_...`): a single shared account per user can hold `configuration.customer` (SaaS subscriptions + Customer Portal via `customer_account` + `configuration` on the platform account), `configuration.merchant` (required alongside `customer` when Stripe collects losses), and `configuration.recipient` with `stripe_balance.stripe_transfers` capability under Managed Risk (`losses_collector: 'stripe'`, `fees_collector: 'application'`, `dashboard: 'express'`).
- **Security:** PBKDF2-SHA256 (100,000 iterations — max supported by Cloudflare Workers WebCrypto) password hashes, HMAC-signed HttpOnly `SameSite=Lax` cookie sessions stored in D1, per-role cookies (`gr_collector_session`, `gr_merchant_session`), CSRF origin checks, D1-backed rate limiting, strict CSP, and Zod input validation.

## Plans & merchant economics

| Plan | Monthly | Platform fee / rip | Merchant share | Controls |
| --- | --- | --- | --- | --- |
| Free (hosted affiliate) | $0 | 90% | 10% ($0.10 on a $1 pack) | Brand name/colors/artwork, 1 store, 2 sets; platform sets pack price, EV target, and reserves |
| Starter | $49 | 4% | 96% | Custom pack price & margin controls, 1 store, 3 sets |
| Growth | $149 | 2% | 98% | Custom domain, custom pricing, 1 store, 25 sets |
| Scale | $399 | 0.75% | 99.25% | Up to 5 stores, 100 sets/store, priority fulfillment |

### How rips, reserves, buybacks, and payouts work

1. **Storefront rips (separate charges & transfers):** every rip charges on the platform account (wallet balance debit or Stripe Checkout `purpose=single_rip`). Platform fee is collected by **transferring less** (never `application_fee_amount`). Merchants never get `application_fee_amount` or destination charges.
2. **Reserve pool `P` and conservation (`kv_config.platform_liquidity`):**
   - `P` (`store.liquidity.treasuryReserveCents`) is the platform's total Stripe cash pool; flagship `treasuryReserveCents` mirrors `P` (`= P`, never double-added).
   - Wallet deposit / `store_reserve` top-up / Stripe rip adds to `P`. Wallet rips move buyer wallet funds into store reserves without changing `P` (cash is already in `P`).
   - Non-flagship reserves are earmarked to cover merchant buyback and fulfillment liabilities.
3. **Free-tier creator commissions:** on Free storefronts, 10% of each rip credits the store owner's **withdrawable `user.balanceCents`** (`commission_credit` ledger entry), not store reserve liquidity.
4. **Merchant surplus payouts (`src/worker/payouts.ts`):** after rips (and on `account.updated` / Connect flush), `queueMerchantSurplusPayouts` queues `max(0, merchantPayoutCapacityCents - alreadyPendingAndProcessing)` (minimum $1) inside `mutateStore` with deterministic `idempotencyKey`. `flushMerchantPayouts` claims rows `'pending'` → `'processing'` bounded by remaining capacity and executes `stripe.transfers.create` **outside** the lock to the owner's `acct_` recipient account. Capability-pending failures re-queue safely; ambiguous network errors keep the same idempotency key; `transfer.reversed` restores reserves exactly once.
5. **Wallet buybacks & withdrawals:** instant buyback credits `user.balanceCents` and debits the non-flagship store reserve (never `P`). Cash withdrawals (`executeWalletWithdrawal`) enforce KYC `verified`, $5–$10,000 limits, no outstanding clawback debt, platform solvency headroom (`maxAffordableCardCents`), and fresh `isRecipientTransfersActive` (`stripe_transfers.status === 'active'`). They **debit the wallet first** in an atomic transaction (inserting a `'processing'` withdrawal row), then call Stripe Transfers outside the lock:
   - Success → CAS `'completed'`, decrement `P` once.
   - Definitive 4xx / capability error → CAS `'failed'` and refund wallet exactly once.
   - Ambiguous timeout/network error → stays `'processing'` (`pending: true` to client) for later reconciliation/Stripe retry with the same idempotency key; a later `transfer.reversed` refunds wallet once.
6. **Refunds, disputes, and clawbacks:** refunds/disputes never make `balanceCents` negative. Shortfalls are recorded in `clawbackDebtCents`, which blocks wallet rips and withdrawals until repaid; subsequent deposits automatically offset debt (`clawback_repayment` ledger). Dispute funds are reserved from reserves/pool once and restored on `'won'`. Refunded/disputed single-rip payments are burned (`redeemed = 2`) and can never be re-redeemed.

### Free Play ($0 boosted-odds showcase rips, pay market value to keep)

- **Honest boosted odds, real prices:** Free Play draws from real in-stock, market-priced cards using value-weighted showcase probabilities (`(marketPriceCents + 25)^1.5`, `src/worker/solvency.ts`). Displayed card prices are never inflated, and Free Play odds/EV are displayed separately from paid-pack odds (`GET /api/sets/:groupId/cards` returns `freePlay` alongside `expectedValueCents`).
- **$0 rip, no store liability until claimed:** `POST /api/rip` with `paymentSource: 'free_play'` creates a `pullKind: 'free_play'`, `status: 'unclaimed'` pull with `packCostCents: 0` and locked `claimPriceCents = card.marketPriceCents`. Unclaimed pulls never touch wallets, reserves, pool `P`, revenue, or vault liability, are excluded from `/api/recent-pulls` and admin rarity counts, and cannot be bought back or shipped.
- **Claiming (`POST /api/pulls/:id/vault`):** collectors claim at the locked `claimPriceCents` via wallet balance or Stripe Checkout (`purpose: 'free_play_claim'`, minimum $0.50). Wallet claims debit wallet and credit reserves without changing `P`; Stripe claims credit `P` (and non-flagship reserve share). Both record `free_play_claim` ledger entries and mark the pull `vaulted` (`claimedAt`). Claims work even if the storefront is later paused.
- **Idempotency & anti-fraud:**
  - Stripe fulfillment (`fulfillFreePlayClaimPayment`) uses an atomic `stripe_payments.redeemed` `0 → 4` processing lock so concurrent webhook/browser deliveries never double-claim, then sets `redeemed = 1`.
  - Unclaimable Stripe payments (already claimed via wallet or a different PaymentIntent, amount mismatch) are burned (`redeemed = 3`) and auto-refunded once via Stripe (`refundPaymentIntent`); their later refund/dispute webhooks never touch reserves or buyer wallets.
  - Refunds/disputes of applied claims reverse reserves from pool/store reserves (never buyer wallet clawback) and revoke unshipped cards (`status: 'revoked'`); a won dispute restores pool/reserves (`dispute_pool_`/`dispute_reserve_` refs) and un-revokes the card.
- **No buyback on Free Play (`FREE_PLAY_NO_BUYBACK`):** Free Play pulls can never be sold back for wallet credit — even after claiming — preventing Stripe-payment → wallet-cash-out arbitrage. Claimed Free Play cards can only be vaulted or shipped (subject to KYC and shipping address).

## Subscription lifecycle policy

- Pre-created persistent Prices on the platform account (`STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_SCALE`), billed with `customer_account` on Accounts v2.
- **Pre-store Checkout:** completing Checkout before creating a store upserts `pending_subscriptions` (keyed by `subscription_id`); `POST /api/merchant/stores` consumes that subscription without creating a second subscription or charge, and is idempotent by `stripeSubscriptionId` / `checkoutSessionId` (safe to retry on timeout or slug conflict).
- **Paid → Paid plan changes** update the existing subscription item's `price` (`proration_behavior: 'create_prorations'`), never a new subscription or Checkout.
- **Free → Paid (or canceled reactivation)** requires a new Stripe Checkout subscription session (`POST /api/merchant/subscription-checkout` with `storeId`, then `/plan` with `subscriptionSessionId`).
- **Cancel / Resume:** `cancel` sets `cancel_at_period_end: true` on Stripe and locally; storefront **stays live** until period end. `resume` clears the flag.
- **Paid → Free:** schedules `cancel_at_period_end: true` + `metadata.downgradeToFree: 'true'`; on `customer.subscription.deleted` (after a fresh `subscriptions.retrieve` check) the store downgrades to `free`.
- **Dunning (`past_due` / `unpaid`):** store `subscriptionStatus` becomes `'past_due'` while `status` **stays `'live'`** during Stripe's dunning grace period; `invoice.payment_failed` does not pause the store.
- **`incomplete`:** never activates a paid store — tracked in `pending_subscriptions` with status `'incomplete'`. Final `canceled` / `incomplete_expired` on a paid store pauses it (`subscriptionStatus: 'canceled'`, `status: 'paused'`), and never auto-reactivates on later stale events.
- **Webhook ordering & freshness:** handlers never order by `event.created`. Non-`deleted` lifecycle webhooks retrieve the fresh subscription and act on fresh state (`fresh === null` → ignore; `deleted` with fresh non-canceled status → sync fresh, fresh wins over stale `deleted`). Status transitions use compare-and-set logic.

## Tax (Stripe Tax)

- SaaS Prices are created with `tax_code: 'txcd_10103001'` (SaaS) and `tax_behavior: 'exclusive'`.
- Subscriptions are created with `automatic_tax: { enabled: false }` and **no tax registrations** are created.
- `head_office` is intentionally left untouched. **Before enabling `automatic_tax` in production:** set your business address (`head_office`) in Stripe Tax settings and configure threshold monitoring so you only collect tax once registered in applicable jurisdictions.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars
chmod 600 .dev.vars
npm run db:migrations:local
npm run dev
```

Fill in `.dev.vars` (gitignored, mode `0600`; all variables are listed in `.dev.vars.example`):

```dotenv
DEV_MODE=true
APP_URL=http://localhost:5173
SESSION_SECRET=<at least 32 random characters>
STRIPE_SECRET_KEY=<sandbox/test key>
STRIPE_PUBLISHABLE_KEY=<sandbox/test publishable key>
STRIPE_WEBHOOK_SECRET=<whsec_ from stripe listen --print-secret>
STRIPE_PRICE_STARTER=<price_...>
STRIPE_PRICE_GROWTH=<price_...>
STRIPE_PRICE_SCALE=<price_...>
STRIPE_DEPOSIT_PRODUCT_ID=<prod_...>
STRIPE_PORTAL_CONFIGURATION_ID=<bpc_...>
```

With `DEV_MODE=true`, local development seeds demo accounts and three starter storefronts:

| Role | Email | Password |
| --- | --- | --- |
| Merchant | `merchant@grailrip.io` | `merchant123` |
| Collector | `ash.collector@grailrip.io` | `collector123` |

Seeded storefronts: `/s/grailrip`, `/s/prism-vault`, `/s/pallet-drops`. Demo login buttons and free test credits are **only** available when `DEV_MODE=true`. Preview checkout (`cs_dev_...`) is only used when `STRIPE_SECRET_KEY` is **empty** in `DEV_MODE`; when a Stripe key is set (including a sandbox `sk_test_` key), real Stripe sandbox Checkout/Connect calls are made.

### Local webhooks with the official Stripe CLI

A pinned Stripe CLI (v1.57.0) is available in `.tools/` (gitignored). Run `stripe listen` in separate terminals and forward to the Vite dev server on port `5173`:

1. Set `STRIPE_SECRET_KEY` and `STRIPE_PUBLISHABLE_KEY` in `.dev.vars` to your sandbox/test keys.
2. Print the CLI signing secret for your sandbox key and put it in `STRIPE_WEBHOOK_SECRET` in `.dev.vars` (without printing it in shared logs):
   ```bash
   ./.tools/stripe listen --api-key "$STRIPE_SECRET_KEY" --print-secret
   ```
   The `whsec_...` secret printed by `stripe listen` must match `STRIPE_WEBHOOK_SECRET` used by `npm run dev`. Always pass the same `--api-key "$STRIPE_SECRET_KEY"` to `listen` (the default CLI login key may belong to a different account/sandbox and produce a different `whsec_...`).
3. Start forwarding. Stripe CLI v1.57+ does **not** allow snapshot and thin (`v2.*`) events on the same `listen` process ("cannot forward both snapshot and thin events to the same destination"), so run **two** `stripe listen` processes in separate terminals pointed at the same URL. Both share the same signing secret from step 2. Pass explicit `--events` lists on both: `--all-thin` only subscribes to CLI-supported event types for remote destinations.

   Terminal A — snapshot events (do **not** subscribe to `transfer.failed`: it is unsupported/deprecated for v2 recipient transfer flows; `transfer.updated` and `transfer.reversed` are handled instead):

   ```bash
   ./.tools/stripe listen \
     --api-key "$STRIPE_SECRET_KEY" \
     --forward-to localhost:5173/api/stripe/webhook \
     --events "checkout.session.completed,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed,checkout.session.expired,invoice.paid,invoice.payment_failed,customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,account.updated,charge.refunded,charge.dispute.created,charge.dispute.closed,transfer.reversed,transfer.updated,payout.failed,radar.early_fraud_warning.created"
   ```

   Terminal B — thin v2 Connect account events:

   ```bash
   ./.tools/stripe listen \
     --api-key "$STRIPE_SECRET_KEY" \
     --forward-to localhost:5173/api/stripe/webhook \
     --events "v2.core.account.updated,v2.core.account[configuration.recipient].updated,v2.core.account[configuration.recipient].capability_status_updated,v2.core.account[configuration.customer].updated"
   ```

   The handler routes `v2.*` / `v2.core.event_notification` payloads to thin verification and everything else to snapshot HMAC verification, ignores event types it doesn't act on, and deduplicates by event ID.

4. In another terminal: `npm run dev` (serves on `http://localhost:5173`).

Local checks:

```bash
npm run typecheck
npm test
npm run build
```

## Stripe Accounts v2, KYC & Connect onboarding notes

- **One shared Accounts v2 `acct_` per user** (`user.stripeConnectAccountId`) is reused for `configuration.customer` (SaaS Customer Portal sessions use `customer_account` + `configuration: bpc_...`) and `configuration.recipient` payouts.
- **`losses_collector: 'stripe'` requires `configuration.merchant` too** when `configuration.customer` is combined on the same v2 account. Our recipient update requests `customer`, `merchant`, and `recipient` configurations together with `stripe_balance.stripe_transfers` requested.
- **Each user must finish Stripe-hosted onboarding and KYC** (`POST /api/stripe/connect` → `accountLinks.create` → `onboardingUrl`) before `stripe_transfers` becomes `'active'`. Transfers to accounts without `isRecipientTransfersActive` are queued (merchant payouts) or rejected cleanly (wallet withdrawals — no wallet debit on gate failure).
- **Connect return URLs** redirect back to `/?view=studio&connect=returned` or `/?connect=returned` (and `connect=refresh` for expired onboarding links). The SPA refreshes `/api/me` and flushes pending merchant payouts when `account.updated` / thin `v2.core.account*` events arrive.
- **Customer Portal** (`POST /api/merchant/billing-portal`) creates sessions with `customer_account` and `configuration` (no legacy `customer` parameter).

## Production setup

### 1. Apply D1 migrations

The D1 database `open-rip-db` is bound as `DB` in `cloudflare.config.ts`:

```bash
npm run db:migrations:remote
```

### 2. Configure Worker secrets

Set all Stripe bindings declared in `cloudflare.config.ts` as Worker secrets for production:

```bash
cf workers secrets update SESSION_SECRET --worker open-rip               # 32+ random chars
cf workers secrets update DEV_MODE --worker open-rip                     # false
cf workers secrets update APP_URL --worker open-rip                      # https://your-domain.com
cf workers secrets update ADMIN_PASSCODE --worker open-rip               # strong admin passcode
cf workers secrets update STRIPE_SECRET_KEY --worker open-rip            # live or sandbox sk_ / rk_
cf workers secrets update STRIPE_PUBLISHABLE_KEY --worker open-rip
cf workers secrets update STRIPE_WEBHOOK_SECRET --worker open-rip        # snapshot endpoint signing secret
cf workers secrets update STRIPE_V2_WEBHOOK_SECRET --worker open-rip     # thin v2 Event Destination signing secret (optional; falls back to STRIPE_WEBHOOK_SECRET)
cf workers secrets update STRIPE_PRICE_STARTER --worker open-rip
cf workers secrets update STRIPE_PRICE_GROWTH --worker open-rip
cf workers secrets update STRIPE_PRICE_SCALE --worker open-rip
cf workers secrets update STRIPE_DEPOSIT_PRODUCT_ID --worker open-rip
cf workers secrets update STRIPE_PORTAL_CONFIGURATION_ID --worker open-rip
```

Optional secrets: `TCGPLAYER_PUBLIC_KEY`, `TCGPLAYER_PRIVATE_KEY`, `SHIPPO_API_KEY`.

To set many at once, pass `--secrets-file <json>` to `cf deploy` or use `cf workers secrets bulk-edit`. Prefer a **restricted API key (`rk_live_...`)** over a full-access secret key where practical; full-access `sk_` keys pasted into chat should be rotated, and note Stripe MCP stops accepting full-access `sk_` keys after **Jan 11, 2027**.

### 3. Deploy

```bash
npm run deploy
```

After deploy, verify production DEV gating:

```bash
curl https://your-domain.com/api/health
curl -X POST https://your-domain.com/api/auth/demo-collector   # 404
curl -X POST https://your-domain.com/api/debug/test-credit     # 404
```

### 4. Stripe webhook endpoint

Create a webhook endpoint in the Stripe Dashboard pointing at `https://your-domain.com/api/stripe/webhook`. Subscribe to these **snapshot** events:

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`
- `invoice.paid`, `invoice.payment_failed`
- `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`
- `account.updated`
- `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`
- `transfer.reversed`, `transfer.updated` (do **not** subscribe to `transfer.failed`)
- `payout.failed` (only acted upon if our own metadata matches)
- `radar.early_fraud_warning.created` (log-only)

And these **thin (Accounts v2)** events (so recipient capability changes trigger queued merchant payout flushes):

- `v2.core.account.updated`
- `v2.core.account[configuration.recipient].updated`
- `v2.core.account[configuration.recipient].capability_status_updated`

A v1 webhook endpoint (`we_...`) accepts snapshot events only. Create a separate thin v2 **Event Destination** (`ed_...`, `event_payload: 'thin'`, `webhook_endpoint.url` pointing at the same `/api/stripe/webhook` URL) with the thin event types above; set its `webhook_endpoint.signing_secret` as `STRIPE_V2_WEBHOOK_SECRET` (it defaults to `STRIPE_WEBHOOK_SECRET` if unset). Set the v1 endpoint's signing secret (`whsec_...`) as `STRIPE_WEBHOOK_SECRET`. Verification always runs on the **raw request body** (`constructEventAsync` for snapshot events via `Stripe.createSubtleCryptoProvider()`, `parseEventNotificationAsync` for thin v2 events).

Webhook guarantees:
- Events are deduplicated atomically in `stripe_events` (`INSERT OR IGNORE`). Handler failures delete the dedupe row and return `500 WEBHOOK_PROCESSING_FAILED` so Stripe's retry succeeds; already-completed effects are guarded by ledger reference IDs, `stripe_payments.redeemed` CAS, and status CAS (never ordered by `event.created`).
- Webhook handlers re-retrieve fresh Stripe objects (`subscriptions.retrieve`, `transfers.retrieve`, etc.) and match strictly by our own metadata / Stripe IDs.
- Browser post-checkout confirmation and webhooks both call the same idempotent fulfillment helpers (`fulfillDeposit`, `fulfillStoreReserve`, `consumeSingleRipPayment`, `applySubscriptionToStore`) so arriving in either order never double-credits a wallet, double-creates an invoice, or double-rips a pack.

### 5. Custom domains and SEO

Each merchant store is served at `/s/:slug`, with per-store `<title>`, `<meta name="description">`, canonical URL, Open Graph tags, and `<meta name="grailrip-store-slug">` injected into the HTML by the Worker. A custom domain attached to the Worker resolves the store by `custom_domain` and returns a 404 with SEO-safe HTML if no live store matches.

## Security & legal notes

- Sessions are revocable D1 rows; cookies are `HttpOnly`, `SameSite=Lax`, `Secure` on HTTPS, and never exposed to JavaScript. Never expose `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` to the browser.
- Production state-changing requests are rejected unless the `Origin` matches `APP_URL`.
- Never enable `DEV_MODE=true` in production: it seeds demo accounts, demo login endpoints, and free test credits.
- First-run admin claiming (`/api/auth/admin-claim`) is DEV-only; production requires the `ADMIN_PASSCODE` secret.
- **Money-transmission caveat:** GrailRip's model holds user funds in withdrawable wallet balances, credits buyback proceeds and free-tier creator commissions, and pays out via Stripe Connect transfers. Operating a withdrawable stored-value / cash-out wallet can constitute money transmission (FinCEN MSB registration and/or state money transmitter licenses) and imposes consumer-protection, KYC/AML, and sanctions obligations beyond Stripe's own Managed Risk checks. Obtain qualified payments counsel and compliance review before enabling live buyback cash-outs and commission withdrawals in production.
