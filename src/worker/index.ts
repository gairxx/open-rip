import { Hono } from 'hono';
import { ensureDevSeed } from './dev-seed.ts';
import { getConfig } from './env.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { collectorRoutes } from './routes/collector.ts';
import { merchantRoutes } from './routes/merchant.ts';
import { publicRoutes } from './routes/public.ts';
import { webhookRoutes } from './routes/webhooks.ts';
import {
  errorHandler,
  originCheckMiddleware,
  requestContextMiddleware,
  securityHeadersMiddleware,
  type AppEnv,
} from './security.ts';

const app = new Hono<AppEnv>();

app.use('*', requestContextMiddleware);
app.use('*', securityHeadersMiddleware);
app.use('*', originCheckMiddleware);

// Seed demo accounts & stores only in explicit DEV mode; production boots clean.
app.use('/api/*', async (c, next) => {
  if (c.get('config').devMode) {
    await ensureDevSeed(c.env.DB);
  }
  await next();
});

app.route('/', publicRoutes);
app.route('/', authRoutes);
app.route('/', collectorRoutes);
app.route('/', merchantRoutes);
app.route('/', adminRoutes);
app.route('/', webhookRoutes);

app.notFound(async (c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: 'API endpoint not found.', code: 'NOT_FOUND', requestId: c.get('requestId') }, 404);
  }
  const assetRes = await c.env.ASSETS.fetch(c.req.raw);
  return new Response(assetRes.body, assetRes);
});

app.onError(errorHandler);

export default {
  async fetch(request: Request, env: import('./env.ts').Env, ctx: ExecutionContext): Promise<Response> {
    // Ensure config validation issues are surfaced clearly instead of crashing silently.
    try {
      getConfig(env, request);
    } catch (err) {
      console.error('Invalid Worker configuration', err);
      return new Response(
        JSON.stringify({ error: (err as Error).message, code: 'CONFIG_ERROR' }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return app.fetch(request, env, ctx);
  },
};
