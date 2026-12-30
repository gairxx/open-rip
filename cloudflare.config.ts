import { bindings, defineConfig } from 'cf/config';
import * as entrypoint from './src/worker/index.ts' with { type: 'cf-worker' };

export default defineConfig({
  accountId: '015713516a086006b8a6df202503a07f',
  worker: {
    name: 'open-rip',
    compatibilityDate: '2026-12-01',
    entrypoint,
    assets: {
      notFoundHandling: 'single-page-application',
      runWorkerFirst: ['/api/*', '/s/*', '/healthz', '/'],
    },
    observability: {
      enabled: true,
      headSamplingRate: 1,
      redactQueryString: true,
    },
    env: {
      DB: bindings.d1({ name: 'open-rip-db', id: '80d082fb-7307-4462-8855-a946fe3b3cc2' }),
      ASSETS: bindings.assets(),
      APP_URL: bindings.secret(),
      DEV_MODE: bindings.secret(),
      SESSION_SECRET: bindings.secret(),
      ADMIN_PASSCODE: bindings.secret(),
      STRIPE_SECRET_KEY: bindings.secret(),
      STRIPE_PUBLISHABLE_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
      STRIPE_V2_WEBHOOK_SECRET: bindings.secret(),
      STRIPE_PRICE_STARTER: bindings.secret(),
      STRIPE_PRICE_GROWTH: bindings.secret(),
      STRIPE_PRICE_SCALE: bindings.secret(),
      STRIPE_DEPOSIT_PRODUCT_ID: bindings.secret(),
      STRIPE_PORTAL_CONFIGURATION_ID: bindings.secret(),
      TCGPLAYER_PUBLIC_KEY: bindings.secret(),
      TCGPLAYER_PRIVATE_KEY: bindings.secret(),
      SHIPPO_API_KEY: bindings.secret(),
    },
  },
});
