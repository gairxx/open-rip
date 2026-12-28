import Stripe from 'stripe';
import { randomId } from './auth.ts';
import type { AppConfig } from './env.ts';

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

export function getStripe(config: AppConfig, secretKey?: string): Stripe | null {
  const key = (secretKey || config.stripeSecretKey || '').trim();
  if (!key) return null;
  return new Stripe(key, {
    httpClient: Stripe.createFetchHttpClient(),
  });
}

export function requireStripe(config: AppConfig, secretKey?: string): Stripe {
  const stripe = getStripe(config, secretKey);
  if (!stripe) {
    throw new Error('STRIPE_NOT_CONFIGURED');
  }
  return stripe;
}

/** Verify Stripe webhook signature using WebCrypto (required in Workers runtime). */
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

export async function createPaymentCheckout(params: {
  config: AppConfig;
  stripeSecretKey?: string;
  userEmail: string;
  userId: string;
  amountCents: number;
  purpose: 'deposit' | 'single_rip' | 'store_reserve';
  storeId?: string;
  storeName?: string;
  groupId?: number;
}): Promise<{ mode: 'live_stripe'; sessionId: string; checkoutUrl: string }> {
  const stripe = requireStripe(params.config, params.stripeSecretKey);
  const label =
    params.purpose === 'single_rip'
      ? `${params.storeName || 'GrailRip'} Digital Pack Rip`
      : params.purpose === 'store_reserve'
        ? `${params.storeName || 'GrailRip'} Merchant Solvency Reserve Deposit`
        : 'GrailRip Wallet Deposit';

  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer_email: params.userEmail,
    client_reference_id: params.userId,
    line_items: [
      {
        price_data: {
          currency: 'usd',
          product_data: {
            name: `${label} ($${(params.amountCents / 100).toFixed(2)})`,
            description:
              params.purpose === 'single_rip'
                ? 'One live TCGplayer-indexed card pull with solvency-protected odds.'
                : params.purpose === 'store_reserve'
                  ? 'Merchant reserve capital backing instant buyback and fulfillment.'
                  : 'Wallet balance credit for pack rips and market buybacks.',
          },
          unit_amount: params.amountCents,
        },
        quantity: 1,
      },
    ],
    metadata: {
      userId: params.userId,
      purpose: params.purpose,
      amountCents: String(params.amountCents),
      storeId: params.storeId || '',
      groupId: params.groupId ? String(params.groupId) : '',
    },
    payment_intent_data: {
      metadata: {
        userId: params.userId,
        purpose: params.purpose,
        storeId: params.storeId || '',
      },
    },
    success_url: `${params.config.origin}/?stripe_session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${params.config.origin}/?stripe_canceled=1`,
  });

  if (!session.url) throw new Error('Stripe did not return a checkout URL.');
  return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
}

export async function createSubscriptionCheckout(params: {
  config: AppConfig;
  userEmail: string;
  userId: string;
  planTier: string;
  planName: string;
  monthlyPriceCents: number;
  storeName: string;
  storeId?: string;
}): Promise<{ mode: 'live_stripe'; sessionId: string; checkoutUrl: string }> {
  const stripe = requireStripe(params.config);
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer_email: params.userEmail,
    client_reference_id: params.userId,
    line_items: [
      {
        price_data: {
          currency: 'usd',
          recurring: { interval: 'month' },
          product_data: {
            name: `GrailRip ${params.planName} Plan`,
            description: `Monthly SaaS platform subscription for ${params.storeName}`,
          },
          unit_amount: params.monthlyPriceCents,
        },
        quantity: 1,
      },
    ],
    metadata: {
      userId: params.userId,
      purpose: 'merchant_subscription',
      planTier: params.planTier,
      storeId: params.storeId || '',
    },
    subscription_data: {
      metadata: {
        userId: params.userId,
        purpose: 'merchant_subscription',
        planTier: params.planTier,
        storeId: params.storeId || '',
      },
    },
    success_url: `${params.config.origin}/?subscription_session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${params.config.origin}/?view=studio`,
  });

  if (!session.url) throw new Error('Stripe did not return a checkout URL.');
  return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
}

export async function retrieveCheckoutSession(config: AppConfig, sessionId: string, stripeSecretKey?: string) {
  return requireStripe(config, stripeSecretKey).checkout.sessions.retrieve(sessionId);
}

/** Create/retrieve a Stripe Connect Express account for collector payouts. */
export async function ensureConnectAccount(params: {
  config: AppConfig;
  userId: string;
  email: string;
  existingAccountId: string;
}): Promise<{ accountId: string; onboardingUrl: string | null; payoutsEnabled: boolean }> {
  const stripe = requireStripe(params.config);
  let accountId = params.existingAccountId;
  if (!accountId) {
    const account = await stripe.accounts.create({
      type: 'express',
      email: params.email,
      capabilities: { transfers: { requested: true } },
      metadata: { userId: params.userId },
    });
    accountId = account.id;
  }

  const account = await stripe.accounts.retrieve(accountId);
  const payoutsEnabled = Boolean(account.payouts_enabled && account.charges_enabled);
  let onboardingUrl: string | null = null;
  if (!payoutsEnabled) {
    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: `${params.config.origin}/?view=studio`,
      return_url: `${params.config.origin}/?view=studio&connect=returned`,
      type: 'account_onboarding',
    });
    onboardingUrl = link.url;
  }
  return { accountId, onboardingUrl, payoutsEnabled };
}

export async function createPayoutTransfer(params: {
  config: AppConfig;
  destinationAccountId: string;
  amountCents: number;
  withdrawalId: string;
}): Promise<string> {
  const stripe = requireStripe(params.config);
  const transfer = await stripe.transfers.create(
    {
      amount: params.amountCents,
      currency: 'usd',
      destination: params.destinationAccountId,
      description: `GrailRip wallet payout ${params.withdrawalId}`,
    },
    { idempotencyKey: `wd_${params.withdrawalId}` }
  );
  return transfer.id;
}

export function devPreviewSessionId(kind: 'deposit' | 'single_rip' | 'subscription' | 'store_reserve'): string {
  return `cs_dev_${kind}_${randomId('')}`;
}
