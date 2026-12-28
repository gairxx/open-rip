import { describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import {
  buildCookieHeader,
  clearCookieHeader,
  constantTimeEqual,
  createSession,
  deleteSession,
  getAuth,
  getCookie,
  hashPassword,
  PBKDF2_ITERATIONS,
  verifyPassword,
  verifySessionToken,
} from '../src/worker/auth.ts';
import { ConfigError, getConfig, type Env } from '../src/worker/env.ts';
import {
  HOSTED_PACK_PRICE_CENTS,
  PACK_ARTWORK_PRESETS,
  SAAS_PLANS,
  getPublicPlansList,
  isValidStoreSlug,
  sanitizeArtworkUrl,
  sanitizeCustomDomain,
  sanitizeHexColor,
  sanitizeSlug,
} from '../src/worker/plans.ts';
import { evaluateSetOddsAndSolvency } from '../src/worker/solvency.ts';
import {
  AppError,
  errorHandler,
  getClientIp,
  originCheckMiddleware,
  parseBody,
  requestContextMiddleware,
  securityHeadersMiddleware,
} from '../src/worker/security.ts';
import { z } from 'zod';
import type { AppEnv } from '../src/worker/security.ts';

const SECRET = 'a'.repeat(40);

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: {} as D1Database,
    ASSETS: {} as Fetcher,
    APP_URL: 'https://grailrip.example',
    DEV_MODE: 'false',
    SESSION_SECRET: SECRET,
    ...overrides,
  };
}

/** Minimal D1 stub supporting only the sessions queries used by auth.ts. */
function sessionDb() {
  const rows = new Map<string, { id: string; user_id: string; role: string; expires_at: string }>();
  const db = {
    prepare(sql: string) {
      const params: unknown[] = [];
      return {
        bind(...values: unknown[]) {
          params.push(...values);
          return this;
        },
        async run() {
          if (sql.startsWith('INSERT INTO sessions')) {
            const [id, user_id, role, created_at, expires_at] = params as string[];
            void created_at;
            rows.set(id, { id, user_id, role, expires_at });
          } else if (sql.startsWith('DELETE FROM sessions')) {
            rows.delete(String(params[0]));
          }
          return { meta: { changes: 1 } };
        },
        async first<T>() {
          const id = String(params[0]);
          const row = rows.get(id);
          if (!row || row.expires_at <= new Date().toISOString()) return null;
          return row as unknown as T;
        },
      };
    },
  };
  return db as unknown as D1Database;
}

describe('getConfig', () => {
  it('rejects missing or short session secrets', () => {
    expect(() => getConfig(makeEnv({ SESSION_SECRET: '' }), new Request('https://a.example'))).toThrow(
      ConfigError
    );
    expect(() => getConfig(makeEnv({ SESSION_SECRET: 'short' }), new Request('https://a.example'))).toThrow(
      ConfigError
    );
  });

  it('enforces https origin outside DEV mode', () => {
    const config = getConfig(makeEnv({ APP_URL: 'http://localhost:5173' }), new Request('https://a.example'));
    expect(config.origin).toBe('https://localhost:5173');
    expect(config.devMode).toBe(false);
    expect(config.stripeMode).toBe('preview');
  });

  it('respects explicit DEV mode and detects Stripe key mode', () => {
    const dev = getConfig(
      makeEnv({ DEV_MODE: 'true', APP_URL: 'http://localhost:5173' }),
      new Request('http://localhost:5173')
    );
    expect(dev.devMode).toBe(true);
    expect(dev.origin).toBe('http://localhost:5173');

    const live = getConfig(
      makeEnv({ STRIPE_SECRET_KEY: 'sk_live_abc' }),
      new Request('https://a.example')
    );
    expect(live.stripeMode).toBe('live');
  });
});

describe('password hashing and cookie sessions', () => {
  it('hashes and verifies passwords with PBKDF2-SHA256 within the Workers 100k cap', async () => {
    expect(PBKDF2_ITERATIONS).toBeLessThanOrEqual(100_000);
    const hash = await hashPassword('correct-horse-battery');
    expect(hash).toMatch(new RegExp(`^pbkdf2_sha256\\$${PBKDF2_ITERATIONS}\\$[0-9a-f]{32}\\$[0-9a-f]{64}$`));
    expect(await verifyPassword('correct-horse-battery', hash)).toBe(true);
    expect(await verifyPassword('wrong-password', hash)).toBe(false);
    expect(await verifyPassword('correct-horse-battery', 'corrupt')).toBe(false);
  });

  it('fails closed (no throw) when Workers rejects legacy PBKDF2 iteration counts above 100,000', async () => {
    const hash = `pbkdf2_sha256$600000$${'ab'.repeat(16)}$${'cd'.repeat(32)}`;
    const original = crypto.subtle.deriveBits.bind(crypto.subtle);
    const spy = vi.spyOn(crypto.subtle, 'deriveBits').mockRejectedValue(
      new DOMException('Pbkdf2 failed: iteration counts above 100000 are not supported', 'NotSupportedError')
    );
    try {
      await expect(verifyPassword('any-password', hash)).resolves.toBe(false);
    } finally {
      spy.mockRestore();
      void original;
    }
  });

  it('uses constant-time equality', () => {
    expect(constantTimeEqual('abc', 'abc')).toBe(true);
    expect(constantTimeEqual('abc', 'abd')).toBe(false);
    expect(constantTimeEqual('abc', 'abcd')).toBe(false);
  });

  it('sets HttpOnly SameSite=Lax cookies with Secure only on https', () => {
    const config = getConfig(makeEnv(), new Request('https://a.example'));
    const secure = buildCookieHeader(config, 'gr_collector_session', 'tok', 3600);
    expect(secure).toContain('HttpOnly');
    expect(secure).toContain('SameSite=Lax');
    expect(secure).toContain('Secure');
    expect(clearCookieHeader(config, 'gr_collector_session')).toContain('Max-Age=0');

    const devConfig = getConfig(
      makeEnv({ DEV_MODE: 'true', APP_URL: 'http://localhost:5173' }),
      new Request('http://localhost:5173')
    );
    expect(buildCookieHeader(devConfig, 'gr_collector_session', 'tok', 3600)).not.toContain('Secure');
  });

  it('creates, verifies, and revokes D1-backed sessions; rejects tampering', async () => {
    const db = sessionDb();
    const config = getConfig(makeEnv(), new Request('https://a.example'));
    const { token, payload } = await createSession(db, config, {
      id: 'usr_123',
      email: 'collector@example.com',
      role: 'collector',
    });
    expect(await verifySessionToken(db, config, token)).toEqual(payload);
    expect(await verifySessionToken(db, config, `${token}tampered`)).toBeNull();

    const req = new Request('https://a.example/api/me', {
      headers: { Cookie: `gr_collector_session=${encodeURIComponent(token)}` },
    });
    expect(getCookie(req, 'gr_collector_session')).toBe(token);
    const auth = await getAuth(req, db, config, 'collector');
    expect(auth?.sub).toBe('usr_123');
    // Strict role binding: collector cookie cannot authenticate merchant routes.
    expect(await getAuth(req, db, config, 'merchant')).toBeNull();

    await deleteSession(db, payload.sid);
    expect(await verifySessionToken(db, config, token)).toBeNull();
  });
});

describe('plans and sanitizers', () => {
  it('returns public plans without internal fields', () => {
    const plans = getPublicPlansList();
    expect(plans.map((p) => p.id)).toEqual(['free', 'starter', 'growth', 'scale']);
    expect(plans.every((p) => p.monthlyPriceCents >= 0)).toBe(true);
  });

  it('positions the free tier as a hosted affiliate with 90% platform fee and no financial controls', () => {
    expect(SAAS_PLANS.free.monthlyPriceCents).toBe(0);
    expect(SAAS_PLANS.free.platformFeePct).toBe(90);
    expect(SAAS_PLANS.free.customPackPriceEnabled).toBe(false);
    expect(SAAS_PLANS.free.customDomainEnabled).toBe(false);
    expect(HOSTED_PACK_PRICE_CENTS).toBe(100);

    expect(SAAS_PLANS.starter.customPackPriceEnabled).toBe(true);
    expect(SAAS_PLANS.starter.platformFeePct).toBe(4);
    expect(SAAS_PLANS.growth.customDomainEnabled).toBe(true);
    expect(SAAS_PLANS.growth.platformFeePct).toBe(2);
    expect(SAAS_PLANS.scale.platformFeePct).toBe(0.75);
  });

  it('sanitizes slugs, colors, artwork URLs, and custom domains', () => {
    expect(sanitizeSlug('  My Cool Store!  ')).toBe('my-cool-store');
    expect(isValidStoreSlug('my-cool-store')).toBe(true);
    expect(isValidStoreSlug('a'.repeat(100))).toBe(false);
    expect(sanitizeHexColor('not-a-color')).toBe('#e11d48');
    expect(sanitizeHexColor('#2563eb')).toBe('#2563eb');
    expect(sanitizeArtworkUrl('javascript:alert(1)')).toBe(PACK_ARTWORK_PRESETS[0].url);
    expect(sanitizeArtworkUrl('https://cdn.example.com/pack.png')).toBe('https://cdn.example.com/pack.png');
    expect(sanitizeCustomDomain(' https://Cards.Example.COM/ ')).toBe('');
    expect(sanitizeCustomDomain('Cards.Example.COM')).toBe('cards.example.com');
    expect(sanitizeCustomDomain('127.0.0.1')).toBe('');
  });
});

describe('solvency-calibrated odds', () => {
  it('never exceeds the expected value ceiling and gates unaffordable cards', () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({
      productId: 1000 + i,
      groupId: 23237,
      categoryId: 3,
      game: 'pokemon' as const,
      gameLabel: 'Pokémon',
      setName: 'Test Set',
      name: `Card ${i}`,
      number: `${i + 1}/20`,
      rarityLabel: i > 17 ? 'Secret Rare' : 'Common',
      rarityTier: (i > 17 ? 'secret' : 'common') as 'secret' | 'common',
      holoStyle: 'regular' as const,
      marketPriceCents: i > 17 ? 500000 : 25 + i,
      lowPriceCents: 10,
      midPriceCents: 25,
      imageUrl: '',
      tcgplayerUrl: '',
      inStock: true,
      availableListings: 10,
    }));

    const evalResult = evaluateSetOddsAndSolvency(cards, 96000, 78);
    expect(evalResult.gatedCards).toHaveLength(2);
    expect(evalResult.eligibleCards).toHaveLength(18);
    expect(evalResult.expectedValueCents).toBeLessThanOrEqual(78);
    expect(evalResult.gatedCards.every((c) => evalResult.cardOdds[c.productId] === 0)).toBe(true);

    const probSum = Object.values(evalResult.cardOdds).reduce((a, b) => a + b, 0);
    expect(probSum).toBeCloseTo(1, 3);
    expect(evalResult.tierOdds.reduce((sum, t) => sum + t.probability, 0)).toBeCloseTo(1, 3);
  });
});

describe('security middleware', () => {
  it('blocks cross-origin state-changing requests and sets baseline headers', async () => {
    const app = new Hono<AppEnv>();
    app.use('*', requestContextMiddleware);
    app.use('*', securityHeadersMiddleware);
    app.use('*', originCheckMiddleware);
    app.post('/test', (c) => c.json({ ok: true }));
    app.get('/test', (c) => c.json({ ok: true }));
    app.post('/validated', async (c) => {
      const body = await parseBody(c, z.object({ amount: z.number().int().positive() }));
      return c.json(body);
    });
    app.onError(errorHandler);

    const env = makeEnv();
    const blocked = await app.request(
      'https://a.example/test',
      { method: 'POST', headers: { Origin: 'https://evil.example' } },
      env as never
    );
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(blocked.headers.get('Content-Security-Policy')).toContain(
      "script-src 'self' https://js.stripe.com"
    );
    expect(blocked.headers.get('Content-Security-Policy')).not.toContain('unsafe-eval');
    expect(blocked.headers.get('X-Request-Id')).toMatch(/^req_/);

    const allowed = await app.request(
      'https://a.example/test',
      { method: 'POST', headers: { Origin: 'https://grailrip.example' } },
      env as never
    );
    expect(allowed.status).toBe(200);

    const invalid = await app.request(
      'https://a.example/validated',
      { method: 'POST', body: JSON.stringify({ amount: -1 }) },
      env as never
    );
    expect(invalid.status).toBe(400);
    expect(
      getClientIp({
        req: { header: (name: string) => (name === 'CF-Connecting-IP' ? '1.2.3.4' : null) },
      } as unknown as Parameters<typeof getClientIp>[0])
    ).toBe('1.2.3.4');
    expect(new AppError(401, 'nope').status).toBe(401);
  });
});
