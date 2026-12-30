import Stripe from 'stripe';
import { vi } from 'vitest';
import { createSession, COLLECTOR_COOKIE, MERCHANT_COOKIE } from '../../src/worker/auth.ts';
import { FLAGSHIP_STORE_ID, mutateStore, readStore } from '../../src/worker/db.ts';
import { getConfig, type AppConfig, type Env } from '../../src/worker/env.ts';
import type { PlanTier, RipStore, StoreData, User } from '../../src/worker/types.ts';
import type { PokemonCard, PokemonSet } from '../../src/worker/types.ts';
import { createSqliteD1, type SqliteD1Handle } from './d1-sqlite.ts';

export const ORIGIN = 'https://grailrip.example';
export const SESSION_SECRET = 'a'.repeat(40);
export const WEBHOOK_SECRET = 'whsec_test_0123456789abcdef0123456789';
export const PRICES = {
  starter: 'price_test_starter_49',
  growth: 'price_test_growth_149',
  scale: 'price_test_scale_399',
} as const;
export const PERIOD_END_SEC = Math.floor(Date.now() / 1000) + 30 * 86400;
export const PERIOD_END_ISO = new Date(PERIOD_END_SEC * 1000).toISOString();

let seq = 0;
export function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}_${seq}`;
}

export function makeMissingResourceError(message = 'No such resource') {
  return Object.assign(new Error(message), {
    statusCode: 404,
    code: 'resource_missing',
    type: 'StripeInvalidRequestError',
  });
}

export function makeStatusError(statusCode: number, message: string, code?: string, type?: string) {
  return Object.assign(new Error(message), {
    statusCode,
    ...(code ? { code } : {}),
    ...(type ? { type } : {}),
  });
}

export function makeUser(overrides: Partial<User> = {}): User {
  const id = overrides.id || nextId('usr');
  return {
    id,
    email: `${id}@example.com`,
    displayName: 'Test User',
    passwordHash: 'test-hash',
    role: 'collector',
    balanceCents: 0,
    clawbackDebtCents: 0,
    kycStatus: 'verified',
    stripeConnectAccountId: '',
    connectPayoutsEnabled: false,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

export function makeStore(ownerId: string, overrides: Partial<RipStore> = {}): RipStore {
  const id = overrides.id || nextId('store');
  const now = new Date().toISOString();
  const base: RipStore = {
    id,
    slug: `shop-${id.replace(/[^a-z0-9]/gi, '').toLowerCase()}`,
    ownerId,
    name: 'Test Rip Shop',
    tagline: 'Verified test packs',
    accentColor: '#e11d48',
    packArtworkUrl: '',
    packPriceCents: 100,
    enabledSetIds: [23237],
    customDomain: '',
    status: 'live',
    planTier: 'starter',
    subscriptionStatus: 'active',
    stripeSubscriptionId: 'sub_free_placeholder',
    checkoutSessionId: '',
    cancelAtPeriodEnd: false,
    currentPeriodEnd: PERIOD_END_ISO,
    liquidity: {
      treasuryReserveCents: 50_000,
      safetyBufferCents: 0,
      targetMaxEvCents: 78,
      totalRevenueCents: 0,
      totalPayoutsCents: 0,
      totalFulfillmentSpendCents: 0,
      lastUpdatedAt: now,
    },
    monthlyHistory: [],
    createdAt: now,
    updatedAt: now,
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    stripePublishableKey: '',
    supportEmail: '',
    heroBadge: '',
    seoTitle: '',
    seoDescription: '',
    trackingGaId: '',
    trackingMetaPixelId: '',
    trackingTiktokPixelId: '',
    pages: [],
    promoCodes: [],
  };
  return {
    ...base,
    ...overrides,
    liquidity: { ...base.liquidity, ...(overrides.liquidity || {}) },
  };
}

export function makeFlagship(overrides: Partial<RipStore> = {}): RipStore {
  return makeStore(overrides.ownerId || 'usr_platform_owner', {
    id: FLAGSHIP_STORE_ID,
    slug: 'grailrip',
    name: 'GrailRip Flagship',
    planTier: 'scale',
    stripeSubscriptionId: '',
    ...overrides,
  });
}

let cardSeq = 1000;
export function makeCard(overrides: Partial<PokemonCard> = {}): PokemonCard {
  cardSeq += 1;
  const productId = overrides.productId ?? cardSeq;
  return {
    productId,
    groupId: 23237,
    setName: 'Scarlet & Violet: 151',
    name: `Test Card #${productId}`,
    number: String(productId),
    rarityLabel: 'Common',
    rarityTier: 'common',
    holoStyle: 'regular',
    marketPriceCents: 40,
    lowPriceCents: 35,
    midPriceCents: 40,
    imageUrl: '',
    tcgplayerUrl: '',
    inStock: true,
    availableListings: 25,
    ...overrides,
  } as PokemonCard;
}

export function makeSet(groupId = 23237): PokemonSet {
  return {
    groupId,
    categoryId: 3,
    game: 'pokemon',
    gameLabel: 'Pokémon',
    name: `Test Set ${groupId}`,
    abbreviation: 'TST',
    publishedOn: '2024-01-01',
    series: 'Test',
    cardCount: 100,
    source: 'curated_vault',
  };
}

export function makeSubscription(options: {
  id?: string;
  status?: string;
  planTier?: Exclude<PlanTier, 'free'>;
  priceId?: string;
  userId?: string;
  storeId?: string;
  metadata?: Record<string, string>;
  cancelAtPeriodEnd?: boolean;
  latestInvoice?: string | null;
  itemId?: string;
} = {}): any {
  const id = options.id || nextId('sub');
  const planTier = options.planTier || 'starter';
  const priceId = options.priceId || PRICES[planTier];
  const metadata: Record<string, string> = {
    ...(options.userId ? { userId: options.userId } : {}),
    planTier,
    ...(options.storeId ? { storeId: options.storeId } : {}),
    ...(options.metadata || {}),
  };
  return {
    id,
    object: 'subscription',
    status: options.status || 'active',
    cancel_at_period_end: options.cancelAtPeriodEnd ?? false,
    latest_invoice: options.latestInvoice === undefined ? `in_${id}` : options.latestInvoice,
    metadata,
    items: {
      object: 'list',
      data: [
        {
          id: options.itemId || `si_${id}`,
          object: 'subscription_item',
          price: { id: priceId, object: 'price', unit_amount: planTier === 'starter' ? 4900 : planTier === 'growth' ? 14900 : 39900 },
          current_period_end: PERIOD_END_SEC,
        },
      ],
    },
  };
}

export function makeCheckoutSession(options: {
  id?: string;
  mode?: 'payment' | 'subscription';
  userId?: string;
  amountCents?: number;
  purpose?: string;
  groupId?: number | string;
  storeId?: string;
  paymentIntentId?: string;
  pullId?: string;
  subscriptionId?: string;
  planTier?: PlanTier;
  metadata?: Record<string, string>;
  status?: string;
  paymentStatus?: string;
} = {}): any {
  const id = options.id || nextId('cs');
  const purpose = options.purpose || 'deposit';
  const metadata: Record<string, string> = {
    ...(options.userId ? { userId: options.userId } : {}),
    purpose,
    ...(options.groupId !== undefined ? { groupId: String(options.groupId) } : {}),
    ...(options.storeId !== undefined ? { storeId: options.storeId } : {}),
    ...(options.pullId ? { pullId: options.pullId } : {}),
    ...(options.planTier ? { planTier: options.planTier } : {}),
    ...(options.metadata || {}),
  };
  return {
    id,
    object: 'checkout.session',
    mode: options.mode || 'payment',
    ui_mode: 'hosted_page',
    status: options.status ?? 'complete',
    payment_status: options.paymentStatus ?? 'paid',
    client_reference_id: options.userId ?? null,
    amount_total: options.amountCents ?? 5000,
    currency: 'usd',
    payment_intent: options.paymentIntentId || (options.mode === 'subscription' ? null : `pi_${id}`),
    subscription: options.subscriptionId || null,
    metadata,
    url: `https://checkout.stripe.com/c/pay/${id}`,
  };
}

export function makeInvoice(id: string, subscriptionId: string, amountPaid = 4900): any {
  return {
    id,
    object: 'invoice',
    amount_paid: amountPaid,
    total: amountPaid || 4900,
    status: 'paid',
    parent: { type: 'subscription_details', subscription_details: { subscription: subscriptionId } },
    metadata: {},
  };
}

export function makeV2Account(id: string, active = true): any {
  return {
    id,
    object: 'v2.core.account',
    contact_email: 'merchant@example.com',
    display_name: 'Merchant',
    configuration: {
      customer: { applied: true },
      merchant: { applied: true },
      recipient: {
        applied: true,
        capabilities: { stripe_balance: { stripe_transfers: { status: active ? 'active' : 'pending' } } },
      },
    },
  };
}

export interface FakeHooks {
  beforeTransfer?: (params: any, options: any) => void | Promise<void>;
  transferError?: (params: any, options: any) => any;
  retrieveSubscription?: (id: string, fallback: (id: string) => any) => Promise<any> | any;
  retrieveSession?: (id: string, fallback: (id: string) => any) => Promise<any> | any;
}

export function createFakeStripe() {
  const state = {
    sessions: new Map<string, any>(),
    subscriptions: new Map<string, any>(),
    invoices: new Map<string, any>(),
    paymentIntents: new Map<string, any>(),
    charges: new Map<string, any>(),
    disputes: new Map<string, any>(),
    transfers: new Map<string, any>(),
    accounts: new Map<string, any>(),
    refunds: [] as any[],
    idempotencyTransfers: new Map<string, any>(),
    defaultRecipientActive: true,
  };
  const hooks: FakeHooks = {};
  let transferSeq = 0;

  const lookupOrThrow = (map: Map<string, any>, id: string) => {
    const found = map.get(id);
    if (!found) throw makeMissingResourceError(`No such resource: ${id}`);
    return structuredClone(found);
  };

  const retrieveSessionDefault = (id: string) => lookupOrThrow(state.sessions, id);
  const retrieveSubDefault = (id: string) => lookupOrThrow(state.subscriptions, id);

  const client = {
    checkout: {
      sessions: {
        create: vi.fn(async (params: any, options?: any) => {
          const id = params.id || nextId('cs');
          const session = {
            object: 'checkout.session',
            status: 'open',
            payment_status: 'unpaid',
            client_reference_id: params.client_reference_id ?? null,
            amount_total: params.line_items?.[0]?.price_data?.unit_amount ?? 0,
            currency: 'usd',
            payment_intent: null,
            subscription: null,
            metadata: { ...(params.metadata || {}) },
            ...params,
            id,
            url: `https://checkout.stripe.com/c/pay/${id}`,
          };
          void options;
          state.sessions.set(id, session);
          return structuredClone(session);
        }),
        retrieve: vi.fn(async (id: string) =>
          hooks.retrieveSession
            ? await hooks.retrieveSession(id, retrieveSessionDefault)
            : retrieveSessionDefault(id)
        ),
        list: vi.fn(async (params: any = {}) => ({
          object: 'list',
          data: [...state.sessions.values()]
            .filter((s) => !params.payment_intent || s.payment_intent === params.payment_intent)
            .map((s) => structuredClone(s)),
        })),
      },
    },
    subscriptions: {
      create: vi.fn(async (params: any) => {
        const id = nextId('sub_created');
        const items = (params.items || []).map((it: any) => ({
          id: nextId('si'),
          object: 'subscription_item',
          price: typeof it.price === 'string' ? { id: it.price } : it.price,
          current_period_end: PERIOD_END_SEC,
        }));
        const sub = {
          id,
          object: 'subscription',
          status: params.status || 'active',
          cancel_at_period_end: false,
          latest_invoice: nextId('in'),
          metadata: { ...(params.metadata || {}) },
          items: { object: 'list', data: items },
        };
        state.subscriptions.set(id, sub);
        return structuredClone(sub);
      }),
      retrieve: vi.fn(async (id: string) =>
        hooks.retrieveSubscription
          ? await hooks.retrieveSubscription(id, retrieveSubDefault)
          : retrieveSubDefault(id)
      ),
      update: vi.fn(async (id: string, params: any, _options?: any) => {
        const current = state.subscriptions.get(id);
        if (!current) throw makeMissingResourceError(`No such subscription: ${id}`);
        if (params.items) {
          const nextItems = [...current.items.data];
          for (const update of params.items) {
            const idx = nextItems.findIndex((i: any) => i.id === update.id);
            const priceObj = typeof update.price === 'string' ? { id: update.price } : update.price;
            if (idx >= 0) nextItems[idx] = { ...nextItems[idx], price: priceObj };
            else nextItems.push({ id: update.id || nextId('si'), price: priceObj, current_period_end: PERIOD_END_SEC });
          }
          current.items = { object: 'list', data: nextItems };
        }
        if ('cancel_at_period_end' in params) current.cancel_at_period_end = Boolean(params.cancel_at_period_end);
        if (params.metadata) {
          const merged = { ...(current.metadata || {}) };
          for (const [k, v] of Object.entries(params.metadata)) {
            if (v === '') delete merged[k];
            else merged[k] = String(v);
          }
          current.metadata = merged;
        }
        if (params.status) current.status = params.status;
        return structuredClone(current);
      }),
    },
    invoices: {
      retrieve: vi.fn(async (id: string) => lookupOrThrow(state.invoices, id)),
    },
    paymentIntents: {
      retrieve: vi.fn(async (id: string) => lookupOrThrow(state.paymentIntents, id)),
    },
    refunds: {
      create: vi.fn(async (params: any, options?: any) => {
        const idempotencyKey = options?.idempotencyKey;
        if (idempotencyKey) {
          const existing = state.refunds.find((r) => r._idempotencyKey === idempotencyKey);
          if (existing) {
            const { _idempotencyKey, ...clean } = existing;
            void _idempotencyKey;
            return structuredClone(clean);
          }
        }
        let chargeId: string | null = params.charge || null;
        if (!chargeId && params.payment_intent) {
          for (const ch of state.charges.values()) {
            if (ch.payment_intent === params.payment_intent) {
              chargeId = ch.id;
              break;
            }
          }
        }
        const pi =
          params.payment_intent ||
          (chargeId ? state.charges.get(chargeId)?.payment_intent : undefined) ||
          null;
        const refund: any = {
          id: nextId('re'),
          object: 'refund',
          amount: params.amount ?? state.paymentIntents.get(pi)?.amount ?? 0,
          charge: chargeId,
          payment_intent: pi,
          reason: params.reason || null,
          status: 'succeeded',
          metadata: { ...(params.metadata || {}) },
          _idempotencyKey: idempotencyKey || null,
        };
        state.refunds.push(refund);
        const { _idempotencyKey, ...clean } = refund;
        void _idempotencyKey;
        return structuredClone(clean);
      }),
      list: vi.fn(async (params: any = {}) => ({
        object: 'list',
        data: state.refunds
          .filter((r) => {
            if (!params.charge) return true;
            if (r.charge === params.charge) return true;
            const ch = state.charges.get(params.charge);
            return Boolean(ch && r.payment_intent && ch.payment_intent === r.payment_intent);
          })
          .map((r) => {
            const { _idempotencyKey, ...clean } = r;
            void _idempotencyKey;
            return structuredClone(clean);
          }),
      })),
    },
    charges: {
      retrieve: vi.fn(async (id: string) => lookupOrThrow(state.charges, id)),
    },
    disputes: {
      retrieve: vi.fn(async (id: string) => lookupOrThrow(state.disputes, id)),
    },
    transfers: {
      create: vi.fn(async (params: any, options?: any) => {
        const idempotencyKey = options?.idempotencyKey;
        if (idempotencyKey && state.idempotencyTransfers.has(idempotencyKey)) {
          return structuredClone(state.idempotencyTransfers.get(idempotencyKey));
        }
        await hooks.beforeTransfer?.(params, options);
        if (hooks.transferError) {
          const err = hooks.transferError(params, options);
          if (err) throw err;
        }
        transferSeq += 1;
        const transfer = {
          id: `tr_test_${transferSeq}`,
          object: 'transfer',
          amount: params.amount,
          currency: params.currency || 'usd',
          destination: params.destination,
          description: params.description || '',
          metadata: { ...(params.metadata || {}) },
          reversed: false,
        };
        state.transfers.set(transfer.id, transfer);
        if (idempotencyKey) state.idempotencyTransfers.set(idempotencyKey, transfer);
        return structuredClone(transfer);
      }),
      retrieve: vi.fn(async (id: string) => lookupOrThrow(state.transfers, id)),
    },
    billingPortal: {
      sessions: {
        create: vi.fn(async (params: any) => ({
          id: nextId('bps'),
          object: 'billing_portal.session',
          url: `https://billing.stripe.com/p/session/${nextId('url')}`,
          ...params,
        })),
      },
    },
    v2: {
      core: {
        accounts: {
          create: vi.fn(async (params: any, _options?: any) => {
            const id = nextId('acct');
            const acct: any = {
              id,
              object: 'v2.core.account',
              contact_email: params.contact_email,
              display_name: params.display_name,
              metadata: { ...(params.metadata || {}) },
              configuration: {},
            };
            if (params.configuration?.customer) acct.configuration.customer = { applied: true };
            if (params.configuration?.merchant) acct.configuration.merchant = { applied: true };
            if (params.configuration?.recipient) {
              acct.configuration.recipient = {
                applied: true,
                capabilities: {
                  stripe_balance: {
                    stripe_transfers: { status: state.defaultRecipientActive ? 'active' : 'pending' },
                  },
                },
              };
            }
            state.accounts.set(id, acct);
            return structuredClone(acct);
          }),
          retrieve: vi.fn(async (id: string, _opts?: any) => lookupOrThrow(state.accounts, id)),
          update: vi.fn(async (id: string, params: any, _options?: any) => {
            const current = state.accounts.get(id);
            if (!current) throw makeMissingResourceError(`No such account: ${id}`);
            if (params.dashboard) current.dashboard = params.dashboard;
            if (params.defaults) current.defaults = params.defaults;
            if (params.configuration?.customer) current.configuration.customer = { applied: true };
            if (params.configuration?.merchant) current.configuration.merchant = { applied: true };
            if (params.configuration?.recipient) {
              current.configuration.recipient = {
                applied: true,
                capabilities: {
                  stripe_balance: {
                    stripe_transfers: { status: state.defaultRecipientActive ? 'active' : 'pending' },
                  },
                },
              };
            }
            return structuredClone(current);
          }),
        },
        accountLinks: {
          create: vi.fn(async (params: any) => ({
            object: 'account_link',
            url: `https://connect.stripe.com/setup/e/${nextId('link')}`,
            ...params,
          })),
        },
      },
    },
  };

  return {
    client,
    state,
    hooks,
    reset() {
      for (const m of Object.values(state)) {
        if (m instanceof Map) m.clear();
        else if (Array.isArray(m)) m.length = 0;
      }
      state.defaultRecipientActive = true;
      for (const key of Object.keys(hooks) as Array<keyof FakeHooks>) delete hooks[key];
      client.checkout.sessions.create.mockClear();
      client.checkout.sessions.retrieve.mockClear();
      client.checkout.sessions.list.mockClear();
      client.subscriptions.create.mockClear();
      client.subscriptions.retrieve.mockClear();
      client.subscriptions.update.mockClear();
      client.invoices.retrieve.mockClear();
      client.paymentIntents.retrieve.mockClear();
      client.refunds.create.mockClear();
      client.refunds.list.mockClear();
      client.charges.retrieve.mockClear();
      client.disputes.retrieve.mockClear();
      client.transfers.create.mockClear();
      client.transfers.retrieve.mockClear();
      client.billingPortal.sessions.create.mockClear();
      client.v2.core.accounts.create.mockClear();
      client.v2.core.accounts.retrieve.mockClear();
      client.v2.core.accounts.update.mockClear();
      client.v2.core.accountLinks.create.mockClear();
    },
    putV2Account(id: string, active = state.defaultRecipientActive) {
      const acct = makeV2Account(id, active);
      state.accounts.set(id, acct);
      return acct;
    },
  };
}

export type FakeStripe = ReturnType<typeof createFakeStripe>;

// Shared singleton used by both the vi.mock factories and the tests themselves.
export const fake = createFakeStripe();

export const tcgpState = {
  cards: [
    makeCard({ productId: 9001, marketPriceCents: 35, lowPriceCents: 30, midPriceCents: 35 }),
    makeCard({ productId: 9002, marketPriceCents: 50, lowPriceCents: 45, midPriceCents: 50 }),
    makeCard({ productId: 9003, marketPriceCents: 65, lowPriceCents: 60, midPriceCents: 65 }),
  ],
};

export function resetTcgp() {
  tcgpState.cards = [
    makeCard({ productId: 9001, marketPriceCents: 35, lowPriceCents: 30, midPriceCents: 35 }),
    makeCard({ productId: 9002, marketPriceCents: 50, lowPriceCents: 45, midPriceCents: 50 }),
    makeCard({ productId: 9003, marketPriceCents: 65, lowPriceCents: 60, midPriceCents: 65 }),
  ];
}

export function buildStripeModuleMocks(orig: Record<string, any>) {
  const v2Include = ['configuration.customer', 'configuration.merchant', 'configuration.recipient'];
  return {
    ...orig,
    requireStripe: vi.fn(() => fake.client),
    getStripe: vi.fn(() => fake.client),
    retrieveCheckoutSession: vi.fn(async (_config: AppConfig, sessionId: string) =>
      fake.client.checkout.sessions.retrieve(sessionId)
    ),
    retrieveV2Account: vi.fn(async (_config: AppConfig, accountId: string) =>
      fake.client.v2.core.accounts.retrieve(accountId, { include: v2Include })
    ),
    createRecipientTransfer: vi.fn(async (params: any) => {
      const transfer = await fake.client.transfers.create(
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
    }),
    createPaymentCheckout: vi.fn(async (params: any) => {
      const config = params.config as AppConfig;
      const metadata: Record<string, string> = {
        userId: params.userId,
        purpose: params.purpose,
        amountCents: String(params.amountCents),
        storeId: params.storeId || '',
        groupId: params.groupId ? String(params.groupId) : '',
        ...(params.pullId ? { pullId: params.pullId } : {}),
      };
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
      const session = await fake.client.checkout.sessions.create(
        {
          mode: 'payment',
          ui_mode: 'hosted_page',
          origin_context: 'web',
          integration_identifier: 'hosted_web_0001',
          customer_email: params.userEmail,
          client_reference_id: params.userId,
          line_items: [
            {
              price_data: {
                currency: 'usd',
                unit_amount: params.amountCents,
                product: config.stripeDepositProductId,
              },
              quantity: 1,
            },
          ],
          metadata,
          payment_intent_data: { metadata },
          automatic_tax: { enabled: false },
          success_url: `${config.origin}/?${successParams.join('&')}`,
          cancel_url: `${config.origin}/?stripe_canceled=1`,
        },
        params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
      );
      return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
    }),
    refundPaymentIntent: vi.fn(async (_config: AppConfig, paymentIntentId: string, reasonTag: string, idempotencyKey?: string) => {
      try {
        await fake.client.refunds.create(
          {
            payment_intent: paymentIntentId,
            reason: 'duplicate',
            metadata: { reasonTag },
          },
          { idempotencyKey: idempotencyKey || `refund_${reasonTag}_${paymentIntentId}` }
        );
        return true;
      } catch (err) {
        console.warn(`Stripe auto-refund failed for ${paymentIntentId}:`, (err as Error).message);
        return false;
      }
    }),
    createSubscriptionCheckout: vi.fn(async (params: any) => {
      const config = params.config as AppConfig;
      const metadata: Record<string, string> = {
        userId: params.userId,
        purpose: 'merchant_subscription',
        planTier: params.planTier,
        storeId: params.storeId || '',
      };
      const session = await fake.client.checkout.sessions.create(
        {
          mode: 'subscription',
          ui_mode: 'hosted_page',
          origin_context: 'web',
          integration_identifier: 'hosted_web_0001',
          customer_account: params.customerAccountId,
          client_reference_id: params.userId,
          line_items: [{ price: config.stripePrices[params.planTier as 'starter'], quantity: 1 }],
          metadata,
          subscription_data: { metadata },
          automatic_tax: { enabled: false },
          success_url: `${config.origin}/?subscription_session_id={CHECKOUT_SESSION_ID}&view=studio${params.storeId ? `&store_id=${encodeURIComponent(params.storeId)}` : ''}`,
          cancel_url: `${config.origin}/?stripe_canceled=1&view=studio`,
        },
        params.idempotencyKey ? { idempotencyKey: params.idempotencyKey } : undefined
      );
      return { mode: 'live_stripe', sessionId: session.id, checkoutUrl: session.url };
    }),
    ensureCustomerAccount: vi.fn(async (params: any) => {
      if (params.existingAccountId) {
        try {
          const existing = await fake.client.v2.core.accounts.retrieve(params.existingAccountId, {
            include: v2Include,
          });
          if (existing.configuration?.customer?.applied) return { accountId: existing.id };
          const updated = await fake.client.v2.core.accounts.update(
            existing.id,
            { configuration: { customer: {} }, include: v2Include },
            { idempotencyKey: `acct_customer_cfg_${existing.id}` }
          );
          return { accountId: updated.id };
        } catch (err) {
          if (!orig.isStripeMissingResourceError(err)) throw err;
        }
      }
      const created = await fake.client.v2.core.accounts.create(
        {
          contact_email: params.email,
          display_name: params.email,
          identity: { country: 'US' },
          configuration: { customer: {} },
          metadata: { userId: params.userId },
          include: v2Include,
        },
        { idempotencyKey: `acct_customer_${params.userId}` }
      );
      return { accountId: created.id };
    }),
    ensureRecipientAccount: vi.fn(async (params: any) => {
      let accountId = params.existingAccountId;
      if (accountId) {
        try {
          await fake.client.v2.core.accounts.retrieve(accountId, { include: v2Include });
        } catch (err) {
          if (!orig.isStripeMissingResourceError(err)) throw err;
          accountId = undefined;
        }
      }
      if (!accountId) {
        const customer = await fake.client.v2.core.accounts.create(
          {
            contact_email: params.email,
            display_name: params.email,
            identity: { country: 'US' },
            configuration: { customer: {} },
            metadata: { userId: params.userId },
            include: v2Include,
          },
          { idempotencyKey: `acct_customer_${params.userId}` }
        );
        accountId = customer.id;
      }
      const account = await fake.client.v2.core.accounts.update(accountId, {
        dashboard: 'express',
        defaults: {
          responsibilities: { fees_collector: 'application', losses_collector: 'stripe' },
        },
        configuration: {
          customer: {},
          merchant: {},
          recipient: {
            capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
          },
        },
        include: v2Include,
      });
      return { account, accountId: account.id, payoutsEnabled: orig.isRecipientTransfersActive(account) };
    }),
    createAccountOnboardingLink: vi.fn(async (_config: AppConfig, accountId: string, options?: any) => {
      const link = await fake.client.v2.core.accountLinks.create({
        account: accountId,
        use_case: {
          type: 'account_onboarding',
          account_onboarding: {
            refresh_url: options?.refreshUrl || `${ORIGIN}/?view=studio&connect=refresh`,
            return_url: options?.returnUrl || `${ORIGIN}/?view=studio&connect=returned`,
          },
        },
      });
      return link.url;
    }),
    createBillingPortalSession: vi.fn(async (config: AppConfig, customerAccountId: string, returnUrl: string) => {
      const session = await fake.client.billingPortal.sessions.create({
        customer_account: customerAccountId,
        ...(config.stripePortalConfigurationId ? { configuration: config.stripePortalConfigurationId } : {}),
        return_url: returnUrl,
      });
      return session.url;
    }),
  };
}

export function makeTestEnv(d1: D1Database, overrides: Partial<Env> = {}): Env {
  return {
    DB: d1,
    ASSETS: { fetch: async () => new Response('asset-ok') } as unknown as Fetcher,
    APP_URL: ORIGIN,
    DEV_MODE: 'false',
    SESSION_SECRET,
    STRIPE_SECRET_KEY: 'sk_test_fake_platform_key',
    STRIPE_PUBLISHABLE_KEY: 'pk_test_fake_platform_key',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_STARTER: PRICES.starter,
    STRIPE_PRICE_GROWTH: PRICES.growth,
    STRIPE_PRICE_SCALE: PRICES.scale,
    STRIPE_DEPOSIT_PRODUCT_ID: 'prod_test_deposit',
    STRIPE_PORTAL_CONFIGURATION_ID: 'bpc_test_portal',
    ...overrides,
  };
}

export function signStripePayload(rawBody: string, secret = WEBHOOK_SECRET): string {
  return Stripe.webhooks.generateTestHeaderString({ payload: rawBody, secret });
}

export function makeSnapshotEvent(type: string, obj: any, options: { id?: string; created?: number } = {}) {
  return {
    id: options.id || nextId('evt'),
    object: 'event',
    type,
    created: options.created ?? Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    data: { object: obj },
  };
}

export function createHarness(workerFetch: (req: Request, env: Env, ctx: ExecutionContext) => Promise<Response>) {
  const handle: SqliteD1Handle = createSqliteD1();
  const env = makeTestEnv(handle.d1);
  const config: AppConfig = getConfig(env, new Request(ORIGIN));
  const ctx = {
    waitUntil(_p: Promise<unknown>) {},
    passThroughOnException() {},
  } as unknown as ExecutionContext;
  let ipSeq = 1;

  async function request(
    method: string,
    path: string,
    opts: {
      body?: any;
      cookie?: string;
      headers?: Record<string, string>;
      rawBody?: string;
      ip?: string;
      omitSignatureHeader?: boolean;
    } = {}
  ) {
    ipSeq += 1;
    const headers: Record<string, string> = {
      'CF-Connecting-IP': opts.ip || `10.${Math.floor(ipSeq / 65536) % 250}.${Math.floor(ipSeq / 256) % 250}.${ipSeq % 250}`,
      ...(opts.headers || {}),
    };
    if (method !== 'GET' && !('Origin' in headers)) headers.Origin = ORIGIN;
    if (opts.cookie) headers.Cookie = opts.cookie;
    let body: BodyInit | undefined;
    if (opts.rawBody !== undefined) {
      body = opts.rawBody;
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    } else if (opts.body !== undefined) {
      body = JSON.stringify(opts.body);
      if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
    }
    const response = await workerFetch(new Request(`${ORIGIN}${path}`, { method, headers, body }), env, ctx);
    const text = await response.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: response.status, data, text, headers: response.headers };
  }

  async function sendWebhook(
    type: string,
    obj: any,
    opts: { id?: string; created?: number; secret?: string; signature?: string; omitSignature?: boolean } = {}
  ) {
    const event = makeSnapshotEvent(type, obj, { id: opts.id, created: opts.created });
    const rawBody = JSON.stringify(event);
    const signature =
      opts.signature || signStripePayload(rawBody, opts.secret ?? env.STRIPE_WEBHOOK_SECRET!);
    return request('POST', '/api/stripe/webhook', {
      rawBody,
      headers: opts.omitSignature ? {} : { 'Stripe-Signature': signature },
      omitSignatureHeader: opts.omitSignature,
    });
  }

  async function addUser(overrides: Partial<User> = {}, opts: { v2AccountActive?: boolean } = {}) {
    const user = makeUser(overrides);
    if (user.stripeConnectAccountId) {
      fake.putV2Account(user.stripeConnectAccountId, opts.v2AccountActive ?? true);
      user.connectPayoutsEnabled = opts.v2AccountActive ?? user.connectPayoutsEnabled ?? true;
    }
    await mutateStore(handle.d1, (d) => {
      d.users.push(user);
    });
    const { token } = await createSession(handle.d1, config, user);
    const cookieName = user.role === 'collector' ? COLLECTOR_COOKIE : MERCHANT_COOKIE;
    return {
      user,
      token,
      cookieName,
      cookie: `${cookieName}=${token}`,
    };
  }

  async function seed(opts: {
    p?: number;
    users?: User[];
    stores?: RipStore[];
    withFlagship?: boolean;
  } = {}) {
    const p = opts.p ?? 10_000_000;
    await mutateStore(handle.d1, (d: StoreData) => {
      for (const u of opts.users || []) {
        if (!d.users.some((x) => x.id === u.id)) d.users.push(structuredClone(u));
      }
      if (opts.withFlagship && !d.stores.some((s) => s.id === FLAGSHIP_STORE_ID)) {
        d.stores.push(makeFlagship());
      }
      for (const s of opts.stores || []) {
        if (!d.stores.some((x) => x.id === s.id)) d.stores.push(structuredClone(s));
      }
      d.liquidity.treasuryReserveCents = p;
      d.liquidity.lastUpdatedAt = new Date().toISOString();
      const flagship = d.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
      if (flagship) flagship.liquidity.treasuryReserveCents = p;
    });
  }

  const db = {
    user: (id: string) => readStore(handle.d1, (d) => d.users.find((u) => u.id === id)),
    store: (id: string) => readStore(handle.d1, (d) => d.stores.find((s) => s.id === id)),
    poolP: () => readStore(handle.d1, (d) => d.liquidity.treasuryReserveCents),
    data: () => readStore(handle.d1, (d) => d),
    sqlGet: (sql: string, ...args: any[]) => handle.raw.prepare(sql).get(...args) as Record<string, any> | undefined,
    sqlAll: (sql: string, ...args: any[]) => handle.raw.prepare(sql).all(...args) as Array<Record<string, any>>,
  };

  return {
    handle,
    d1: handle.d1,
    raw: handle.raw,
    env,
    config,
    request,
    sendWebhook,
    addUser,
    seed,
    db,
    close: () => handle.close(),
  };
}

export type Harness = ReturnType<typeof createHarness>;
