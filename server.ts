import 'dotenv/config';
import crypto from 'crypto';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import {
  type AuthenticatedRequest,
  constantTimeStringEqual,
  hashPassword,
  requireAdmin,
  requireAuth,
  requireMerchant,
  sanitizeUserForClient,
  signSessionToken,
  verifyPassword,
} from './server/auth.ts';
import {
  computeSetSolvencyMetrics,
  computeSolvencyMetrics,
  computeStoreSolvencyMetrics,
  FLAGSHIP_STORE_ID,
  mutateStore,
  readStore,
  sanitizeStoreForPublic,
} from './server/db.ts';
import { createPartnerShippingLabel } from './server/logistics.ts';
import {
  getPublicPlansList,
  isValidStoreSlug,
  PACK_ARTWORK_PRESETS,
  SAAS_PLANS,
  sanitizeArtworkUrl,
  sanitizeCustomDomain,
  sanitizeHexColor,
  sanitizeSlug,
  STORE_ACCENT_PRESETS,
} from './server/plans.ts';
import { drawFairSolvencyCard, evaluateSetOddsAndSolvency } from './server/solvency.ts';
import {
  createStripeCheckout,
  createStripeSubscriptionCheckout,
  createStripeWithdrawalTransfer,
  isLiveStripeConfigured,
  verifyStripePaymentSession,
  verifyStripeSubscriptionSession,
} from './server/stripeService.ts';
import {
  getCardsForSet,
  getTcgplayerIntegrationMode,
  listPokemonSets,
  TCG_GAMES,
  verifyStockAndPlaceTcgpOrder,
} from './server/tcgplayer.ts';
import type { PlanTier, PullRecord, RipStore, ShippingAddress, User } from './server/types.ts';

const PORT = 3000;
const PACK_PRICE_CENTS = 100; // $1.00 per rip
const MIN_WITHDRAWAL_CENTS = 500; // $5.00 minimum withdrawal

function isTestCreditsAllowed(): boolean {
  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim() || '';
  return !stripeKey.startsWith('sk_live_');
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // =========================================================================
  // Health & Public Platform Status
  // =========================================================================
  app.get('/api/health', async (_req, res) => {
    res.json({
      ok: true,
      stripeMode: isLiveStripeConfigured() ? 'live' : 'preview_checkout',
      tcgplayerMode: getTcgplayerIntegrationMode(),
      testCreditsEnabled: isTestCreditsAllowed(),
    });
  });

  // =========================================================================
  // SaaS Plans & Public Multi-Tenant Storefront Directory
  // =========================================================================
  app.get('/api/plans', (_req, res) => {
    res.json({
      plans: getPublicPlansList(),
      accentPresets: STORE_ACCENT_PRESETS,
      packArtworkPresets: PACK_ARTWORK_PRESETS,
    });
  });

  app.get('/api/stores', async (_req, res) => {
    const stores = await readStore((store) =>
      store.stores
        .filter((s) => s.status === 'live' && s.subscriptionStatus !== 'canceled')
        .map(sanitizeStoreForPublic)
    );
    res.json({ stores });
  });

  app.get('/api/stores/:slug', async (req, res) => {
    const slug = sanitizeSlug(String(req.params.slug || ''));
    if (!slug) {
      res.status(400).json({ error: 'Invalid storefront slug.' });
      return;
    }
    const allSets = await listPokemonSets();
    const found = await readStore((store) => {
      const s = store.stores.find((item) => item.slug === slug);
      if (!s || s.status !== 'live') return null;
      return sanitizeStoreForPublic(s);
    });
    if (!found) {
      res.status(404).json({ error: 'Storefront not found or currently paused.' });
      return;
    }
    const enabledSets =
      found.enabledSetIds.length > 0
        ? allSets.filter((st) => found.enabledSetIds.includes(st.groupId))
        : allSets;
    res.json({
      store: found,
      sets: enabledSets.length > 0 ? enabledSets : allSets,
    });
  });

  // =========================================================================
  // Public Live Community Pulls (Scoped per Storefront, Zero PII)
  // =========================================================================
  app.get('/api/recent-pulls', async (req, res) => {
    const storeSlug = req.query.storeSlug ? sanitizeSlug(String(req.query.storeSlug)) : '';
    const pulls = await readStore((store) => {
      const targetStore = storeSlug
        ? store.stores.find((s) => s.slug === storeSlug)
        : store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
      const usersById = new Map(store.users.map((u) => [u.id, u]));
      const filtered = targetStore
        ? store.pulls.filter((p) => p.storeId === targetStore.id)
        : store.pulls;
      return filtered.slice(0, 12).map((p) => {
        const owner = usersById.get(p.userId);
        const rawName = (owner?.displayName || p.userEmail.split('@')[0] || 'Collector').trim();
        const parts = rawName.split(/\s+/);
        const collectorHandle =
          parts.length > 1
            ? `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
            : `${rawName.slice(0, 10)}`;

        return {
          id: p.id,
          collectorHandle,
          setName: p.setName,
          cardName: p.card.name,
          cardNumber: p.card.number,
          imageUrl: p.card.imageUrl,
          rarityLabel: p.card.rarityLabel,
          rarityTier: p.card.rarityTier,
          marketPriceCents: p.card.marketPriceCents,
          createdAt: p.createdAt,
        };
      });
    });
    res.json({ pulls });
  });

  // =========================================================================
  // Auth Routes (Collector & Admin)
  // =========================================================================
  app.post('/api/auth/register', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.displayName || '').trim() || email.split('@')[0];

    if (!email || !email.includes('@') || password.length < 6) {
      res.status(400).json({ error: 'Valid email and password (min 6 chars) are required.' });
      return;
    }

    try {
      const result = await mutateStore((store) => {
        if (store.users.some((u) => u.email === email)) {
          throw new Error('ACCOUNT_EXISTS');
        }
        const user: User = {
          id: `usr_${crypto.randomBytes(6).toString('hex')}`,
          email,
          displayName: displayName.slice(0, 60),
          passwordHash: hashPassword(password),
          role: 'collector',
          balanceCents: 0,
          kycStatus: 'unverified',
          createdAt: new Date().toISOString(),
        };
        store.users.push(user);
        return sanitizeUserForClient(user);
      });

      const token = signSessionToken({
        sub: result.id,
        email: result.email,
        role: 'collector',
      });
      res.status(201).json({ token, user: result });
    } catch (err) {
      if ((err as Error).message === 'ACCOUNT_EXISTS') {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      res.status(500).json({ error: 'Failed to create account.' });
    }
  });

  app.post('/api/auth/login', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }

    const user = await readStore((store) => store.users.find((u) => u.email === email));
    if (!user || !verifyPassword(password, user.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }

    const token = signSessionToken({ sub: user.id, email: user.email, role: user.role });
    res.json({ token, user: sanitizeUserForClient(user) });
  });

  app.post('/api/auth/demo-collector', async (_req, res) => {
    const user = await readStore((store) =>
      store.users.find((u) => u.id === 'usr_collector_demo')
    );
    if (!user) {
      res.status(404).json({ error: 'Demo collector account unavailable.' });
      return;
    }
    const token = signSessionToken({ sub: user.id, email: user.email, role: 'collector' });
    res.json({ token, user: sanitizeUserForClient(user) });
  });

  app.post('/api/auth/merchant-register', async (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const displayName = String(req.body?.displayName || '').trim() || email.split('@')[0];

    if (!email || !email.includes('@') || password.length < 6) {
      res.status(400).json({ error: 'Valid email and password (min 6 chars) are required.' });
      return;
    }

    try {
      const result = await mutateStore((store) => {
        if (store.users.some((u) => u.email === email)) {
          throw new Error('ACCOUNT_EXISTS');
        }
        const user: User = {
          id: `usr_m_${crypto.randomBytes(6).toString('hex')}`,
          email,
          displayName: displayName.slice(0, 60),
          passwordHash: hashPassword(password),
          role: 'merchant',
          balanceCents: 0,
          kycStatus: 'verified',
          createdAt: new Date().toISOString(),
        };
        store.users.push(user);
        return sanitizeUserForClient(user);
      });

      const token = signSessionToken({
        sub: result.id,
        email: result.email,
        role: 'merchant',
      });
      res.status(201).json({ token, user: result });
    } catch (err) {
      if ((err as Error).message === 'ACCOUNT_EXISTS') {
        res.status(409).json({ error: 'An account with this email already exists. Please sign in.' });
        return;
      }
      res.status(500).json({ error: 'Failed to create merchant account.' });
    }
  });

  app.post('/api/auth/demo-merchant', async (_req, res) => {
    const user = await readStore((store) =>
      store.users.find((u) => u.id === 'usr_merchant_demo')
    );
    if (!user) {
      res.status(404).json({ error: 'Demo merchant account unavailable.' });
      return;
    }
    const token = signSessionToken({ sub: user.id, email: user.email, role: 'merchant' });
    res.json({ token, user: sanitizeUserForClient(user) });
  });

  app.get('/api/auth/admin-status', async (_req, res) => {
    const hasEnvPasscode = Boolean(process.env.ADMIN_PASSCODE?.trim());
    const hasClaimedHash = await readStore((store) => Boolean(store.adminCredentialHash));
    res.json({
      configured: hasEnvPasscode || hasClaimedHash,
      envOverride: hasEnvPasscode,
    });
  });

  app.post('/api/auth/admin-claim', async (req, res) => {
    const password = String(req.body?.password || '');
    if (password.length < 8) {
      res.status(400).json({ error: 'Admin password must be at least 8 characters.' });
      return;
    }
    if (process.env.ADMIN_PASSCODE?.trim()) {
      res.status(403).json({
        error: 'Admin passcode is managed by server environment configuration.',
      });
      return;
    }

    try {
      await mutateStore((store) => {
        if (store.adminCredentialHash) {
          throw new Error('ALREADY_CLAIMED');
        }
        store.adminCredentialHash = hashPassword(password);
      });
      const token = signSessionToken({
        sub: 'admin_vault_operator',
        email: 'admin@grailrip.io',
        role: 'admin',
      });
      res.status(201).json({ token, role: 'admin' });
    } catch (err) {
      if ((err as Error).message === 'ALREADY_CLAIMED') {
        res.status(403).json({ error: 'Admin password has already been claimed.' });
        return;
      }
      res.status(500).json({ error: 'Failed to claim admin credentials.' });
    }
  });

  app.post('/api/auth/admin-login', async (req, res) => {
    const passcode = String(req.body?.password || '');
    if (!passcode) {
      res.status(400).json({ error: 'Admin passcode is required.' });
      return;
    }

    const envPasscode = process.env.ADMIN_PASSCODE?.trim();
    if (envPasscode) {
      if (!constantTimeStringEqual(passcode, envPasscode)) {
        res.status(401).json({ error: 'Invalid admin passcode.' });
        return;
      }
      const token = signSessionToken({
        sub: 'admin_vault_operator',
        email: 'admin@grailrip.io',
        role: 'admin',
      });
      res.json({ token, role: 'admin' });
      return;
    }

    const storedHash = await readStore((store) => store.adminCredentialHash);
    if (!storedHash) {
      res.status(409).json({
        error: 'Admin account not yet initialized. Complete first-run admin setup.',
        needsClaim: true,
      });
      return;
    }

    if (!verifyPassword(passcode, storedHash)) {
      res.status(401).json({ error: 'Invalid admin passcode.' });
      return;
    }

    const token = signSessionToken({
      sub: 'admin_vault_operator',
      email: 'admin@grailrip.io',
      role: 'admin',
    });
    res.json({ token, role: 'admin' });
  });

  // =========================================================================
  // Collector Profile, Balance, KYC & Pull History
  // =========================================================================
  app.get('/api/me', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (req.auth!.role === 'admin') {
      res.json({ role: 'admin', email: req.auth!.email });
      return;
    }

    const payload = await readStore((store) => {
      const user = store.users.find((u) => u.id === req.auth!.sub);
      if (!user) return null;
      const pulls = store.pulls
        .filter((p) => p.userId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const shipments = store.shipments
        .filter((s) => s.userId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const withdrawals = store.withdrawals
        .filter((w) => w.userId === user.id)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return {
        user: sanitizeUserForClient(user),
        pulls,
        shipments,
        withdrawals,
      };
    });

    if (!payload) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }
    res.json(payload);
  });

  app.post('/api/kyc/submit', requireAuth, async (req: AuthenticatedRequest, res) => {
    const documentType = String(req.body?.documentType || '').trim();
    const documentLast4 = String(req.body?.documentLast4 || '').replace(/\D/g, '').slice(-4);
    const address = req.body?.shippingAddress as ShippingAddress | undefined;

    if (
      !documentType ||
      documentLast4.length !== 4 ||
      !address?.fullName?.trim() ||
      !address?.line1?.trim() ||
      !address?.city?.trim() ||
      !address?.state?.trim() ||
      !address?.postalCode?.trim()
    ) {
      res.status(400).json({
        error: 'Document type, last 4 digits, and complete shipping address are required.',
      });
      return;
    }

    const updated = await mutateStore((store) => {
      const user = store.users.find((u) => u.id === req.auth!.sub);
      if (!user) throw new Error('NOT_FOUND');
      user.kycDocumentType = documentType.slice(0, 60);
      user.kycDocumentLast4 = documentLast4;
      user.kycStatus = 'pending';
      user.kycSubmittedAt = new Date().toISOString();
      user.shippingAddress = {
        fullName: address.fullName.trim().slice(0, 80),
        line1: address.line1.trim().slice(0, 120),
        line2: address.line2?.trim().slice(0, 120) || '',
        city: address.city.trim().slice(0, 60),
        state: address.state.trim().slice(0, 40),
        postalCode: address.postalCode.trim().slice(0, 20),
        country: (address.country || 'US').trim().slice(0, 2).toUpperCase(),
      };
      return sanitizeUserForClient(user);
    });

    res.json({ user: updated });
  });

  app.put('/api/me/address', requireAuth, async (req: AuthenticatedRequest, res) => {
    const address = req.body as ShippingAddress | undefined;
    if (
      !address?.fullName?.trim() ||
      !address?.line1?.trim() ||
      !address?.city?.trim() ||
      !address?.state?.trim() ||
      !address?.postalCode?.trim()
    ) {
      res.status(400).json({ error: 'Complete shipping address is required.' });
      return;
    }

    const updated = await mutateStore((store) => {
      const user = store.users.find((u) => u.id === req.auth!.sub);
      if (!user) throw new Error('NOT_FOUND');
      user.shippingAddress = {
        fullName: address.fullName.trim().slice(0, 80),
        line1: address.line1.trim().slice(0, 120),
        line2: address.line2?.trim().slice(0, 120) || '',
        city: address.city.trim().slice(0, 60),
        state: address.state.trim().slice(0, 40),
        postalCode: address.postalCode.trim().slice(0, 20),
        country: (address.country || 'US').trim().slice(0, 2).toUpperCase(),
      };
      return sanitizeUserForClient(user);
    });

    res.json({ user: updated });
  });

  // =========================================================================
  // TCGplayer Sets, Cards & Live Solvency-Adjusted Odds
  // =========================================================================
  app.get('/api/sets', async (_req, res) => {
    const sets = await listPokemonSets();
    res.json({ sets, games: TCG_GAMES, tcgplayerMode: getTcgplayerIntegrationMode() });
  });

  app.get('/api/sets/:groupId/cards', async (req, res) => {
    const groupId = Number(req.params.groupId);
    const storeSlug = req.query.storeSlug ? sanitizeSlug(String(req.query.storeSlug)) : '';
    if (!Number.isFinite(groupId)) {
      res.status(400).json({ error: 'Invalid set groupId' });
      return;
    }

    const { set, cards, source } = await getCardsForSet(groupId);
    const solvencySnapshot = await readStore((store) => {
      const targetStore =
        (storeSlug ? store.stores.find((s) => s.slug === storeSlug) : null) ||
        store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) ||
        store.stores[0];
      const storeId = targetStore?.id || FLAGSHIP_STORE_ID;
      const metrics = computeStoreSolvencyMetrics(store, storeId);
      const setSolvency = computeSetSolvencyMetrics(store, set.groupId, storeId);
      const odds = evaluateSetOddsAndSolvency(
        cards,
        setSolvency.effectiveMaxPayoutCents,
        metrics.targetMaxEvCents
      );
      return { metrics, setSolvency, odds };
    });

    res.json({
      set,
      source,
      cards,
      cardOdds: solvencySnapshot.odds.cardOdds,
      odds: solvencySnapshot.odds.tierOdds,
    });
  });

  // =========================================================================
  // Stripe Payments (Pack Rip Checkout & Wallet Deposits)
  // =========================================================================
  app.post('/api/stripe/checkout', requireAuth, async (req: AuthenticatedRequest, res) => {
    const purpose = req.body?.purpose === 'single_rip' ? 'single_rip' : 'deposit';
    const rawAmount = Number(req.body?.amountCents || 0);
    const groupId = req.body?.groupId ? Number(req.body.groupId) : undefined;
    const storeSlug = req.body?.storeSlug ? sanitizeSlug(String(req.body.storeSlug)) : '';

    const lookup = await readStore((store) => {
      const user = store.users.find((u) => u.id === req.auth!.sub);
      const targetStore =
        (storeSlug ? store.stores.find((s) => s.slug === storeSlug) : null) ||
        store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) ||
        store.stores[0];
      return { user, targetStore };
    });

    if (!lookup.user) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    // Server-enforced pricing: single_rip ALWAYS reads the storefront's DB packPriceCents
    const packPriceCents = lookup.targetStore?.packPriceCents || PACK_PRICE_CENTS;
    const amountCents = purpose === 'single_rip' ? packPriceCents : Math.round(rawAmount);
    if (purpose === 'deposit' && (amountCents < 500 || amountCents > 100000)) {
      res.status(400).json({ error: 'Deposit must be between $5.00 and $1,000.00.' });
      return;
    }

    const originUrl =
      process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

    const session = await createStripeCheckout({
      userId: lookup.user.id,
      userEmail: lookup.user.email,
      amountCents,
      purpose,
      groupId,
      originUrl,
    });

    res.json({
      ...session,
      amountCents,
      purpose,
    });
  });

  app.post('/api/stripe/confirm-deposit', requireAuth, async (req: AuthenticatedRequest, res) => {
    const sessionId = String(req.body?.sessionId || '');
    const requestedAmountCents = Math.round(Number(req.body?.amountCents || 0));

    if (!sessionId) {
      res.status(400).json({ error: 'Missing Stripe sessionId.' });
      return;
    }

    const verified = await verifyStripePaymentSession(sessionId, req.auth!.sub);
    if (!verified.paid || verified.purpose !== 'deposit') {
      res.status(402).json({ error: 'Stripe payment has not been completed.' });
      return;
    }

    const creditCents = verified.amountCents ?? 0;
    if (!Number.isFinite(creditCents) || creditCents < 500 || creditCents > 100000) {
      res.status(400).json({ error: 'Invalid verified deposit amount.' });
      return;
    }

    const result = await mutateStore((store) => {
      // Idempotency guard against replay of the same Stripe session
      if (store.ledger.some((l) => l.referenceId === verified.paymentIntentId)) {
        const existingUser = store.users.find((u) => u.id === req.auth!.sub)!;
        return { user: sanitizeUserForClient(existingUser), duplicate: true };
      }

      const user = store.users.find((u) => u.id === req.auth!.sub);
      if (!user) throw new Error('NOT_FOUND');

      user.balanceCents += creditCents;
      store.liquidity.treasuryReserveCents += creditCents;
      const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
      if (flagship) {
        flagship.liquidity.treasuryReserveCents += creditCents;
        flagship.liquidity.lastUpdatedAt = new Date().toISOString();
      }
      store.liquidity.lastUpdatedAt = new Date().toISOString();

      store.ledger.unshift({
        id: `led_${crypto.randomBytes(6).toString('hex')}`,
        type: 'stripe_deposit',
        amountCents: creditCents,
        userId: user.id,
        referenceId: verified.paymentIntentId,
        description: `Stripe deposit ($${(creditCents / 100).toFixed(2)})`,
        createdAt: new Date().toISOString(),
      });

      return { user: sanitizeUserForClient(user), duplicate: false };
    });

    res.json(result);
  });

  // =========================================================================
  // Core Pack Rip Engine (Tenant-Isolated Reserve + Server RNG)
  // =========================================================================
  app.post('/api/rip', requireAuth, async (req: AuthenticatedRequest, res) => {
    const groupId = Number(req.body?.groupId);
    const storeSlug = req.body?.storeSlug ? sanitizeSlug(String(req.body.storeSlug)) : '';
    const paymentSource = req.body?.paymentSource === 'stripe' ? 'stripe' : 'wallet';
    const stripeSessionId = String(req.body?.stripeSessionId || '');

    if (!Number.isFinite(groupId)) {
      res.status(400).json({ error: 'Please select a valid trading card set.' });
      return;
    }

    let stripePaymentIntentId: string | undefined;
    if (paymentSource === 'stripe') {
      if (!stripeSessionId) {
        res.status(400).json({ error: 'Missing Stripe payment verification.' });
        return;
      }
      const verified = await verifyStripePaymentSession(stripeSessionId, req.auth!.sub);
      if (!verified.paid || verified.purpose !== 'single_rip') {
        res.status(402).json({ error: 'Stripe payment was not completed.' });
        return;
      }
      stripePaymentIntentId = verified.paymentIntentId;
    }

    const { set, cards } = await getCardsForSet(groupId);

    try {
      const result = await mutateStore((store) => {
        const user = store.users.find((u) => u.id === req.auth!.sub);
        if (!user) throw new Error('USER_NOT_FOUND');

        const ripStore =
          (storeSlug ? store.stores.find((s) => s.slug === storeSlug) : null) ||
          store.stores.find((s) => s.id === FLAGSHIP_STORE_ID) ||
          store.stores[0];

        if (!ripStore || ripStore.status !== 'live') {
          throw new Error('STORE_UNAVAILABLE');
        }

        const packCostCents = ripStore.packPriceCents || PACK_PRICE_CENTS;

        if (paymentSource === 'wallet') {
          if (user.balanceCents < packCostCents) {
            throw new Error('INSUFFICIENT_BALANCE');
          }
          user.balanceCents -= packCostCents;
        } else if (stripePaymentIntentId) {
          if (store.pulls.some((p) => p.stripePaymentId === stripePaymentIntentId)) {
            throw new Error('DUPLICATE_STRIPE_RIP');
          }
          ripStore.liquidity.treasuryReserveCents += packCostCents;
          if (ripStore.id === FLAGSHIP_STORE_ID) {
            store.liquidity.treasuryReserveCents += packCostCents;
          }
        }

        const metrics = computeStoreSolvencyMetrics(store, ripStore.id);
        const setMetrics = computeSetSolvencyMetrics(store, set.groupId, ripStore.id);
        const { card, evaluation, cardProbability } = drawFairSolvencyCard(
          cards,
          setMetrics.effectiveMaxPayoutCents,
          metrics.targetMaxEvCents
        );

        const nowIso = new Date().toISOString();
        const pull: PullRecord = {
          id: `pull_${crypto.randomBytes(6).toString('hex')}`,
          storeId: ripStore.id,
          userId: user.id,
          userEmail: user.email,
          groupId: set.groupId,
          setName: set.name,
          card,
          packCostCents,
          paymentSource,
          stripePaymentId: stripePaymentIntentId,
          status: 'pulled',
          maxAffordableAtPullCents: setMetrics.effectiveMaxPayoutCents,
          expectedValueAtPullCents: evaluation.expectedValueCents,
          fairOddsProbability: cardProbability,
          createdAt: nowIso,
        };

        const ripPlan = SAAS_PLANS[ripStore.planTier] || SAAS_PLANS.starter;
        const platformFeeCents = Math.round(packCostCents * (ripPlan.platformFeePct / 100));
        const merchantNetCents = Math.max(0, packCostCents - platformFeeCents);

        store.pulls.unshift(pull);
        ripStore.liquidity.totalRevenueCents += merchantNetCents;
        ripStore.liquidity.lastUpdatedAt = nowIso;
        ripStore.updatedAt = nowIso;

        const storeMonth = ripStore.monthlyHistory[ripStore.monthlyHistory.length - 1];
        if (storeMonth) {
          storeMonth.grossSalesCents += packCostCents;
          storeMonth.buybackAndFulfillmentCents += platformFeeCents;
          storeMonth.ripsCount += 1;
          storeMonth.netProfitCents =
            storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
        }

        if (ripStore.id === FLAGSHIP_STORE_ID) {
          store.liquidity.totalRevenueCents += merchantNetCents;
          store.liquidity.lastUpdatedAt = nowIso;
          const currentMonth = store.monthlyHistory[store.monthlyHistory.length - 1];
          if (currentMonth) {
            currentMonth.grossSalesCents += packCostCents;
            currentMonth.buybackAndFulfillmentCents += platformFeeCents;
            currentMonth.ripsCount += 1;
            currentMonth.netProfitCents =
              currentMonth.grossSalesCents - currentMonth.buybackAndFulfillmentCents;
          }
        }

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          storeId: ripStore.id,
          type: 'pack_rip_revenue',
          amountCents: merchantNetCents,
          userId: user.id,
          referenceId: pull.id,
          description: `${ripStore.name} $${(packCostCents / 100).toFixed(2)} rip in ${set.name} (${card.name}) · ${ripPlan.platformFeePct}% commission = $${(platformFeeCents / 100).toFixed(2)}`,
          createdAt: nowIso,
        });

        return {
          pull,
          user: sanitizeUserForClient(user),
        };
      });

      res.status(201).json(result);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'INSUFFICIENT_BALANCE') {
        res.status(402).json({ error: 'Insufficient wallet balance. Deposit or pay via Stripe.' });
        return;
      }
      if (msg === 'DUPLICATE_STRIPE_RIP') {
        res.status(409).json({ error: 'This Stripe payment has already been redeemed.' });
        return;
      }
      if (msg === 'STORE_UNAVAILABLE') {
        res.status(404).json({ error: 'This storefront is currently paused.' });
        return;
      }
      res.status(400).json({ error: msg || 'Unable to process pack rip.' });
    }
  });

  // =========================================================================
  // Post-Pull Decisions: Sell Back to Balance OR Keep in Vault OR Ship
  // =========================================================================
  app.post('/api/pulls/:id/sell', requireAuth, async (req: AuthenticatedRequest, res) => {
    const pullId = req.params.id;
    try {
      const result = await mutateStore((store) => {
        const pull = store.pulls.find((p) => p.id === pullId);
        if (!pull) throw new Error('PULL_NOT_FOUND');
        if (pull.userId !== req.auth!.sub) throw new Error('FORBIDDEN');
        if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
          throw new Error('INVALID_STATUS');
        }

        const user = store.users.find((u) => u.id === pull.userId);
        if (!user) throw new Error('USER_NOT_FOUND');

        const creditCents = pull.card.marketPriceCents;
        user.balanceCents += creditCents;
        pull.status = 'sold_back';
        pull.resolvedAt = new Date().toISOString();

        const ripStore = store.stores.find((s) => s.id === pull.storeId);
        if (ripStore) {
          ripStore.liquidity.totalPayoutsCents += creditCents;
          ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
          const storeMonth = ripStore.monthlyHistory[ripStore.monthlyHistory.length - 1];
          if (storeMonth) {
            storeMonth.buybackAndFulfillmentCents += creditCents;
            storeMonth.netProfitCents =
              storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
          }
        }

        store.liquidity.totalPayoutsCents += creditCents;
        store.liquidity.lastUpdatedAt = pull.resolvedAt;

        const currentMonth = store.monthlyHistory[store.monthlyHistory.length - 1];
        if (currentMonth) {
          currentMonth.buybackAndFulfillmentCents += creditCents;
          currentMonth.netProfitCents =
            currentMonth.grossSalesCents - currentMonth.buybackAndFulfillmentCents;
        }

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          storeId: pull.storeId,
          type: 'buyback_credit',
          amountCents: creditCents,
          userId: user.id,
          referenceId: pull.id,
          description: `Instant buyback: ${pull.card.name} ($${(creditCents / 100).toFixed(2)})`,
          createdAt: pull.resolvedAt,
        });

        return {
          pull,
          user: sanitizeUserForClient(user),
        };
      });
      res.json(result);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'FORBIDDEN') res.status(403).json({ error: 'Not authorized for this pull.' });
      else if (msg === 'PULL_NOT_FOUND') res.status(404).json({ error: 'Pull not found.' });
      else if (msg === 'INVALID_STATUS')
        res.status(409).json({ error: 'This card has already been sold or shipped.' });
      else res.status(400).json({ error: msg });
    }
  });

  app.post('/api/pulls/:id/vault', requireAuth, async (req: AuthenticatedRequest, res) => {
    const pullId = req.params.id;
    try {
      const pull = await mutateStore((store) => {
        const p = store.pulls.find((item) => item.id === pullId);
        if (!p) throw new Error('PULL_NOT_FOUND');
        if (p.userId !== req.auth!.sub) throw new Error('FORBIDDEN');
        if (p.status === 'pulled') {
          p.status = 'vaulted';
        }
        return p;
      });
      res.json({ pull });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/pulls/:id/ship', requireAuth, async (req: AuthenticatedRequest, res) => {
    const pullId = req.params.id;
    const overrideAddress = req.body?.shippingAddress as ShippingAddress | undefined;

    try {
      // Pre-check ownership, status & KYC
      const precheck = await readStore((store) => {
        const pull = store.pulls.find((p) => p.id === pullId);
        if (!pull) throw new Error('PULL_NOT_FOUND');
        if (pull.userId !== req.auth!.sub) throw new Error('FORBIDDEN');
        if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
          throw new Error('INVALID_STATUS');
        }
        const user = store.users.find((u) => u.id === pull.userId);
        if (!user) throw new Error('USER_NOT_FOUND');
        if (user.kycStatus !== 'verified') {
          throw new Error('KYC_REQUIRED');
        }
        const address = overrideAddress?.line1?.trim()
          ? overrideAddress
          : user.shippingAddress;
        if (!address || !address.line1 || !address.city || !address.postalCode) {
          throw new Error('ADDRESS_REQUIRED');
        }
        return { pull, user, address };
      });

      // Verify real-time stock and place procurement order on TCGplayer
      const tcgpOrder = await verifyStockAndPlaceTcgpOrder(precheck.pull.card);
      if (!tcgpOrder.verified) {
        res.status(409).json({
          error: 'Real-time TCGplayer stock check failed. You may sell for market value instead.',
        });
        return;
      }

      // Generate partner logistics shipping label automatically
      const shipment = await createPartnerShippingLabel({
        storeId: precheck.pull.storeId,
        pullId: precheck.pull.id,
        userId: precheck.user.id,
        userEmail: precheck.user.email,
        card: precheck.pull.card,
        shippingAddress: precheck.address,
        tcgpOrderId: tcgpOrder.tcgpOrderId,
        tcgpStockVerified: tcgpOrder.verified,
        tcgpWholesaleCostCents: tcgpOrder.wholesaleCostCents,
      });

      const result = await mutateStore((store) => {
        const pull = store.pulls.find((p) => p.id === pullId);
        const user = store.users.find((u) => u.id === req.auth!.sub);
        if (!pull || !user) throw new Error('NOT_FOUND');
        if (pull.status !== 'pulled' && pull.status !== 'vaulted') {
          throw new Error('INVALID_STATUS');
        }

        if (overrideAddress?.line1?.trim()) {
          user.shippingAddress = {
            fullName: overrideAddress.fullName.trim(),
            line1: overrideAddress.line1.trim(),
            line2: overrideAddress.line2?.trim() || '',
            city: overrideAddress.city.trim(),
            state: overrideAddress.state.trim(),
            postalCode: overrideAddress.postalCode.trim(),
            country: (overrideAddress.country || 'US').trim().toUpperCase(),
          };
        }

        pull.status = 'shipping_requested';
        pull.shipmentId = shipment.id;
        pull.resolvedAt = new Date().toISOString();

        const taggedShipment = { ...shipment, storeId: pull.storeId };
        store.shipments.unshift(taggedShipment);
        const totalCostCents = taggedShipment.tcgpWholesaleCostCents + taggedShipment.postageCostCents;

        const ripStore = store.stores.find((s) => s.id === pull.storeId);
        if (ripStore) {
          ripStore.liquidity.totalFulfillmentSpendCents += totalCostCents;
          ripStore.liquidity.treasuryReserveCents = Math.max(
            0,
            ripStore.liquidity.treasuryReserveCents - totalCostCents
          );
          ripStore.liquidity.lastUpdatedAt = pull.resolvedAt;
          const storeMonth = ripStore.monthlyHistory[ripStore.monthlyHistory.length - 1];
          if (storeMonth) {
            storeMonth.buybackAndFulfillmentCents += totalCostCents;
            storeMonth.shipmentsCount += 1;
            storeMonth.netProfitCents =
              storeMonth.grossSalesCents - storeMonth.buybackAndFulfillmentCents;
          }
        }

        store.liquidity.totalFulfillmentSpendCents += totalCostCents;
        store.liquidity.treasuryReserveCents = Math.max(
          0,
          store.liquidity.treasuryReserveCents - totalCostCents
        );
        store.liquidity.lastUpdatedAt = pull.resolvedAt;

        const currentMonth = store.monthlyHistory[store.monthlyHistory.length - 1];
        if (currentMonth) {
          currentMonth.buybackAndFulfillmentCents += totalCostCents;
          currentMonth.shipmentsCount += 1;
          currentMonth.netProfitCents =
            currentMonth.grossSalesCents - currentMonth.buybackAndFulfillmentCents;
        }

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          storeId: pull.storeId,
          type: 'fulfillment_cost',
          amountCents: -totalCostCents,
          userId: user.id,
          referenceId: taggedShipment.id,
          description: `TCGplayer order ${taggedShipment.tcgpOrderId} + ${taggedShipment.carrier} label ${taggedShipment.labelId}`,
          createdAt: pull.resolvedAt,
        });

        return {
          pull,
          shipment,
          user: sanitizeUserForClient(user),
        };
      });

      res.status(201).json(result);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'KYC_REQUIRED') {
        res.status(403).json({
          error: 'Identity verification (KYC) must be approved before physical shipping.',
        });
        return;
      }
      if (msg === 'ADDRESS_REQUIRED') {
        res.status(400).json({ error: 'Complete shipping address is required.' });
        return;
      }
      if (msg === 'FORBIDDEN') {
        res.status(403).json({ error: 'Not authorized for this pull.' });
        return;
      }
      res.status(400).json({ error: msg || 'Failed to initiate physical shipment.' });
    }
  });

  // =========================================================================
  // Withdrawals ($5.00 Minimum Strictly Enforced)
  // =========================================================================
  app.post('/api/withdrawals', requireAuth, async (req: AuthenticatedRequest, res) => {
    const amountCents = Math.round(Number(req.body?.amountCents || 0));
    const destinationLabel =
      String(req.body?.destinationLabel || 'Connected Bank / Debit via Stripe').trim().slice(0, 80);

    if (!Number.isFinite(amountCents) || amountCents < MIN_WITHDRAWAL_CENTS) {
      res.status(400).json({
        error: 'Minimum withdrawal limit is $5.00.',
      });
      return;
    }

    try {
      const userCheck = await readStore((store) => {
        const u = store.users.find((item) => item.id === req.auth!.sub);
        if (!u) throw new Error('USER_NOT_FOUND');
        if (u.kycStatus !== 'verified') throw new Error('KYC_REQUIRED');
        if (u.balanceCents < amountCents) throw new Error('INSUFFICIENT_BALANCE');
        return u;
      });

      const stripeTransfer = await createStripeWithdrawalTransfer({
        userId: userCheck.id,
        userEmail: userCheck.email,
        amountCents,
      });

      const result = await mutateStore((store) => {
        const user = store.users.find((u) => u.id === req.auth!.sub);
        if (!user) throw new Error('USER_NOT_FOUND');
        if (user.balanceCents < amountCents) throw new Error('INSUFFICIENT_BALANCE');

        user.balanceCents -= amountCents;
        store.liquidity.treasuryReserveCents = Math.max(
          0,
          store.liquidity.treasuryReserveCents - amountCents
        );

        const nowIso = new Date().toISOString();
        const withdrawal = {
          id: `wd_${crypto.randomBytes(6).toString('hex')}`,
          userId: user.id,
          userEmail: user.email,
          amountCents,
          destinationLabel,
          stripeTransferId: stripeTransfer.transferId,
          status: stripeTransfer.status,
          createdAt: nowIso,
        };

        store.withdrawals.unshift(withdrawal);
        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          type: 'withdrawal_payout',
          amountCents: -amountCents,
          userId: user.id,
          referenceId: withdrawal.id,
          description: `Stripe payout ($${(amountCents / 100).toFixed(2)}) to ${destinationLabel}`,
          createdAt: nowIso,
        });

        return {
          withdrawal,
          user: sanitizeUserForClient(user),
        };
      });

      res.status(201).json(result);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'KYC_REQUIRED') {
        res.status(403).json({
          error: 'Account verification (KYC) is required before withdrawing funds.',
        });
        return;
      }
      if (msg === 'INSUFFICIENT_BALANCE') {
        res.status(400).json({ error: 'Requested withdrawal exceeds available wallet balance.' });
        return;
      }
      res.status(400).json({ error: msg || 'Failed to process withdrawal.' });
    }
  });

  // =========================================================================
  // Admin Dashboard APIs (Analytics, Liquidity, Logistics, KYC Verifications)
  // =========================================================================
  app.get('/api/admin/overview', requireAdmin, async (_req, res) => {
    const sets = await listPokemonSets();
    const overview = await readStore((store) => {
      const solvency = computeSolvencyMetrics(store);
      const setFinancials = sets.map((s) => ({
        name: s.name,
        abbreviation: s.abbreviation,
        ...computeSetSolvencyMetrics(store, s.groupId),
      }));
      const totalRips = store.monthlyHistory.reduce((s, m) => s + m.ripsCount, 0);
      const totalGrossSalesCents = store.monthlyHistory.reduce((s, m) => s + m.grossSalesCents, 0);
      const totalNetProfitCents = store.monthlyHistory.reduce((s, m) => s + m.netProfitCents, 0);

      // Breakdown of pulls by rarity tier
      const rarityCounts = store.pulls.reduce<Record<string, number>>((acc, p) => {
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
        shipments: store.shipments,
        users: store.users.map(sanitizeUserForClient),
        withdrawals: store.withdrawals,
        recentPulls: store.pulls.slice(0, 30),
        recentLedger: store.ledger.slice(0, 40),
      };
    });

    res.json(overview);
  });

  app.post('/api/admin/liquidity', requireAdmin, async (req, res) => {
    const action = req.body?.action === 'withdraw' ? 'withdraw' : 'deposit';
    const amountCents = Math.round(Number(req.body?.amountCents || 0));
    const safetyBufferCents =
      req.body?.safetyBufferCents !== undefined
        ? Math.round(Number(req.body.safetyBufferCents))
        : undefined;

    if (amountCents < 0 || amountCents > 100_000_000) {
      res.status(400).json({ error: 'Invalid liquidity amount.' });
      return;
    }

    try {
      const updated = await mutateStore((store) => {
        if (amountCents > 0) {
          if (action === 'deposit') {
            store.liquidity.treasuryReserveCents += amountCents;
          } else {
            const metrics = computeSolvencyMetrics(store);
            if (amountCents > metrics.maxAffordableCardCents) {
              throw new Error('CANNOT_BREACH_LIABILITIES');
            }
            store.liquidity.treasuryReserveCents -= amountCents;
          }

          store.ledger.unshift({
            id: `led_${crypto.randomBytes(6).toString('hex')}`,
            type: action === 'deposit' ? 'treasury_injection' : 'treasury_withdrawal',
            amountCents: action === 'deposit' ? amountCents : -amountCents,
            referenceId: `ADMIN-TREASURY-${Date.now()}`,
            description: `Admin treasury ${action}: $${(amountCents / 100).toLocaleString()}`,
            createdAt: new Date().toISOString(),
          });
        }

        if (safetyBufferCents !== undefined && safetyBufferCents >= 0) {
          store.liquidity.safetyBufferCents = safetyBufferCents;
        }
        store.liquidity.lastUpdatedAt = new Date().toISOString();
        return computeSolvencyMetrics(store);
      });

      res.json({ solvency: updated });
    } catch (err) {
      if ((err as Error).message === 'CANNOT_BREACH_LIABILITIES') {
        res.status(400).json({
          error:
            'Withdrawal denied: cannot reduce treasury reserve below active user liabilities + safety buffer.',
        });
        return;
      }
      res.status(400).json({ error: 'Failed to update treasury liquidity.' });
    }
  });

  app.post('/api/admin/kyc/:userId', requireAdmin, async (req, res) => {
    const userId = req.params.userId;
    const decision = req.body?.decision === 'verified' ? 'verified' : 'rejected';
    const notes = String(req.body?.notes || '').trim().slice(0, 140);

    const updatedUser = await mutateStore((store) => {
      const user = store.users.find((u) => u.id === userId);
      if (!user) throw new Error('USER_NOT_FOUND');
      user.kycStatus = decision;
      user.kycNotes = notes || (decision === 'verified' ? 'Verified by compliance admin' : 'Verification rejected');
      return sanitizeUserForClient(user);
    });

    res.json({ user: updatedUser });
  });

  app.patch('/api/admin/shipments/:shipmentId', requireAdmin, async (req, res) => {
    const shipmentId = req.params.shipmentId;
    const nextStatus = req.body?.status;
    const valid = ['label_generated', 'tcgp_ordered', 'in_transit', 'delivered'];
    if (!valid.includes(nextStatus)) {
      res.status(400).json({ error: 'Invalid shipment status.' });
      return;
    }

    const updated = await mutateStore((store) => {
      const shipment = store.shipments.find((s) => s.id === shipmentId);
      if (!shipment) throw new Error('SHIPMENT_NOT_FOUND');
      shipment.status = nextStatus;
      shipment.updatedAt = new Date().toISOString();

      const pull = store.pulls.find((p) => p.id === shipment.pullId);
      if (pull) {
        if (nextStatus === 'in_transit') pull.status = 'shipped';
        if (nextStatus === 'delivered') pull.status = 'delivered';
      }
      return shipment;
    });

    res.json({ shipment: updated });
  });

  // =========================================================================
  // Multi-Tenant Merchant Studio APIs (Owner-Isolated SaaS Control Plane)
  // =========================================================================
  app.get('/api/merchant/stores', requireMerchant, async (req: AuthenticatedRequest, res) => {
    const isAdmin = req.auth!.role === 'admin';
    const payload = await readStore((store) => {
      const owned = store.stores.filter((s) => isAdmin || s.ownerId === req.auth!.sub);
      const summaries = owned.map((s) => {
        const solvency = computeStoreSolvencyMetrics(store, s.id);
        const totalRips = s.monthlyHistory.reduce((acc, m) => acc + m.ripsCount, 0);
        const monthlyRevenueCents =
          s.monthlyHistory[s.monthlyHistory.length - 1]?.grossSalesCents || 0;
        const activeShipments = store.shipments.filter(
          (sh) => sh.storeId === s.id && sh.status !== 'delivered'
        ).length;
        return {
          ...s,
          solvency,
          stats: {
            totalRips,
            monthlyRevenueCents,
            activeShipments,
          },
        };
      });

      const invoices = store.invoices
        .filter((inv) => isAdmin || inv.ownerId === req.auth!.sub)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      return {
        stores: summaries,
        invoices,
        plans: getPublicPlansList(),
      };
    });

    res.json(payload);
  });

  app.post(
    '/api/merchant/subscription-checkout',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const planTierRaw = String(req.body?.planTier || 'starter') as PlanTier;
      const plan = SAAS_PLANS[planTierRaw];
      if (!plan) {
        res.status(400).json({ error: 'Please select a valid monthly plan.' });
        return;
      }
      const storeName = String(req.body?.storeName || 'New Rip Store').trim().slice(0, 60);
      const user = await readStore((store) => store.users.find((u) => u.id === req.auth!.sub));
      if (!user) {
        res.status(404).json({ error: 'Merchant account not found.' });
        return;
      }

      if (plan.monthlyPriceCents === 0) {
        res.json({
          mode: 'free_plan',
          sessionId: 'free_instant',
          plan,
        });
        return;
      }

      const originUrl =
        process.env.APP_URL?.trim() || `${req.protocol}://${req.get('host') || 'localhost:3000'}`;

      const checkout = await createStripeSubscriptionCheckout({
        userId: user.id,
        userEmail: user.email,
        planTier: plan.id,
        planName: plan.name,
        monthlyPriceCents: plan.monthlyPriceCents,
        storeName,
        originUrl,
      });

      res.json({
        ...checkout,
        plan,
      });
    }
  );

  app.post('/api/merchant/stores', requireMerchant, async (req: AuthenticatedRequest, res) => {
    const rawName = String(req.body?.name || '').trim().slice(0, 48);
    const rawSlug = sanitizeSlug(String(req.body?.slug || rawName));
    const rawTagline = String(req.body?.tagline || '').trim().slice(0, 120);
    const planTierRaw = String(req.body?.planTier || 'starter') as PlanTier;
    const plan = SAAS_PLANS[planTierRaw];
    const subscriptionSessionId = String(req.body?.subscriptionSessionId || '');
    const accentColor = sanitizeHexColor(req.body?.accentColor, '#e11d48');
    const packArtworkUrl = sanitizeArtworkUrl(String(req.body?.packArtworkUrl || ''));
    const packPriceCents = Math.max(
      100,
      Math.min(5000, Math.round(Number(req.body?.packPriceCents || 100)))
    );
    const initialReserveCents = Math.max(
      25000,
      Math.min(10_000_000, Math.round(Number(req.body?.initialReserveCents || 100000)))
    );
    const customDomain = plan?.customDomainEnabled
      ? sanitizeCustomDomain(req.body?.customDomain)
      : '';
    const requestedSets: number[] = Array.isArray(req.body?.enabledSetIds)
      ? req.body.enabledSetIds.map(Number).filter((n: number) => Number.isFinite(n))
      : [23237, 23286, 23381];

    if (!rawName || !plan) {
      res.status(400).json({ error: 'Store name and valid monthly plan are required.' });
      return;
    }
    if (!isValidStoreSlug(rawSlug)) {
      res.status(400).json({
        error: 'Store URL slug must be 3-32 lowercase letters, numbers, or hyphens.',
      });
      return;
    }
    let verifiedSub: { paid: boolean; subscriptionId: string };
    if (plan.monthlyPriceCents === 0) {
      verifiedSub = {
        paid: true,
        subscriptionId: `sub_free_${crypto.randomBytes(6).toString('hex')}`,
      };
    } else {
      if (!subscriptionSessionId) {
        res.status(400).json({ error: 'Subscription checkout confirmation is required.' });
        return;
      }

      verifiedSub = await verifyStripeSubscriptionSession(subscriptionSessionId, req.auth!.sub);
      if (!verifiedSub.paid) {
        res.status(402).json({ error: 'Monthly plan subscription payment has not been completed.' });
        return;
      }
    }

    const enabledSetIds = requestedSets.slice(0, plan.maxSetsPerStore);

    try {
      const created = await mutateStore((store) => {
        if (store.stores.some((s) => s.slug === rawSlug)) {
          throw new Error('SLUG_TAKEN');
        }
        const ownedCount = store.stores.filter((s) => s.ownerId === req.auth!.sub).length;
        // Scale tier owners can run up to 5 stores; others 1 unless they already hold scale
        const hasScalePlan = store.stores.some(
          (s) => s.ownerId === req.auth!.sub && s.planTier === 'scale'
        );
        const maxAllowed = plan.id === 'scale' || hasScalePlan ? SAAS_PLANS.scale.maxStores : 1;
        if (ownedCount >= maxAllowed && req.auth!.role !== 'admin') {
          throw new Error('PLAN_STORE_LIMIT');
        }

        const now = new Date();
        const nowIso = now.toISOString();
        const periodEnd = new Date(now.getTime() + 86400000 * 30).toISOString();
        const monthKey = nowIso.slice(0, 7);
        const monthLabel = now.toLocaleString('en-US', { month: 'short' });

        const newStore: RipStore = {
          id: `store_${crypto.randomBytes(6).toString('hex')}`,
          slug: rawSlug,
          ownerId: req.auth!.sub,
          name: rawName,
          tagline: rawTagline || `Verified digital packs by ${rawName}.`,
          accentColor,
          packArtworkUrl,
          packPriceCents,
          enabledSetIds: enabledSetIds.length > 0 ? enabledSetIds : [23237],
          customDomain,
          status: 'live',
          planTier: plan.id,
          subscriptionStatus: 'active',
          stripeSubscriptionId: verifiedSub.subscriptionId,
          currentPeriodEnd: periodEnd,
          liquidity: {
            treasuryReserveCents: initialReserveCents,
            safetyBufferCents: Math.round(initialReserveCents * 0.2),
            targetMaxEvCents: Math.round(packPriceCents * 0.78),
            totalRevenueCents: Math.round(initialReserveCents * 0.5),
            totalPayoutsCents: 0,
            totalFulfillmentSpendCents: 0,
            lastUpdatedAt: nowIso,
          },
          monthlyHistory: [
            {
              month: monthKey,
              label: monthLabel,
              grossSalesCents: 0,
              buybackAndFulfillmentCents: 0,
              netProfitCents: 0,
              ripsCount: 0,
              shipmentsCount: 0,
            },
          ],
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        store.stores.push(newStore);

        store.invoices.unshift({
          id: `inv_${crypto.randomBytes(5).toString('hex')}`,
          storeId: newStore.id,
          ownerId: req.auth!.sub,
          planTier: plan.id,
          amountCents: plan.monthlyPriceCents,
          status: 'paid',
          stripeInvoiceId: `in_${crypto.randomBytes(6).toString('hex')}`,
          periodStart: nowIso,
          periodEnd,
          createdAt: nowIso,
        });

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          storeId: newStore.id,
          type: 'subscription_charge',
          amountCents: plan.monthlyPriceCents,
          userId: req.auth!.sub,
          referenceId: verifiedSub.subscriptionId,
          description: `${plan.name} monthly SaaS subscription for ${newStore.name}`,
          createdAt: nowIso,
        });

        return {
          store: newStore,
          solvency: computeStoreSolvencyMetrics(store, newStore.id),
        };
      });

      res.status(201).json(created);
    } catch (err) {
      const msg = (err as Error).message;
      if (msg === 'SLUG_TAKEN') {
        res.status(409).json({ error: 'That storefront URL slug is already in use.' });
        return;
      }
      if (msg === 'PLAN_STORE_LIMIT') {
        res.status(403).json({
          error: 'Upgrade to Scale ($399/mo) to launch up to 5 storefronts.',
        });
        return;
      }
      res.status(400).json({ error: 'Unable to create storefront.' });
    }
  });

  app.get(
    '/api/merchant/stores/:storeId/overview',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      const sets = await listPokemonSets();

      const result = await readStore((store) => {
        const ripStore = store.stores.find((s) => s.id === storeId);
        if (!ripStore) return { error: 'NOT_FOUND' as const };
        if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
          return { error: 'FORBIDDEN' as const };
        }

        const solvency = computeStoreSolvencyMetrics(store, ripStore.id);
        const setFinancials = sets
          .filter(
            (s) =>
              ripStore.enabledSetIds.length === 0 || ripStore.enabledSetIds.includes(s.groupId)
          )
          .map((s) => ({
            name: s.name,
            abbreviation: s.abbreviation,
            ...computeSetSolvencyMetrics(store, s.groupId, ripStore.id),
          }));

        const storePulls = store.pulls.filter((p) => p.storeId === ripStore.id);
        const storeShipments = store.shipments.filter((sh) => sh.storeId === ripStore.id);
        const storeInvoices = store.invoices
          .filter((inv) => inv.storeId === ripStore.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

        const customerIds = new Set(storePulls.map((p) => p.userId));
        const customers = store.users
          .filter((u) => customerIds.has(u.id) || u.kycStatus === 'pending')
          .map(sanitizeUserForClient);

        const totalRips = ripStore.monthlyHistory.reduce((acc, m) => acc + m.ripsCount, 0);
        const totalGrossSalesCents = ripStore.monthlyHistory.reduce(
          (acc, m) => acc + m.grossSalesCents,
          0
        );
        const totalNetProfitCents = ripStore.monthlyHistory.reduce(
          (acc, m) => acc + m.netProfitCents,
          0
        );

        return {
          store: ripStore,
          plan: SAAS_PLANS[ripStore.planTier],
          solvency,
          setFinancials,
          kpis: {
            totalRips,
            totalGrossSalesCents,
            totalNetProfitCents,
            activeShipments: storeShipments.filter((sh) => sh.status !== 'delivered').length,
            pendingKycCount: customers.filter((u) => u.kycStatus === 'pending').length,
          },
          monthlyHistory: ripStore.monthlyHistory,
          recentPulls: storePulls.slice(0, 25),
          shipments: storeShipments,
          customers,
          invoices: storeInvoices,
          allSets: sets,
        };
      });

      if ('error' in result) {
        res
          .status(result.error === 'NOT_FOUND' ? 404 : 403)
          .json({ error: result.error === 'NOT_FOUND' ? 'Storefront not found.' : 'Access denied.' });
        return;
      }

      res.json(result);
    }
  );

  app.patch(
    '/api/merchant/stores/:storeId',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      try {
        const updated = await mutateStore((store) => {
          const ripStore = store.stores.find((s) => s.id === storeId);
          if (!ripStore) throw new Error('NOT_FOUND');
          if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
            throw new Error('FORBIDDEN');
          }

          const plan = SAAS_PLANS[ripStore.planTier];

          if (req.body?.name !== undefined) {
            const name = String(req.body.name).trim().slice(0, 48);
            if (name.length < 2) throw new Error('INVALID_NAME');
            ripStore.name = name;
          }
          if (req.body?.tagline !== undefined) {
            ripStore.tagline = String(req.body.tagline).trim().slice(0, 120);
          }
          if (req.body?.slug !== undefined) {
            const slug = sanitizeSlug(String(req.body.slug));
            if (!isValidStoreSlug(slug)) throw new Error('INVALID_SLUG');
            if (store.stores.some((s) => s.id !== ripStore.id && s.slug === slug)) {
              throw new Error('SLUG_TAKEN');
            }
            ripStore.slug = slug;
          }
          if (req.body?.accentColor !== undefined) {
            ripStore.accentColor = sanitizeHexColor(req.body.accentColor, ripStore.accentColor);
          }
          if (req.body?.packArtworkUrl !== undefined) {
            ripStore.packArtworkUrl = sanitizeArtworkUrl(String(req.body.packArtworkUrl));
          }
          if (req.body?.packPriceCents !== undefined) {
            const price = Math.round(Number(req.body.packPriceCents));
            if (!Number.isFinite(price) || price < 100 || price > 5000) {
              throw new Error('INVALID_PRICE');
            }
            ripStore.packPriceCents = price;
            // Clamp targetMaxEvCents proportionally within 40%-92% of new pack price
            const minEv = Math.round(price * 0.4);
            const maxEv = Math.round(price * 0.92);
            ripStore.liquidity.targetMaxEvCents = Math.max(
              minEv,
              Math.min(maxEv, Math.round(price * 0.78))
            );
          }
          if (req.body?.targetMaxEvPct !== undefined) {
            const pct = Math.max(40, Math.min(92, Number(req.body.targetMaxEvPct)));
            if (Number.isFinite(pct)) {
              ripStore.liquidity.targetMaxEvCents = Math.round(
                ripStore.packPriceCents * (pct / 100)
              );
            }
          }
          if (Array.isArray(req.body?.enabledSetIds)) {
            const cleaned = req.body.enabledSetIds
              .map(Number)
              .filter((n: number) => Number.isFinite(n))
              .slice(0, plan.maxSetsPerStore);
            if (cleaned.length > 0) {
              ripStore.enabledSetIds = cleaned;
            }
          }
          if (req.body?.customDomain !== undefined && plan.customDomainEnabled) {
            ripStore.customDomain = sanitizeCustomDomain(req.body.customDomain);
          }
          if (req.body?.status === 'live' || req.body?.status === 'paused') {
            ripStore.status = req.body.status;
          }

          ripStore.updatedAt = new Date().toISOString();
          return ripStore;
        });

        res.json({ store: updated });
      } catch (err) {
        const msg = (err as Error).message;
        const map: Record<string, [number, string]> = {
          NOT_FOUND: [404, 'Storefront not found.'],
          FORBIDDEN: [403, 'Not authorized to edit this storefront.'],
          INVALID_NAME: [400, 'Store name must be at least 2 characters.'],
          INVALID_SLUG: [400, 'URL slug must be 3-32 lowercase letters, numbers, or hyphens.'],
          SLUG_TAKEN: [409, 'That storefront URL slug is already taken.'],
          INVALID_PRICE: [400, 'Pack price must be between $1.00 and $50.00.'],
        };
        const [status, text] = map[msg] || [400, 'Failed to update storefront settings.'];
        res.status(status).json({ error: text });
      }
    }
  );

  app.post(
    '/api/merchant/stores/:storeId/liquidity',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      const action = req.body?.action === 'withdraw' ? 'withdraw' : 'deposit';
      const amountCents = Math.round(Number(req.body?.amountCents || 0));
      const safetyBufferCents =
        req.body?.safetyBufferCents !== undefined
          ? Math.round(Number(req.body.safetyBufferCents))
          : undefined;

      if (!Number.isFinite(amountCents) || amountCents < 0 || amountCents > 100_000_000) {
        res.status(400).json({ error: 'Invalid liquidity amount.' });
        return;
      }

      try {
        const updated = await mutateStore((store) => {
          const ripStore = store.stores.find((s) => s.id === storeId);
          if (!ripStore) throw new Error('NOT_FOUND');
          if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
            throw new Error('FORBIDDEN');
          }

          if (amountCents > 0) {
            if (action === 'deposit') {
              ripStore.liquidity.treasuryReserveCents += amountCents;
              if (ripStore.id === FLAGSHIP_STORE_ID) {
                store.liquidity.treasuryReserveCents += amountCents;
              }
            } else {
              const metrics = computeStoreSolvencyMetrics(store, ripStore.id);
              if (amountCents > metrics.maxAffordableCardCents) {
                throw new Error('CANNOT_BREACH_LIABILITIES');
              }
              ripStore.liquidity.treasuryReserveCents -= amountCents;
              if (ripStore.id === FLAGSHIP_STORE_ID) {
                store.liquidity.treasuryReserveCents -= amountCents;
              }
            }

            store.ledger.unshift({
              id: `led_${crypto.randomBytes(6).toString('hex')}`,
              storeId: ripStore.id,
              type: action === 'deposit' ? 'treasury_injection' : 'treasury_withdrawal',
              amountCents: action === 'deposit' ? amountCents : -amountCents,
              userId: req.auth!.sub,
              referenceId: `STORE-TREASURY-${Date.now()}`,
              description: `${ripStore.name} reserve ${action}: $${(amountCents / 100).toFixed(2)}`,
              createdAt: new Date().toISOString(),
            });
          }

          if (safetyBufferCents !== undefined && safetyBufferCents >= 0) {
            ripStore.liquidity.safetyBufferCents = safetyBufferCents;
            if (ripStore.id === FLAGSHIP_STORE_ID) {
              store.liquidity.safetyBufferCents = safetyBufferCents;
            }
          }

          ripStore.liquidity.lastUpdatedAt = new Date().toISOString();
          return computeStoreSolvencyMetrics(store, ripStore.id);
        });

        res.json({ solvency: updated });
      } catch (err) {
        const msg = (err as Error).message;
        if (msg === 'NOT_FOUND') res.status(404).json({ error: 'Storefront not found.' });
        else if (msg === 'FORBIDDEN') res.status(403).json({ error: 'Access denied.' });
        else if (msg === 'CANNOT_BREACH_LIABILITIES') {
          res.status(400).json({
            error:
              'Withdrawal blocked: reserve cannot drop below active liabilities plus safety buffer.',
          });
        } else {
          res.status(400).json({ error: 'Failed to update store reserve.' });
        }
      }
    }
  );

  app.patch(
    '/api/merchant/stores/:storeId/shipments/:shipmentId',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      const shipmentId = String(req.params.shipmentId || '');
      const nextStatus = req.body?.status;
      const valid = ['label_generated', 'tcgp_ordered', 'in_transit', 'delivered'];
      if (!valid.includes(nextStatus)) {
        res.status(400).json({ error: 'Invalid shipment status.' });
        return;
      }

      try {
        const updated = await mutateStore((store) => {
          const ripStore = store.stores.find((s) => s.id === storeId);
          if (!ripStore) throw new Error('NOT_FOUND');
          if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
            throw new Error('FORBIDDEN');
          }
          const shipment = store.shipments.find(
            (sh) => sh.id === shipmentId && sh.storeId === ripStore.id
          );
          if (!shipment) throw new Error('SHIPMENT_NOT_FOUND');
          shipment.status = nextStatus;
          shipment.updatedAt = new Date().toISOString();

          const pull = store.pulls.find((p) => p.id === shipment.pullId);
          if (pull) {
            if (nextStatus === 'in_transit') pull.status = 'shipped';
            if (nextStatus === 'delivered') pull.status = 'delivered';
          }
          return shipment;
        });

        res.json({ shipment: updated });
      } catch (err) {
        const msg = (err as Error).message;
        res
          .status(msg === 'FORBIDDEN' ? 403 : 404)
          .json({ error: msg === 'FORBIDDEN' ? 'Access denied.' : 'Shipment not found.' });
      }
    }
  );

  app.post(
    '/api/merchant/stores/:storeId/kyc/:userId',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      const userId = String(req.params.userId || '');
      const decision = req.body?.decision === 'verified' ? 'verified' : 'rejected';

      try {
        const updated = await mutateStore((store) => {
          const ripStore = store.stores.find((s) => s.id === storeId);
          if (!ripStore) throw new Error('NOT_FOUND');
          if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
            throw new Error('FORBIDDEN');
          }
          const user = store.users.find((u) => u.id === userId);
          if (!user) throw new Error('USER_NOT_FOUND');
          user.kycStatus = decision;
          user.kycNotes =
            decision === 'verified'
              ? `Verified by ${ripStore.name}`
              : `Rejected by ${ripStore.name}`;
          return sanitizeUserForClient(user);
        });

        res.json({ user: updated });
      } catch (err) {
        const msg = (err as Error).message;
        res
          .status(msg === 'FORBIDDEN' ? 403 : 404)
          .json({ error: msg === 'FORBIDDEN' ? 'Access denied.' : 'Customer not found.' });
      }
    }
  );

  app.post(
    '/api/merchant/stores/:storeId/plan',
    requireMerchant,
    async (req: AuthenticatedRequest, res) => {
      const storeId = String(req.params.storeId || '');
      const action = req.body?.action;

      if (action === 'cancel' || action === 'resume') {
        try {
          const updated = await mutateStore((store) => {
            const ripStore = store.stores.find((s) => s.id === storeId);
            if (!ripStore) throw new Error('NOT_FOUND');
            if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
              throw new Error('FORBIDDEN');
            }
            ripStore.subscriptionStatus = action === 'cancel' ? 'canceled' : 'active';
            ripStore.status = action === 'cancel' ? 'paused' : 'live';
            ripStore.updatedAt = new Date().toISOString();
            return ripStore;
          });
          res.json({ store: updated });
        } catch (err) {
          const msg = (err as Error).message;
          res.status(msg === 'FORBIDDEN' ? 403 : 404).json({ error: 'Unable to update plan.' });
        }
        return;
      }

      const planTier = String(req.body?.planTier || '') as PlanTier;
      const plan = SAAS_PLANS[planTier];
      const subscriptionSessionId = String(req.body?.subscriptionSessionId || '');
      if (!plan) {
        res.status(400).json({ error: 'Please select a valid plan.' });
        return;
      }

      let verified: { paid: boolean; subscriptionId: string };
      if (plan.monthlyPriceCents === 0) {
        verified = {
          paid: true,
          subscriptionId: `sub_free_${crypto.randomBytes(6).toString('hex')}`,
        };
      } else {
        if (!subscriptionSessionId) {
          res.status(400).json({ error: 'Valid plan and payment confirmation are required.' });
          return;
        }
        verified = await verifyStripeSubscriptionSession(subscriptionSessionId, req.auth!.sub);
        if (!verified.paid) {
          res.status(402).json({ error: 'Subscription payment could not be verified.' });
          return;
        }
      }

      try {
        const result = await mutateStore((store) => {
          const ripStore = store.stores.find((s) => s.id === storeId);
          if (!ripStore) throw new Error('NOT_FOUND');
          if (ripStore.ownerId !== req.auth!.sub && req.auth!.role !== 'admin') {
            throw new Error('FORBIDDEN');
          }
          const now = new Date();
          const nowIso = now.toISOString();
          const periodEnd = new Date(now.getTime() + 86400000 * 30).toISOString();

          ripStore.planTier = plan.id;
          ripStore.subscriptionStatus = 'active';
          ripStore.status = 'live';
          ripStore.stripeSubscriptionId = verified.subscriptionId;
          ripStore.currentPeriodEnd = periodEnd;
          ripStore.enabledSetIds = ripStore.enabledSetIds.slice(0, plan.maxSetsPerStore);
          if (!plan.customDomainEnabled) {
            ripStore.customDomain = '';
          }
          ripStore.updatedAt = nowIso;

          const invoice = {
            id: `inv_${crypto.randomBytes(5).toString('hex')}`,
            storeId: ripStore.id,
            ownerId: ripStore.ownerId,
            planTier: plan.id,
            amountCents: plan.monthlyPriceCents,
            status: 'paid' as const,
            stripeInvoiceId: `in_${crypto.randomBytes(6).toString('hex')}`,
            periodStart: nowIso,
            periodEnd,
            createdAt: nowIso,
          };
          store.invoices.unshift(invoice);

          return { store: ripStore, invoice };
        });

        res.json(result);
      } catch (err) {
        const msg = (err as Error).message;
        res.status(msg === 'FORBIDDEN' ? 403 : 404).json({ error: 'Unable to change plan.' });
      }
    }
  );

  // =========================================================================
  // Debug Test Credit Endpoints (Disabled automatically when sk_live_ is active)
  // =========================================================================
  app.post('/api/debug/test-credit', requireAuth, async (req: AuthenticatedRequest, res) => {
    if (!isTestCreditsAllowed()) {
      res.status(403).json({ error: 'Debug test credits are disabled in live production mode.' });
      return;
    }

    const rawCents = Math.round(Number(req.body?.amountCents ?? 2500));
    if (!Number.isFinite(rawCents) || rawCents < 100 || rawCents > 50000) {
      res.status(400).json({ error: 'Test credit must be between $1.00 and $500.00.' });
      return;
    }

    try {
      const result = await mutateStore((store) => {
        const user = store.users.find((u) => u.id === req.auth!.sub);
        if (!user) throw new Error('USER_NOT_FOUND');

        user.balanceCents += rawCents;
        store.liquidity.treasuryReserveCents += rawCents;
        const flagship = store.stores.find((s) => s.id === FLAGSHIP_STORE_ID);
        if (flagship) flagship.liquidity.treasuryReserveCents += rawCents;
        const nowIso = new Date().toISOString();
        store.liquidity.lastUpdatedAt = nowIso;

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          storeId: FLAGSHIP_STORE_ID,
          type: 'stripe_deposit',
          amountCents: rawCents,
          userId: user.id,
          referenceId: `DEBUG-CREDIT-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          description: `Debug test credit ($${(rawCents / 100).toFixed(2)}) for ${user.email}`,
          createdAt: nowIso,
        });

        return {
          user: sanitizeUserForClient(user),
          creditedCents: rawCents,
          solvency: computeSolvencyMetrics(store),
        };
      });

      res.status(201).json(result);
    } catch {
      res.status(404).json({ error: 'Collector account not found.' });
    }
  });

  app.post('/api/admin/test-credit/:userId', requireAdmin, async (req, res) => {
    if (!isTestCreditsAllowed()) {
      res.status(403).json({ error: 'Debug test credits are disabled in live production mode.' });
      return;
    }

    const userId = req.params.userId;
    const rawCents = Math.round(Number(req.body?.amountCents ?? 2500));
    if (!Number.isFinite(rawCents) || rawCents < 100 || rawCents > 50000) {
      res.status(400).json({ error: 'Test credit must be between $1.00 and $500.00.' });
      return;
    }

    try {
      const updatedUser = await mutateStore((store) => {
        const user = store.users.find((u) => u.id === userId);
        if (!user) throw new Error('USER_NOT_FOUND');

        user.balanceCents += rawCents;
        store.liquidity.treasuryReserveCents += rawCents;
        const nowIso = new Date().toISOString();
        store.liquidity.lastUpdatedAt = nowIso;

        store.ledger.unshift({
          id: `led_${crypto.randomBytes(6).toString('hex')}`,
          type: 'stripe_deposit',
          amountCents: rawCents,
          userId: user.id,
          referenceId: `ADMIN-DEBUG-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
          description: `Admin debug credit ($${(rawCents / 100).toFixed(2)}) granted to ${user.email}`,
          createdAt: nowIso,
        });

        return sanitizeUserForClient(user);
      });

      res.status(201).json({ user: updatedUser });
    } catch {
      res.status(404).json({ error: 'User not found.' });
    }
  });

  // =========================================================================
  // Vite Dev Middleware or Static Production Build
  // =========================================================================
  if (process.env.NODE_ENV === 'production') {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`GrailRip server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
