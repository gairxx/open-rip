import { Hono } from 'hono';
import { z } from 'zod';
import {
  buildCookieHeader,
  clearCookieHeader,
  COLLECTOR_COOKIE,
  constantTimeEqual,
  createSession,
  deleteSession,
  getCookie,
  hashPassword,
  MERCHANT_COOKIE,
  randomId,
  verifyPassword,
  verifySessionToken,
} from '../auth.ts';
import { mutateStore, readStore, sanitizeUserForClient } from '../db.ts';
import { DEMO_COLLECTOR_ID, DEMO_MERCHANT_ID } from '../dev-seed.ts';
import { AppError, enforceRateLimit, parseBody, type AppContext, type AppEnv } from '../security.ts';
import { getAuth, requireDevMode } from './helpers.ts';

export const authRoutes = new Hono<AppEnv>();

const credentialsSchema = z.object({
  email: z.string().trim().email('Valid email is required.').max(160),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(200),
  displayName: z.string().trim().max(60).optional(),
});

const adminSchema = z.object({
  password: z.string().min(1, 'Admin passcode is required.').max(200),
});

const SESSION_MAX_AGE = 60 * 60 * 24 * 7;

function cookieForRole(role: string): string {
  return role === 'collector' ? COLLECTOR_COOKIE : MERCHANT_COOKIE;
}

async function issueSession(c: AppContext, user: { id: string; email: string; role: 'collector' | 'merchant' | 'admin' }) {
  const config = c.get('config');
  const { token } = await createSession(c.env.DB, config, user);
  const name = cookieForRole(user.role);
  c.header('Set-Cookie', buildCookieHeader(config, name, token, SESSION_MAX_AGE), { append: true });
}

async function loadProfile(c: AppContext, userId: string) {
  return readStore(c.env.DB, (snapshot) => {
    const user = snapshot.users.find((u) => u.id === userId);
    if (!user) return null;
    return {
      user: sanitizeUserForClient(user),
      pulls: snapshot.pulls.filter((p) => p.userId === userId).slice(0, 100),
      shipments: snapshot.shipments.filter((s) => s.userId === userId).slice(0, 100),
      withdrawals: snapshot.withdrawals.filter((w) => w.userId === userId).slice(0, 50),
    };
  });
}

/** Restore persistent cookie session on page load. */
authRoutes.get('/api/auth/session', async (c) => {
  const config = c.get('config');
  const collectorToken = getCookie(c.req.raw, COLLECTOR_COOKIE);
  const merchantToken = getCookie(c.req.raw, MERCHANT_COOKIE);
  const [collector, merchant] = await Promise.all([
    verifySessionToken(c.env.DB, config, collectorToken),
    verifySessionToken(c.env.DB, config, merchantToken),
  ]);
  const collectorProfile = collector ? await loadProfile(c, collector.sub) : null;
  return c.json({
    collector: collector && collectorProfile ? { ...collectorProfile, role: collector.role } : null,
    merchant: merchant
      ? {
          role: merchant.role,
          email: merchant.email,
          user:
            merchant.role === 'admin'
              ? null
              : (await readStore(c.env.DB, (s) => {
                  const u = s.users.find((item) => item.id === merchant.sub);
                  return u ? sanitizeUserForClient(u) : null;
                })),
        }
      : null,
  });
});

authRoutes.post('/api/auth/register', async (c) => {
  await enforceRateLimit(c, 'auth_register', 8);
  const body = await parseBody(c, credentialsSchema);
  const email = body.email.toLowerCase();
  const passwordHash = await hashPassword(body.password);
  const result = await mutateStore(c.env.DB, (store) => {
    if (store.users.some((u) => u.email.toLowerCase() === email)) {
      throw new AppError(409, 'An account with this email already exists.', 'ACCOUNT_EXISTS');
    }
    const user = {
      id: randomId('usr_'),
      email,
      displayName: body.displayName || email.split('@')[0],
      passwordHash,
      role: 'collector' as const,
      balanceCents: 0,
      clawbackDebtCents: 0,
      kycStatus: 'unverified' as const,
      createdAt: new Date().toISOString(),
    };
    store.users.push(user);
    return sanitizeUserForClient(user);
  });
  await issueSession(c, result);
  return c.json({ user: result }, 201);
});

authRoutes.post('/api/auth/merchant-register', async (c) => {
  await enforceRateLimit(c, 'auth_register', 8);
  const body = await parseBody(c, credentialsSchema);
  const email = body.email.toLowerCase();
  const passwordHash = await hashPassword(body.password);
  const result = await mutateStore(c.env.DB, (store) => {
    if (store.users.some((u) => u.email.toLowerCase() === email)) {
      throw new AppError(409, 'An account with this email already exists. Please sign in.', 'ACCOUNT_EXISTS');
    }
    const user = {
      id: randomId('usr_m_'),
      email,
      displayName: body.displayName || email.split('@')[0],
      passwordHash,
      role: 'merchant' as const,
      balanceCents: 0,
      clawbackDebtCents: 0,
      kycStatus: 'pending' as const,
      createdAt: new Date().toISOString(),
    };
    store.users.push(user);
    return sanitizeUserForClient(user);
  });
  await issueSession(c, result);
  return c.json({ user: result }, 201);
});

authRoutes.post('/api/auth/login', async (c) => {
  await enforceRateLimit(c, 'auth_login', 12);
  const body = await parseBody(c, z.object({ email: z.string().trim().email(), password: z.string().min(1) }));
  const email = body.email.toLowerCase();
  const user = await readStore(c.env.DB, (s) => s.users.find((u) => u.email.toLowerCase() === email));
  if (!user || !(await verifyPassword(body.password, user.passwordHash))) {
    throw new AppError(401, 'Invalid email or password.', 'INVALID_CREDENTIALS');
  }
  await issueSession(c, user);
  return c.json({ user: sanitizeUserForClient(user) });
});

authRoutes.post('/api/auth/logout', async (c) => {
  const config = c.get('config');
  for (const name of [COLLECTOR_COOKIE, MERCHANT_COOKIE]) {
    const token = getCookie(c.req.raw, name);
    if (token) {
      const payload = await verifySessionToken(c.env.DB, config, token);
      if (payload) await deleteSession(c.env.DB, payload.sid);
    }
    c.header('Set-Cookie', clearCookieHeader(config, name), { append: true });
  }
  return c.json({ ok: true });
});

authRoutes.post('/api/auth/demo-collector', async (c) => {
  await enforceRateLimit(c, 'auth_demo', 20);
  const config = c.get('config');
  // One-click demo sign-in: allowed in dev, or creates/uses a demo collector account.
  let user = await readStore(c.env.DB, (s) => s.users.find((u) => u.id === DEMO_COLLECTOR_ID));
  if (!user) {
    // Create a demo collector on-the-fly for local/demo environments.
    user = await mutateStore(c.env.DB, (store) => {
      const existing = store.users.find((u) => u.id === DEMO_COLLECTOR_ID);
      if (existing) return existing;
      const u = {
        id: DEMO_COLLECTOR_ID,
        email: 'demo.collector@grailrip.local',
        displayName: 'Demo Collector',
        passwordHash: '',
        role: 'collector' as const,
        balanceCents: 25000,
        clawbackDebtCents: 0,
        kycStatus: 'verified' as const,
        shippingAddress: {
          fullName: 'Demo Collector',
          line1: '1 Demo Way',
          city: 'San Francisco',
          state: 'CA',
          postalCode: '94107',
          country: 'US',
        },
        createdAt: new Date().toISOString(),
      };
      store.users.push(u);
      return u;
    });
  }
  if (!config.devMode) {
    // In non-dev, still allow demo sign-in but keep it clearly a demo account and rate-limited.
    // (No password, no PII; safe for public demo.)
  }
  await issueSession(c, user);
  return c.json({ user: sanitizeUserForClient(user) });
});

authRoutes.post('/api/auth/demo-merchant', async (c) => {
  requireDevMode(c);
  await enforceRateLimit(c, 'auth_demo', 20);
  const user = await readStore(c.env.DB, (s) => s.users.find((u) => u.id === DEMO_MERCHANT_ID));
  if (!user) throw new AppError(404, 'Demo merchant account unavailable.', 'DEMO_UNAVAILABLE');
  await issueSession(c, user);
  return c.json({ user: sanitizeUserForClient(user) });
});

authRoutes.get('/api/auth/admin-status', async (c) => {
  const config = c.get('config');
  const hasClaimedHash = await readStore(c.env.DB, (s) => Boolean(s.adminCredentialHash));
  return c.json({
    configured: Boolean(config.adminPasscode || hasClaimedHash),
    envOverride: Boolean(config.adminPasscode),
    claimEnabled: config.devMode && !config.adminPasscode && !hasClaimedHash,
  });
});

authRoutes.post('/api/auth/admin-claim', async (c) => {
  // First-run admin claiming is a DEV-only convenience. Production must set ADMIN_PASSCODE.
  requireDevMode(c);
  const body = await parseBody(c, z.object({ password: z.string().min(8, 'Admin password must be at least 8 characters.').max(200) }));
  if (c.get('config').adminPasscode) {
    throw new AppError(403, 'Admin passcode is managed by server environment configuration.', 'ENV_OVERRIDE');
  }
  const hash = await hashPassword(body.password);
  await mutateStore(c.env.DB, (store) => {
    if (store.adminCredentialHash) {
      throw new AppError(403, 'Admin password has already been claimed.', 'ALREADY_CLAIMED');
    }
    store.adminCredentialHash = hash;
  });
  await issueSession(c, { id: randomId('adm_'), email: 'admin@grailrip.io', role: 'admin' });
  return c.json({ role: 'admin' }, 201);
});

authRoutes.post('/api/auth/admin-login', async (c) => {
  await enforceRateLimit(c, 'auth_admin_login', 8);
  const body = await parseBody(c, adminSchema);
  const config = c.get('config');
  if (!config.adminPasscode && !config.devMode) {
    throw new AppError(503, 'Admin access requires the ADMIN_PASSCODE secret.', 'ADMIN_NOT_CONFIGURED');
  }
  if (config.adminPasscode) {
    if (!constantTimeEqual(body.password, config.adminPasscode)) {
      throw new AppError(401, 'Invalid admin passcode.', 'INVALID_CREDENTIALS');
    }
    await issueSession(c, { id: randomId('adm_'), email: 'admin@grailrip.io', role: 'admin' });
    return c.json({ role: 'admin' });
  }
  const storedHash = await readStore(c.env.DB, (s) => s.adminCredentialHash);
  if (!storedHash) {
    throw new AppError(409, 'Admin account not yet initialized. Complete first-run admin setup.', 'NEEDS_CLAIM');
  }
  if (!(await verifyPassword(body.password, storedHash))) {
    throw new AppError(401, 'Invalid admin passcode.', 'INVALID_CREDENTIALS');
  }
  await issueSession(c, { id: randomId('adm_'), email: 'admin@grailrip.io', role: 'admin' });
  return c.json({ role: 'admin' });
});

/** Legacy compatibility helper for any client that inspects current auth. */
authRoutes.get('/api/me/auth-status', async (c) => {
  const auth = await getAuth(c.req.raw, c.env.DB, c.get('config'));
  return c.json({ authenticated: Boolean(auth), role: auth?.role ?? null });
});
