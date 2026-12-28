import { Hono } from 'hono';
import type Stripe from 'stripe';
import { randomId } from '../auth.ts';
import { mutateStore } from '../db.ts';
import { AppError, type AppEnv } from '../security.ts';
import { constructWebhookEvent, invoiceSubscriptionId, requireStripe, subscriptionPeriodEnd } from '../stripe.ts';
import {
  fulfillDeposit,
  fulfillSingleRipPaymentWebhook,
  fulfillStoreReserve,
  markStripeEventProcessed,
  recordStripeEventType,
  type VerifiedPayment,
} from '../stripe-fulfillment.ts';
import type { PlanTier, SubscriptionInvoice } from '../types.ts';

export const webhookRoutes = new Hono<AppEnv>();

function metadataString(obj: { metadata?: Stripe.Metadata | null }, key: string): string {
  return String(obj.metadata?.[key] || '');
}

async function handlePaymentCheckout(db: D1Database, session: Stripe.Checkout.Session) {
  const paymentIntentId =
    typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id;
  const purpose = metadataString(session, 'purpose');
  const userId = metadataString(session, 'userId') || session.client_reference_id || '';
  const amountCents = session.amount_total ?? 0;
  if (!paymentIntentId || !userId || amountCents <= 0) return;
  if (purpose !== 'deposit' && purpose !== 'single_rip' && purpose !== 'store_reserve') return;

  const payment: VerifiedPayment = {
    paymentIntentId,
    sessionId: session.id,
    userId,
    amountCents,
    purpose,
    storeId: metadataString(session, 'storeId') || undefined,
    groupId: metadataString(session, 'groupId')
      ? Number(metadataString(session, 'groupId'))
      : undefined,
  };

  if (purpose === 'deposit') {
    await fulfillDeposit(db, payment);
  } else if (purpose === 'single_rip') {
    await fulfillSingleRipPaymentWebhook(db, payment);
  } else if (purpose === 'store_reserve') {
    await fulfillStoreReserve(db, payment);
  }
}

async function handleSubscriptionCheckout(
  db: D1Database,
  session: Stripe.Checkout.Session,
  config: ReturnType<typeof import('../env.ts').getConfig>
) {
  const subscriptionId =
    typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  const planTier = metadataString(session, 'planTier') as PlanTier;
  const userId = metadataString(session, 'userId') || session.client_reference_id || '';
  const storeId = metadataString(session, 'storeId') || undefined;
  if (!subscriptionId || !userId || !planTier) return;

  const stripe = requireStripe(config);
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const periodSeconds = subscriptionPeriodEnd(subscription);
  if (!periodSeconds) return;
  const periodEnd = new Date(periodSeconds * 1000).toISOString();
  const status = mapSubscriptionStatus(subscription.status);
  const amountCents = session.amount_total ?? 0;
  const stripeInvoiceId =
    typeof session.invoice === 'string' ? session.invoice : session.invoice?.id || `in_${randomId('')}`;

  await mutateStore(db, (store) => {
    const target =
      (storeId ? store.stores.find((s) => s.id === storeId) : null) ||
      store.stores.find((s) => s.ownerId === userId);
    if (!target) return;

    target.planTier = planTier;
    target.subscriptionStatus = status;
    target.status = status === 'canceled' ? 'paused' : 'live';
    target.stripeSubscriptionId = subscriptionId;
    target.currentPeriodEnd = periodEnd;
    target.updatedAt = new Date().toISOString();

    if (status === 'active' && amountCents > 0) {
      const invoice: SubscriptionInvoice = {
        id: `inv_${randomId('')}`,
        storeId: target.id,
        ownerId: target.ownerId,
        planTier,
        amountCents,
        status: 'paid',
        stripeInvoiceId,
        periodStart: new Date().toISOString(),
        periodEnd,
        createdAt: new Date().toISOString(),
      };
      if (!store.invoices.some((i) => i.stripeInvoiceId === stripeInvoiceId)) {
        store.invoices.unshift(invoice);
      }
      if (!store.ledger.some((l) => l.referenceId === stripeInvoiceId)) {
        store.ledger.unshift({
          id: `led_${randomId('')}`,
          storeId: target.id,
          type: 'subscription_charge',
          amountCents,
          userId: target.ownerId,
          referenceId: stripeInvoiceId,
          description: `${planTier} monthly SaaS subscription for ${target.name}`,
          createdAt: new Date().toISOString(),
        });
      }
    }
  });
}

function mapSubscriptionStatus(status: Stripe.Subscription.Status) {
  if (status === 'trialing') return 'trialing' as const;
  if (status === 'past_due' || status === 'unpaid') return 'past_due' as const;
  if (status === 'canceled' || status === 'incomplete_expired') return 'canceled' as const;
  return 'active' as const;
}

async function handleInvoicePaid(db: D1Database, invoice: Stripe.Invoice) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  if (!subscriptionId) return;
  const periodEnd = new Date((invoice.lines?.data?.[0]?.period?.end || 0) * 1000);
  await mutateStore(db, (store) => {
    const target = store.stores.find((s) => s.stripeSubscriptionId === subscriptionId);
    if (!target) return;
    target.subscriptionStatus = 'active';
    target.status = 'live';
    if (!Number.isNaN(periodEnd.getTime()) && periodEnd.getTime() > 0) {
      target.currentPeriodEnd = periodEnd.toISOString();
    }
    target.updatedAt = new Date().toISOString();
    if (invoice.amount_paid > 0 && !store.invoices.some((i) => i.stripeInvoiceId === invoice.id)) {
      store.invoices.unshift({
        id: `inv_${randomId('')}`,
        storeId: target.id,
        ownerId: target.ownerId,
        planTier: target.planTier,
        amountCents: invoice.amount_paid,
        status: 'paid',
        stripeInvoiceId: invoice.id,
        periodStart: new Date().toISOString(),
        periodEnd: target.currentPeriodEnd,
        createdAt: new Date().toISOString(),
      });
    }
  });
}

async function handleSubscriptionLifecycle(
  db: D1Database,
  subscription: Stripe.Subscription,
  deleted: boolean
) {
  const status = deleted ? ('canceled' as const) : mapSubscriptionStatus(subscription.status);
  await mutateStore(db, (store) => {
    const target = store.stores.find((s) => s.stripeSubscriptionId === subscription.id);
    if (!target) return;
    target.subscriptionStatus = status;
    target.status = status === 'canceled' || status === 'past_due' ? 'paused' : 'live';
    const periodSeconds = subscriptionPeriodEnd(subscription);
    if (periodSeconds) {
      target.currentPeriodEnd = new Date(periodSeconds * 1000).toISOString();
    }
    target.updatedAt = new Date().toISOString();
  });
}

webhookRoutes.post('/api/stripe/webhook', async (c) => {
  const config = c.get('config');
  if (!config.stripeSecretKey || !config.stripeWebhookSecret) {
    throw new AppError(503, 'Stripe webhooks are not configured.', 'STRIPE_NOT_CONFIGURED');
  }
  const signature = c.req.header('Stripe-Signature');
  if (!signature) throw new AppError(400, 'Missing Stripe-Signature header.', 'INVALID_SIGNATURE');

  const rawBody = await c.req.text();
  let event: Stripe.Event;
  try {
    event = await constructWebhookEvent(config, rawBody, signature);
  } catch (err) {
    console.warn('Stripe webhook signature verification failed', err);
    throw new AppError(400, 'Invalid Stripe webhook signature.', 'INVALID_SIGNATURE');
  }

  const fresh = await markStripeEventProcessed(c.env.DB, event.id);
  if (!fresh) {
    return c.json({ received: true, duplicate: true });
  }
  await recordStripeEventType(c.env.DB, event.id, event.type);

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'payment' && session.payment_status === 'paid') {
          await handlePaymentCheckout(c.env.DB, session);
        } else if (session.mode === 'subscription') {
          await handleSubscriptionCheckout(c.env.DB, session, config);
        }
        break;
      }
      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.mode === 'payment') await handlePaymentCheckout(c.env.DB, session);
        break;
      }
      case 'invoice.paid': {
        await handleInvoicePaid(c.env.DB, event.data.object as Stripe.Invoice);
        break;
      }
      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        const subscriptionId = invoiceSubscriptionId(event.data.object as Stripe.Invoice);
        if (subscriptionId) {
          await mutateStore(c.env.DB, (store) => {
            const target = store.stores.find((s) => s.stripeSubscriptionId === subscriptionId);
            if (target) {
              target.subscriptionStatus = 'past_due';
              target.status = 'paused';
              target.updatedAt = new Date().toISOString();
            }
          });
        }
        break;
      }
      case 'customer.subscription.updated': {
        await handleSubscriptionLifecycle(
          c.env.DB,
          event.data.object as Stripe.Subscription,
          false
        );
        break;
      }
      case 'customer.subscription.deleted': {
        await handleSubscriptionLifecycle(
          c.env.DB,
          event.data.object as Stripe.Subscription,
          true
        );
        break;
      }
      case 'account.updated': {
        const account = event.data.object as Stripe.Account;
        await mutateStore(c.env.DB, (store) => {
          const user = store.users.find((u) => u.stripeConnectAccountId === account.id);
          if (user) user.connectPayoutsEnabled = Boolean(account.payouts_enabled && account.charges_enabled);
        });
        break;
      }
      default:
        break;
    }
    return c.json({ received: true });
  } catch (err) {
    // Allow Stripe to retry by removing the event marker on processing failure.
    await c.env.DB.prepare('DELETE FROM stripe_events WHERE event_id = ?').bind(event.id).run();
    console.error(`Stripe webhook processing failed for ${event.id}`, err);
    throw new AppError(500, 'Webhook processing failed; retry requested.', 'WEBHOOK_PROCESSING_FAILED');
  }
});
