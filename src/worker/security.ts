import type { Context, MiddlewareHandler } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import { randomId, type AuthContext } from './auth.ts';
import { getConfig, type AppConfig, type Env } from './env.ts';

export type AppEnv = {
  Bindings: Env;
  Variables: {
    config: AppConfig;
    auth: AuthContext | null;
    requestId: string;
  };
};

export type AppContext = Context<AppEnv>;

export class AppError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'BAD_REQUEST'
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function jsonError(c: AppContext, status: number, message: string, code = 'ERROR') {
  return c.json(
    { error: message, code, requestId: c.get('requestId') },
    status as ContentfulStatusCode
  );
}

export function assert(condition: unknown, status: number, message: string, code?: string): asserts condition {
  if (!condition) throw new AppError(status, message, code);
}

export async function parseBody<T extends z.ZodTypeAny>(c: AppContext, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'Request body must be valid JSON.', 'INVALID_JSON');
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new AppError(400, first?.message || 'Invalid request payload.', 'VALIDATION_ERROR');
  }
  return result.data;
}

export function getClientIp(c: AppContext): string {
  return c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() || 'unknown';
}

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(self)',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-DNS-Prefetch-Control': 'off',
  'X-Permitted-Cross-Domain-Policies': 'none',
};

export const securityHeadersMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const config = c.get('config');
  const isDev = config.devMode;
  const imgSources = ["'self'", 'https://tcgplayer-cdn.tcgplayer.com', 'https:', 'data:'];
  const csp = [
    "default-src 'self'",
    isDev
      ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
      : "script-src 'self' https://js.stripe.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    `img-src ${imgSources.join(' ')}`,
    `connect-src 'self'${isDev ? ' ws: wss:' : ''} https://api.stripe.com`,
    "frame-src https://js.stripe.com https://hooks.stripe.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ');

  await next();

  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    c.res.headers.set(key, value);
  }
  c.res.headers.set('Content-Security-Policy', csp);
  c.res.headers.set('X-Request-Id', c.get('requestId'));
  c.res.headers.set('Cache-Control', c.req.path.startsWith('/api/') ? 'no-store' : 'no-cache');
  if (c.req.url.startsWith('https:')) {
    c.res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
};

/**
 * Reject cross-origin state-changing browser requests (CSRF defense in depth,
 * in addition to HttpOnly + SameSite=Lax cookies).
 */
export const originCheckMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  const method = c.req.method.toUpperCase();
  if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    await next();
    return;
  }
  const config = c.get('config');
  const origin = c.req.header('Origin');
  const fetchSite = c.req.header('Sec-Fetch-Site');
  const requestOrigin = new URL(c.req.url).origin;
  const allowed = new Set([config.origin, requestOrigin]);

  if (fetchSite === 'cross-site') {
    throw new AppError(403, 'Cross-origin requests are not permitted.', 'CSRF_BLOCKED');
  }
  if (origin) {
    try {
      if (!allowed.has(new URL(origin).origin)) {
        throw new AppError(403, 'Origin not allowed.', 'CSRF_BLOCKED');
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(403, 'Invalid Origin header.', 'CSRF_BLOCKED');
    }
  }
  await next();
};

/** D1-backed sliding-window rate limiter keyed by IP + route bucket. */
export async function enforceRateLimit(
  c: AppContext,
  bucket: string,
  maxHits: number,
  windowMs = 60_000
): Promise<void> {
  const db = c.env.DB;
  const now = Date.now();
  const windowStart = Math.floor(now / windowMs) * windowMs;
  const key = `${bucket}:${getClientIp(c)}:${windowStart}`;

  if (Math.random() < 0.02) {
    await db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(now - windowMs * 5).run();
  }

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (key, hits, window_start) VALUES (?, 1, ?)
       ON CONFLICT(key) DO UPDATE SET hits = hits + 1
       RETURNING hits`
    )
    .bind(key, windowStart)
    .first<{ hits: number }>();

  if ((row?.hits ?? 0) > maxHits) {
    c.res.headers.set('Retry-After', String(Math.ceil((windowStart + windowMs - now) / 1000)));
    throw new AppError(429, 'Too many requests. Please try again shortly.', 'RATE_LIMITED');
  }
}

export function errorHandler(err: unknown, c: AppContext) {
  if (err instanceof AppError) {
    return jsonError(c, err.status, err.message, err.code);
  }
  console.error(`[${c.get('requestId')}] Unhandled error`, err);
  return jsonError(c, 500, 'An unexpected error occurred.', 'INTERNAL_ERROR');
}

export const requestContextMiddleware: MiddlewareHandler<AppEnv> = async (c, next) => {
  c.set('config', getConfig(c.env, c.req.raw));
  c.set('requestId', randomId('req_'));
  c.set('auth', null);
  await next();
};
