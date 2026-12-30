import { Hono } from 'hono';
import { z } from 'zod';
import { randomId } from '../auth.ts';
import {
  computeSetSolvencyMetrics,
  computeSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeUserForClient,
} from '../db.ts';
import { AppError, parseBody, type AppEnv } from '../security.ts';
import { listPokemonSets } from '../tcgplayer.ts';
import { requireAdmin, requireDevMode } from './helpers.ts';

export const adminRoutes = new Hono<AppEnv>();

adminRoutes.get('/api/admin/overview', async (c) => {
  await requireAdmin(c);
  const sets = await listPokemonSets(c.get('config').tcgp);
  const overview = await readStore(c.env.DB, (store) => {
    const solvency = computeSolvencyMetrics(store);
    const setFinancials = sets.map((s) => ({
      name: s.name,
      abbreviation: s.abbreviation,
      ...computeSetSolvencyMetrics(store, s.groupId, FLAGSHIP_STORE_ID),
    }));
    const totalRips = store.monthlyHistory.reduce((sum, m) => sum + m.ripsCount, 0);
    const totalGrossSalesCents = store.monthlyHistory.reduce((sum, m) => sum + m.grossSalesCents, 0);
    const totalNetProfitCents = store.monthlyHistory.reduce((sum, m) => sum + m.netProfitCents, 0);
    const rarityCounts = store.pulls
      .filter((p) => (p.pullKind || 'paid') === 'paid')
      .reduce<Record<string, number>>((acc, p) => {
      acc[p.card.rarityTier] = (acc[p.card.rarityTier] || 0) + 1;
      return acc;
    }, {});

    return {
      solvency,
      setFinancials,
      kpis: {
        totalRips,
        totalGrossSalesCents,
        totalNetProfitCents,
        activeShipments: store.shipments.filter((s) => s.status !== 'delivered').length,
        pendingKycCount: store.users.filter((u) => u.kycStatus === 'pending').length,
        totalUsers: store.users.length,
      },
      monthlyHistory: store.monthlyHistory,
      rarityCounts,
      shipments: store.shipments.slice(0, 100),
      users: store.users.map(sanitizeUserForClient),
      withdrawals: store.withdrawals.slice(0, 100),
      recentPulls: store.pulls.slice(0, 30),
      recentLedger: store.ledger.slice(0, 40),
    };
  });
  return c.json(overview);
});

adminRoutes.post('/api/admin/liquidity', async (c) => {
  await requireAdmin(c);
  const body = await parseBody(
    c,
    z.object({
      action: z.enum(['deposit', 'withdraw']).default('deposit'),
      amountCents: z.number().int().min(0).max(100_000_000),
      safetyBufferCents: z.number().int().min(0).max(100_000_000).optional(),
    })
  );
  const solvency = await mutateStore(c.env.DB, (store) => {
    if (body.amountCents > 0) {
      if (body.action === 'deposit') {
        store.liquidity.treasuryReserveCents += body.amountCents;
      } else {
        const metrics = computeSolvencyMetrics(store);
        if (body.amountCents > metrics.maxAffordableCardCents) {
          throw new AppError(
            400,
            'Withdrawal denied: cannot reduce treasury reserve below active user liabilities + safety buffer.',
            'CANNOT_BREACH_LIABILITIES'
          );
        }
        store.liquidity.treasuryReserveCents -= body.amountCents;
      }
      store.ledger.unshift({
        id: `led_${randomId('')}`,
        storeId: FLAGSHIP_STORE_ID,
        type: body.action === 'deposit' ? 'treasury_injection' : 'treasury_withdrawal',
        amountCents: body.action === 'deposit' ? body.amountCents : -body.amountCents,
        referenceId: `ADMIN-TREASURY-${Date.now()}`,
        description: `Admin treasury ${body.action}: $${(body.amountCents / 100).toLocaleString()}`,
        createdAt: new Date().toISOString(),
      });
    }
    if (body.safetyBufferCents !== undefined) {
      store.liquidity.safetyBufferCents = body.safetyBufferCents;
    }
    store.liquidity.lastUpdatedAt = new Date().toISOString();
    return computeSolvencyMetrics(store);
  });
  return c.json({ solvency });
});

adminRoutes.post('/api/admin/kyc/:userId', async (c) => {
  await requireAdmin(c);
  const userId = c.req.param('userId');
  const body = await parseBody(
    c,
    z.object({
      decision: z.enum(['verified', 'rejected']),
      notes: z.string().trim().max(140).optional(),
    })
  );
  const user = await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === userId);
    if (!found) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    found.kycStatus = body.decision;
    found.kycNotes =
      body.notes ||
      (body.decision === 'verified' ? 'Verified by compliance admin' : 'Verification rejected');
    return sanitizeUserForClient(found);
  });
  return c.json({ user });
});

adminRoutes.patch('/api/admin/shipments/:shipmentId', async (c) => {
  await requireAdmin(c);
  const shipmentId = c.req.param('shipmentId');
  const body = await parseBody(
    c,
    z.object({ status: z.enum(['label_generated', 'tcgp_ordered', 'in_transit', 'delivered']) })
  );
  const shipment = await mutateStore(c.env.DB, (store) => {
    const found = store.shipments.find((s) => s.id === shipmentId);
    if (!found) throw new AppError(404, 'Shipment not found.', 'SHIPMENT_NOT_FOUND');
    found.status = body.status;
    found.updatedAt = new Date().toISOString();
    const pull = store.pulls.find((p) => p.id === found.pullId);
    if (pull) {
      if (body.status === 'in_transit') pull.status = 'shipped';
      if (body.status === 'delivered') pull.status = 'delivered';
    }
    return found;
  });
  return c.json({ shipment });
});

adminRoutes.post('/api/admin/test-credit/:userId', async (c) => {
  requireDevMode(c);
  await requireAdmin(c);
  const userId = c.req.param('userId');
  const body = await parseBody(c, z.object({ amountCents: z.number().int().min(100).max(50000).default(2500) }));
  const user = await mutateStore(c.env.DB, (store) => {
    const found = store.users.find((u) => u.id === userId);
    if (!found) throw new AppError(404, 'User not found.', 'USER_NOT_FOUND');
    found.balanceCents += body.amountCents;
    store.liquidity.treasuryReserveCents += body.amountCents;
    const nowIso = new Date().toISOString();
    store.liquidity.lastUpdatedAt = nowIso;
    store.ledger.unshift({
      id: `led_${randomId('')}`,
      type: 'stripe_deposit',
      amountCents: body.amountCents,
      userId: found.id,
      referenceId: `ADMIN-DEBUG-${randomId('').toUpperCase()}`,
      description: `DEV admin credit ($${(body.amountCents / 100).toFixed(2)}) granted to ${found.email}`,
      createdAt: nowIso,
    });
    return sanitizeUserForClient(found);
  });
  return c.json({ user }, 201);
});
