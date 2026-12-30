import Stripe from 'stripe';
import { randomId } from './auth.ts';
import type { AppConfig } from './env.ts';
import type { PlanTier, SubscriptionStatus } from './types.ts';

const V2_ACCOUNT_INCLUDE: Array<'configuration.customer' | 'configuration.merchant' | 'configuration.recipient'> = [
  'configuration.customer',
  'configuration.merchant',
  'configuration.recipient',
];

/** Stripe API 2026 moved period end onto subscription items. */
export function subscriptionPeriodEnd(subscription: Stripe.Subscription): number | null {
  const items = (subscription as unknown as {
    items?: { data?: Array<{ current_period_end?: number }> };
  }).items;
  const ends = (items?.data || [])
    .map((item) => item.current_period_end)
    .filter((n): n is number => typeof n === 'number');
  if (ends.length > 0) return Math.max(...ends);
  const legacy = (subscription as unknown as { current_period_end?: number }).current_period_end;
  return typeof legacy === 'number' ? legacy : null;
}

export function invoiceSubscriptionId(invoice: Stripe.Invoice): string | null {
  const parent = invoice.parent;
  if (parent?.type === 'subscription_details' && parent.subscription_details) {
    const sub = parent.subscription_details.subscription;
    return typeof sub === 'string' ? sub : sub?.id ?? null;
  }
  const legacy = (invoice as unknown as { subscription?: string | { id: string } | null }).subscription;
  return typeof legacy === 'string' ? legacy : legacy?.id ?? null;
}

export function invoiceAmountCents(invoice: Stripe.Invoice): number {
  const amountPaid = (invoice as unknown as { amount_paid?: number }).amount_paid;
  if (typeof amountPaid === 'number' && amountPaid > 0) return amountPaid;
  return typeof invoice.total === 'number' ? invoice.total : 0;
}

/**
 * Maps a Stripe subscription status to our SaaS subscription status.
 * Returns null for `incomplete`: an unactivated subscription must NEVER activate a store.
 */
export function mapSubscriptionStatus(status: Stripe.Subscription.Status): SubscriptionStatus | null {
  if (status === 'active') return 'active';
  if (status === 'trialing') return 'trialing';
  if (status === 'past_due' || status === 'unpaid') return 'past_due';
  if (status === 'canceled' || status === 'incomplete_expired') return 'canceled';
  return null;
}

export function isSubscriptionActive(status: Stripe.Subscription.Status): boolean {
  return status === 'active' || status === 'trialing';
}

export function resolvePlanTierFromSubscription(
  config: AppConfig,
  subscription: Stripe.Subscription
): Exclude<PlanTier, 'free'> | null {
  const priceId = subscription.items?.data?.[0]?.price?.id;
  if (priceId) {
    if (config.stripePrices.starter && priceId === config.stripePrices.starter) return 'starter';
    if (config.stripePrices.growth && priceId === config.stripePrices.growth) return 'growth';
    if (config.stripePrices.scale && priceId === config.stripePrices.scale) return 'scale';
  }
  const metaTier = subscription.metadata?.planTier;
  if (metaTier === 'starter' || metaTier === 'growth' || metaTier === 'scale') return metaTier;
  return null;
}

export function isRealStripeSubscriptionId(id?: string): id is string {
  return Boolean(id && !id.startsWith('sub_dev_') && !id.startsWith('sub_free_'));
}

/** Platform-managed Stripe client. Merchant BYOK keys are retired and never accepted. */
export function getStripe(config: AppConfig): Stripe | null {
  const key = (config.stripeSecretKey || '').trim();
  if (!key) return null;
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
  });
}

export function requireStripe(config: AppConfig): Stripe {
  const stripe = getStripe(config);
  if (!stripe) {
    throw new Error('STRIPE_NOT_CONFIGURED');
  }
  return stripe;
}

/** Verify snapshot Stripe webhook signature using WebCrypto (required in Workers runtime). */
export async function constructWebhookEvent(config: AppConfig, rawBody: string, signature: string) {
  const stripe = requireStripe(config);
  if (!config.stripeWebhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET_NOT_CONFIGURED');
  }
  return stripe.webhooks.constructEventAsync(
    rawBody,
    signature,
    config.stripeWebhookSecret,
    undefined,
    Stripe.createSubtleCryptoProvider()
  );
}

/** Verify a v2 thin event notification using WebCrypto (event destinations have their own secret). */
export async function constructEventNotification(config: AppConfig, rawBody: string, signature: string) {
  const stripe = requireStripe(config);
  const secret = config.stripeWebhookSecretV2 || config.stripeWebhookSecret;
  if (!secret) {
    throw new Error('STRIPE_WEBHOOK_SECRET_NOT_CONFIGURED');
  }
  return stripe.parseEventNotificationAsync(
    rawBody,
    signature,
    secret,
    undefined,
    Stripe.createSubtleCryptoProvider()
  );
}

export async function createPaymentCheckout(params: {
  config: AppConfig;
  userEmail: string;
  userId: string;
  amountCents: number;
  purpose: 'deposit' | 'single_rip' | 'store_reserve' | 'free_play_claim';
  storeId?: string;
  storeSlug?: string;
  storeName?: string;
  groupId?: number;
  pullId?: string;
  claimCardName?: string;
  idempotencyKey?: string;
}): Promise<{ mode: 'live_stripe'; sessionId: string; checkoutUrl: string }> {
  const stripe = requireStripe(params.config);
  const label =
    params.purpose === 'single_rip'
      ? `${params.storeName || 'GrailRip'} Digital Pack Rip`
      : params.purpose === 'store_reserve'
        ? `${params.storeName || 'GrailRip'} Merchant Solvency Reserve Deposit`
        : params.purpose === 'free_play_claim'
          ? `Free Play Vault Claim · ${params.claimCardName || 'Trading Card'}`
          : 'GrailRip Wallet Deposit';

  const priceData: Stripe.Checkout.SessionCreateParams.LineItem.PriceData = {
    currency: 'usd',
    unit_amount: params.amountCents,
    ...(params.config.stripeDepositProductId
      ? { product: params.config.stripeDepositProductId }
      : {
          product_data: {
            name: label,
            description:
              params.purpose === 'single_rip'
                ? 'One live TCGplayer-indexed card pull with solvency-protected odds.'
                : params.purpose === 'store_reserve'
                  ? 'Merchant reserve capital backing instant buyback and fulfillment.'
                  : params.purpose === 'free_play_claim'
                    ? 'Claim a Free Play pull into your vault at its locked TCGplayer market value.'
                    : 'Wallet balance credit for pack rips and market buybacks.',
          },
        }),
  };

  const metadata: Record<string, string> = {
    userId: params.userId,
    purpose: params.purpose,
    amountCents: String(params.amountCents),
    storeId: params.storeId || '',
    groupId: params.groupId ? String(params.groupId) : '',
    pullId: params.pullId || '',
  };

  // Note: `{CHECKOUT_SESSION_ID}` must remain literal (unencoded) for Stripe template substitution.
  const successParams = [
    'stripe_session_id={CHECKOUT_SESSION_ID}',
    `purpose=${encodeURIComponent(params.purpose)}`,
  ];
  if (params.storeSlug) successParams.push(`storeSlug=${encodeURIComponent(params.storeSlug)}`);
  if (params.groupId) successParams.push(`groupId=${encodeURIComponent(String(params.groupId))}`);
  if (params.purpose === 'store_reserve' && params.storeId) {
    successParams.push(`storeId=${encodeURIComponent(params.storeId)}`);
  }
  if (params.purpose === 'free_play_claim' && params.pullId) {
    successParams.push(`pullId=${encodeURIComponent(params.pullId)}`);
  }

  const session = await stripe.checkout.sessions.create(
    {
      mode: 'payment',
      ui_mode: 'hosted_page',
      origin_context: 'web',
      integration_identifier: 'hosted_web_0001',
      customer_email: params.userEmail,
      client_reference_id: params.userId,
      line_items: [{ price_data: priceData, quantity: 1 }],
      metadata,
      payment_intent_data: { metadata },
      automatic_tax: { enabled: false },
      success_url: `${params.config.origin}/?${successParams.join('&')}`,
      cancel_url: `${params.config.origin}/?stripe_canceled=1`,
    },
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
  );

  if (!session.url) throw new Error('Stripe did not return a checkout URL.');
  return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
}

export async function createSubscriptionCheckout(params: {
  config: AppConfig;
  userEmail: string;
  userId: string;
  planTier: Exclude<PlanTier, 'free'>;
  customerAccountId: string;
  storeId?: string;
  idempotencyKey?: string;
}): Promise<{ mode: 'live_stripe'; sessionId: string; checkoutUrl: string }> {
  const stripe = requireStripe(params.config);
  const price = params.config.stripePrices[params.planTier];
  if (!price) throw new Error(`STRIPE_PRICE_NOT_CONFIGURED_${params.planTier.toUpperCase()}`);

  const metadata: Record<string, string> = {
    userId: params.userId,
    purpose: 'merchant_subscription',
    planTier: params.planTier,
    storeId: params.storeId || '',
  };

  const session = await stripe.checkout.sessions.create(
    {
      mode: 'subscription',
      ui_mode: 'hosted_page',
      origin_context: 'web',
      integration_identifier: 'hosted_web_0001',
      customer_account: params.customerAccountId,
      client_reference_id: params.userId,
      line_items: [{ price, quantity: 1 }],
      metadata,
      subscription_data: { metadata },
      automatic_tax: { enabled: false },
      success_url: `${params.config.origin}/?subscription_session_id={CHECKOUT_SESSION_ID}&view=studio${params.storeId ? `&store_id=${encodeURIComponent(params.storeId)}` : ''}`,
      cancel_url: `${params.config.origin}/?stripe_canceled=1&view=studio`,
    },
    params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
  );

  if (!session.url) throw new Error('Stripe did not return a checkout URL.');
  return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
}

export async function retrieveCheckoutSession(config: AppConfig, sessionId: string) {
  return requireStripe(config).checkout.sessions.retrieve(sessionId);
}

export async function retrieveV2Account(config: AppConfig, accountId: string) {
  const stripe = requireStripe(config);
  return stripe.v2.core.accounts.retrieve(accountId, { include: V2_ACCOUNT_INCLUDE });
}

export function isRecipientTransfersActive(account: Stripe.V2.Core.Account): boolean {
  return (
    account.configuration?.recipient?.applied === true &&
    account.configuration.recipient.capabilities?.stripe_balance?.stripe_transfers?.status === 'active'
  );
}

/**
 * Ensures the user's shared Accounts v2 account has `configuration.customer` applied so it
 * can be used as `customer_account` in Checkout and Customer Portal sessions.
 */
export async function ensureCustomerAccount(params: {
  config: AppConfig;
  userId: string;
  email: string;
  existingAccountId?: string;
}): Promise<{ accountId: string }> {
  const stripe = requireStripe(params.config);
  if (params.existingAccountId) {
    try {
      const existing = await retrieveV2Account(params.config, params.existingAccountId);
      if (existing.configuration?.customer?.applied) {
        return { accountId: existing.id };
      }
      const updated = await stripe.v2.core.accounts.update(
        existing.id,
        { configuration: { customer: {} }, include: V2_ACCOUNT_INCLUDE },
        { idempotencyKey: `acct_customer_cfg_${existing.id}` }
      );
      return { accountId: updated.id };
    } catch (err) {
      if (!isStripeMissingResourceError(err)) throw err;
    }
  }

  const created = await stripe.v2.core.accounts.create(
    {
      contact_email: params.email,
      display_name: params.email,
      identity: { country: 'US' },
      configuration: { customer: {} },
      metadata: { userId: params.userId },
      include: V2_ACCOUNT_INCLUDE,
    },
    { idempotencyKey: `acct_customer_${params.userId}` }
  );
  return { accountId: created.id };
}

/**
 * Upgrades/creates the user's shared Accounts v2 account to also carry `recipient` (and `merchant`
 * — required under Managed Risk when losses_collector is 'stripe' alongside customer+recipient)
 * and requests `stripe_balance.stripe_transfers`.
 */
export async function ensureRecipientAccount(params: {
  config: AppConfig;
  userId: string;
  email: string;
  existingAccountId?: string;
}): Promise<{ account: Stripe.V2.Core.Account; accountId: string; payoutsEnabled: boolean }> {
  const stripe = requireStripe(params.config);
  let accountId = params.existingAccountId;
  if (accountId) {
    try {
      await retrieveV2Account(params.config, accountId);
    } catch (err) {
      if (!isStripeMissingResourceError(err)) throw err;
      accountId = undefined;
    }
  }
  if (!accountId) {
    const customer = await ensureCustomerAccount({ ...params, existingAccountId: undefined });
    accountId = customer.accountId;
  }

  const recipientParams: Stripe.V2.Core.AccountUpdateParams = {
    dashboard: 'express',
    defaults: {
      responsibilities: { fees_collector: 'application', losses_collector: 'stripe' },
    },
    configuration: {
      customer: {},
      merchant: {},
      recipient: {
        capabilities: {
          stripe_balance: { stripe_transfers: { requested: true } },
        },
      },
    },
    include: V2_ACCOUNT_INCLUDE,
  };

  const account = await stripe.v2.core.accounts.update(accountId, recipientParams);
  return { account, accountId: account.id, payoutsEnabled: isRecipientTransfersActive(account) };
}

export async function createAccountOnboardingLink(
  config: AppConfig,
  accountId: string,
  options?: { returnUrl?: string; refreshUrl?: string }
): Promise<string> {
  const stripe = requireStripe(config);
  const link = await stripe.v2.core.accountLinks.create({
    account: accountId,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: {
        refresh_url: options?.refreshUrl || `${config.origin}/?view=studio&connect=refresh`,
        return_url: options?.returnUrl || `${config.origin}/?view=studio&connect=returned`,
      },
    },
  });
  return link.url;
}

export async function createRecipientTransfer(params: {
  config: AppConfig;
  destinationAccountId: string;
  amountCents: number;
  description: string;
  metadata: Record<string, string>;
  idempotencyKey: string;
  transferGroup?: string;
}): Promise<string> {
  const stripe = requireStripe(params.config);
  const transfer = await stripe.transfers.create(
    {
      amount: params.amountCents,
      currency: 'usd',
      destination: params.destinationAccountId,
      description: params.description,
      metadata: params.metadata,
      ...(params.transferGroup ? { transfer_group: params.transferGroup } : {}),
    },
    { idempotencyKey: params.idempotencyKey }
  );
  return transfer.id;
}

export type TransferErrorClass = 'capability_pending' | 'permanent_failure' | 'ambiguous';

export function classifyTransferError(err: unknown): TransferErrorClass {
  const e = err as { code?: string; statusCode?: number; type?: string } | null;
  if (e?.code === 'insufficient_capabilities_for_transfer') return 'capability_pending';
  if (typeof e?.statusCode === 'number' && e.statusCode >= 400 && e.statusCode < 500) {
    return 'permanent_failure';
  }
  if (e?.type === 'StripeInvalidRequestError') return 'permanent_failure';
  return 'ambiguous';
}

export function isStripeMissingResourceError(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null;
  return e?.code === 'resource_missing' || e?.statusCode === 404;
}

export async function createBillingPortalSession(
  config: AppConfig,
  customerAccountId: string,
  returnUrl: string
): Promise<string> {
  const stripe = requireStripe(config);
  const session = await stripe.billingPortal.sessions.create({
    customer_account: customerAccountId,
    ...(config.stripePortalConfigurationId ? { configuration: config.stripePortalConfigurationId } : {}),
    return_url: returnUrl,
  });
  return session.url;
}

export function devPreviewSessionId(kind: 'deposit' | 'single_rip' | 'subscription' | 'store_reserve' | 'free_play_claim'): string {
  return `cs_dev_${kind}_${randomId('')}`;
}

/** Best-effort refund of a duplicate/unclaimable payment intent (runs outside store locks). */
export async function refundPaymentIntent(
  config: AppConfig,
  paymentIntentId: string,
  reasonTag: string,
  idempotencyKey?: string
): Promise<boolean> {
  try {
    const stripe = requireStripe(config);
    await stripe.refunds.create(
      {
        payment_intent: paymentIntentId,
        reason: 'duplicate',
        metadata: { reasonTag },
      },
      { idempotencyKey: idempotencyKey || `refund_${reasonTag}_${paymentIntentId}` }
    );
    return true;
  } catch (err) {
    console.warn(`Stripe auto-refund failed for ${paymentIntentId} (${reasonTag}):`, (err as Error).message);
    return false;
  }
}
