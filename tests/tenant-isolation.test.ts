import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import app from '../src/worker/index.ts';
import { createSqliteD1 } from './helpers/d1-sqlite.ts';
import { mutateStore } from '../src/worker/db.ts';

const ORIGIN = 'http://localhost:5173';

function jsonReq(method: string, path: string, body?: unknown, cookie?: string, origin = ORIGIN) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    Origin: origin,
    'CF-Connecting-IP': `203.0.113.${Math.floor(Math.random() * 200) + 1}`,
  });
  if (cookie) headers.set('Cookie', cookie);
  return new Request(`${ORIGIN}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function doFetch(d1: D1Database, request: Request) {
  const env = {
    DB: d1,
    ASSETS: { fetch: async () => new Response('asset', { status: 200 }) },
    DEV_MODE: 'true',
    ADMIN_PASSCODE: 'admin-test-passcode',
    SESSION_SECRET: 'test-session-secret-0123456789-abcdef0123456789',
    APP_URL: ORIGIN,
  } as any;
  return app.fetch(request, env, {} as ExecutionContext);
}

async function api(d1: D1Database, method: string, path: string, body?: unknown, cookie?: string) {
  const res = await doFetch(d1, jsonReq(method, path, body, cookie));
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers, text };
}

function getSetCookie(res: { headers: Headers }, name: string): string {
  const all = (res.headers as any).getAll?.('Set-Cookie') || [res.headers.get('Set-Cookie')].filter(Boolean);
  for (const c of all) {
    const m = String(c).match(new RegExp(`(?:^|,\\s*)${name}=([^;]+)`));
    if (m) return `${name}=${m[1]}`;
  }
  // fallback
  const raw = all.join(',');
  const m = raw.match(new RegExp(`${name}=([^;]+)`));
  return m ? `${name}=${m[1]}` : '';
}

async function registerMerchant(d1: D1Database, email: string) {
  const res = await api(d1, 'POST', '/api/auth/merchant-register', {
    email,
    password: 'Password123!',
    displayName: email.split('@')[0],
  });
  expect(res.status).toBe(201);
  const cookie = getSetCookie(res, 'gr_merchant_session');
  expect(cookie).toContain('gr_merchant_session=');
  return { cookie, user: res.data.user };
}

async function registerCollector(d1: D1Database, email: string) {
  const res = await api(d1, 'POST', '/api/auth/register', {
    email,
    password: 'Password123!',
    displayName: email.split('@')[0],
  });
  expect(res.status).toBe(201);
  const cookie = getSetCookie(res, 'gr_collector_session');
  expect(cookie).toContain('gr_collector_session=');
  return { cookie, user: res.data.user };
}

async function createStore(d1: D1Database, merchantCookie: string, name: string, slug: string) {
  const res = await api(d1, 'POST', '/api/merchant/stores', {
    name,
    slug,
    planTier: 'free',
  }, merchantCookie);
  expect(res.status).toBe(201);
  return res.data.store;
}

describe('multi-tenant isolation', () => {
  let handle: ReturnType<typeof createSqliteD1>;

  beforeEach(() => {
    handle = createSqliteD1();
  });
  afterEach(() => {
    handle.close();
  });

  it('Tenant A cannot see Tenant B customers/transactions/shipments/analytics and ID lookups return 404', async () => {
    const merchA = await registerMerchant(handle.d1, 'a-merchant@example.com');
    const merchB = await registerMerchant(handle.d1, 'b-merchant@example.com');
    const colA = await registerCollector(handle.d1, 'alice.customer@example.com');
    const colB = await registerCollector(handle.d1, 'bob.customer@example.com');

    const storeA = await createStore(handle.d1, merchA.cookie, 'Store A', 'store-a');
    const storeB = await createStore(handle.d1, merchB.cookie, 'Store B', 'store-b');

    // Seed tenant-owned rows directly (simulating real activity) with explicit tenant IDs.
    await mutateStore(handle.d1, (data) => {
      const now = new Date().toISOString();
      data.pulls.unshift({
        id: 'pull_a_1',
        storeId: storeA.id,
        userId: colA.user.id,
        userEmail: 'alice.customer@example.com',
        groupId: 23237,
        setName: 'Surging Sparks',
        card: {
          productId: 1, groupId: 23237, setName: 'Surging Sparks', name: 'Pikachu', number: '1',
          rarityLabel: 'Common', rarityTier: 'common', holoStyle: 'regular',
          marketPriceCents: 100, lowPriceCents: 80, midPriceCents: 90, imageUrl: '', tcgplayerUrl: '', inStock: true, availableListings: 1,
        },
        packCostCents: 100,
        paymentSource: 'stripe',
        pullKind: 'paid',
        status: 'vaulted',
        maxAffordableAtPullCents: 1000,
        expectedValueAtPullCents: 78,
        fairOddsProbability: 0.1,
        createdAt: now,
      } as any);
      data.pulls.unshift({
        id: 'pull_b_1',
        storeId: storeB.id,
        userId: colB.user.id,
        userEmail: 'bob.customer@example.com',
        groupId: 23237,
        setName: 'Surging Sparks',
        card: {
          productId: 2, groupId: 23237, setName: 'Surging Sparks', name: 'Charizard', number: '2',
          rarityLabel: 'Ultra', rarityTier: 'ultra', holoStyle: 'v',
          marketPriceCents: 5000, lowPriceCents: 4000, midPriceCents: 4500, imageUrl: '', tcgplayerUrl: '', inStock: true, availableListings: 1,
        },
        packCostCents: 100,
        paymentSource: 'stripe',
        pullKind: 'paid',
        status: 'vaulted',
        maxAffordableAtPullCents: 1000,
        expectedValueAtPullCents: 78,
        fairOddsProbability: 0.01,
        createdAt: now,
      } as any);
      data.shipments.unshift({
        id: 'ship_b_1',
        storeId: storeB.id,
        pullId: 'pull_b_1',
        userId: colB.user.id,
        userEmail: 'bob.customer@example.com',
        card: (data.pulls.find((p) => p.id === 'pull_b_1') as any).card,
        shippingAddress: { fullName: 'Bob', line1: '1 Secret St', city: 'NYC', state: 'NY', postalCode: '10001', country: 'US' },
        tcgpOrderId: 'tcgp_1',
        tcgpStockVerified: true,
        tcgpWholesaleCostCents: 100,
        carrier: 'USPS Priority',
        trackingNumber: 'TRACKB',
        labelId: 'lbl_b',
        weightOz: 4,
        postageCostCents: 500,
        status: 'label_generated',
        createdAt: now,
        updatedAt: now,
      } as any);
    });

    // 1) Tenant A list/overview returns zero Tenant B rows.
    const overviewA = await api(handle.d1, 'GET', `/api/merchant/stores/${storeA.id}/overview`, undefined, merchA.cookie);
    expect(overviewA.status).toBe(200);
    const body = JSON.stringify(overviewA.data);
    expect(body).not.toContain('bob.customer@example.com');
    expect(body).not.toContain('pull_b_1');
    expect(body).not.toContain('ship_b_1');
    expect(body).not.toContain('TRACKB');
    expect(body).not.toContain(colB.user.id);
    // A's own data is present
    expect(body).toContain('pull_a_1');
    expect(overviewA.data.customers).toHaveLength(1);
    expect(overviewA.data.customers[0].id).toBe(colA.user.id);
    // PII minimization
    expect(overviewA.data.customers[0].emailMasked).toContain('***');
    expect(overviewA.data.customers[0].email).toBeUndefined();
    expect(overviewA.data.customers[0].passwordHash).toBeUndefined();
    expect(overviewA.data.customers[0].stripeConnectAccountId).toBeUndefined();

    // 2) Tenant A cannot access Tenant B store/IDs (URL params) -> 404 (no existence leak).
    const crossOverview = await api(handle.d1, 'GET', `/api/merchant/stores/${storeB.id}/overview`, undefined, merchA.cookie);
    expect(crossOverview.status).toBe(404);

    const crossShipment = await api(handle.d1, 'PATCH', `/api/merchant/stores/${storeA.id}/shipments/ship_b_1`, { status: 'in_transit' }, merchA.cookie);
    expect(crossShipment.status).toBe(404);

    const crossKyc = await api(handle.d1, 'POST', `/api/merchant/stores/${storeA.id}/kyc/${colB.user.id}`, { decision: 'verified' }, merchA.cookie);
    expect(crossKyc.status).toBe(404);

    // Passing Tenant B storeId in body/query cannot pivot access.
    const crossPlan = await api(handle.d1, 'POST', `/api/merchant/stores/${storeB.id}/plan`, { planTier: 'free', storeId: storeB.id }, merchA.cookie);
    expect(crossPlan.status).toBe(404);

    // 3) Unauthenticated requests to merchant/admin routes return 401.
    const unauthMerchant = await api(handle.d1, 'GET', `/api/merchant/stores/${storeA.id}/overview`);
    expect(unauthMerchant.status).toBe(401);
    const unauthAdmin = await api(handle.d1, 'GET', '/api/admin/overview');
    expect(unauthAdmin.status).toBe(401);

    // 4) End-user cannot access merchant or admin endpoints.
    const userToMerchant = await api(handle.d1, 'GET', `/api/merchant/stores/${storeA.id}/overview`, undefined, colA.cookie);
    expect(userToMerchant.status).toBe(401); // no merchant cookie present => unauthenticated for merchant guard
    const userToAdmin = await api(handle.d1, 'GET', '/api/admin/overview', undefined, colA.cookie);
    expect(userToAdmin.status).toBe(401);

    // Collector cannot access another user's pull (IDOR) -> 404.
    const colAGetB = await api(handle.d1, 'POST', `/api/pulls/pull_b_1/sell`, undefined, colA.cookie);
    expect(colAGetB.status).toBe(404);
  });

  it('merchant routes reject admin/collector session on merchant cookie context (role separation)', async () => {
    const merchA = await registerMerchant(handle.d1, 'owner@example.com');
    const storeA = await createStore(handle.d1, merchA.cookie, 'Store A', 'store-a2');

    // Admin login gets merchant-cookie role=admin; must NOT access merchant tenant routes.
    const adminLogin = await api(handle.d1, 'POST', '/api/auth/admin-login', { password: 'admin-test-passcode' });
    expect(adminLogin.status).toBe(200);
    const adminCookie = getSetCookie(adminLogin, 'gr_merchant_session');
    const adminToMerchant = await api(handle.d1, 'GET', `/api/merchant/stores/${storeA.id}/overview`, undefined, adminCookie);
    expect([401,403]).toContain(adminToMerchant.status); // default deny for admin on tenant routes

    // But admin can access admin route.
    const adminOk = await api(handle.d1, 'GET', '/api/admin/overview', undefined, adminCookie);
    expect(adminOk.status).toBe(200);
  });
});
