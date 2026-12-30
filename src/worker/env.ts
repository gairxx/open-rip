export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_URL: string;
  DEV_MODE: string;
  SESSION_SECRET: string;
  ADMIN_PASSCODE?: string;
  STRIPE_SECRET_KEY?: string;
  STRIPE_PUBLISHABLE_KEY?: string;
  STRIPE_WEBHOOK_SECRET?: string;
  STRIPE_V2_WEBHOOK_SECRET?: string;
  STRIPE_PRICE_STARTER?: string;
  STRIPE_PRICE_GROWTH?: string;
  STRIPE_PRICE_SCALE?: string;
  STRIPE_DEPOSIT_PRODUCT_ID?: string;
  STRIPE_PORTAL_CONFIGURATION_ID?: string;
  TCGPLAYER_PUBLIC_KEY?: string;
  TCGPLAYER_PRIVATE_KEY?: string;
  SHIPPO_API_KEY?: string;
}

export interface AppConfig {
  devMode: boolean;
  origin: string;
  host: string;
  sessionSecret: string;
  adminPasscode: string;
  stripeSecretKey: string;
  stripePublishableKey: string;
  stripeWebhookSecret: string;
  stripeWebhookSecretV2: string;
  stripePrices: { starter: string; growth: string; scale: string };
  stripeDepositProductId: string;
  stripePortalConfigurationId: string;
  shippoApiKey: string;
  tcgp: { publicKey?: string; privateKey?: string };
  stripeMode: 'live' | 'test' | 'preview';
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export function getConfig(env: Env, request: Request): AppConfig {
  const url = new URL(request.url);
  const devMode = env.DEV_MODE === 'true';
  const secret = env.SESSION_SECRET?.trim() || '';

  // Never fall back to an ephemeral signing key: sessions must survive restarts and isolates.
  if (secret.length < 32) {
    throw new ConfigError('SESSION_SECRET must be configured with at least 32 characters.');
  }

  const configuredOrigin = env.APP_URL?.trim().replace(/\/+$/, '');
  let origin = configuredOrigin || `${url.protocol}//${url.host}`;
  try {
    const parsed = new URL(origin);
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      throw new Error('bad protocol');
    }
    if (!devMode && parsed.protocol !== 'https:') {
      origin = `https://${parsed.host}`;
    }
  } catch {
    throw new ConfigError('APP_URL is not a valid URL.');
  }

  const stripeKey = env.STRIPE_SECRET_KEY?.trim() || '';

  return {
    devMode,
    origin,
    host: new URL(origin).host,
    sessionSecret: secret,
    adminPasscode: env.ADMIN_PASSCODE?.trim() || '',
    stripeSecretKey: stripeKey,
    stripePublishableKey: env.STRIPE_PUBLISHABLE_KEY?.trim() || '',
    stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET?.trim() || '',
    stripeWebhookSecretV2:
      env.STRIPE_V2_WEBHOOK_SECRET?.trim() || env.STRIPE_WEBHOOK_SECRET?.trim() || '',
    stripePrices: {
      starter: env.STRIPE_PRICE_STARTER?.trim() || '',
      growth: env.STRIPE_PRICE_GROWTH?.trim() || '',
      scale: env.STRIPE_PRICE_SCALE?.trim() || '',
    },
    stripeDepositProductId: env.STRIPE_DEPOSIT_PRODUCT_ID?.trim() || '',
    stripePortalConfigurationId: env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() || '',
    shippoApiKey: env.SHIPPO_API_KEY?.trim() || '',
    tcgp: {
      publicKey: env.TCGPLAYER_PUBLIC_KEY?.trim() || undefined,
      privateKey: env.TCGPLAYER_PRIVATE_KEY?.trim() || undefined,
    },
    stripeMode: stripeKey.startsWith('sk_live_')
      ? 'live'
      : stripeKey
        ? 'test'
        : 'preview',
  };
}
