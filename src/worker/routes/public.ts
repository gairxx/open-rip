import { Hono } from 'hono';
import { readStore, sanitizeStoreForPublic, computeSetSolvencyMetrics, computeStoreSolvencyMetrics, FLAGSHIP_STORE_ID } from '../db.ts';
import { getConfig } from '../env.ts';
import { PACK_ARTWORK_PRESETS, getPublicPlansList, sanitizeSlug, STORE_ACCENT_PRESETS } from '../plans.ts';
import { getCardsForSet, getTcgplayerIntegrationMode, listPokemonSets, TCG_GAMES } from '../tcgplayer.ts';
import { evaluateFreePlayShowcaseOdds, evaluateSetOddsAndSolvency } from '../solvency.ts';
import { AppError, type AppEnv } from '../security.ts';
import { resolveActiveStore } from './helpers.ts';

export const publicRoutes = new Hono<AppEnv>();

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

async function serveSeoHtml(
  c: import('hono').Context<AppEnv>,
  slug: string | null,
  customDomainHost: string | null
): Promise<Response> {
  const config = c.get('config');
  const url = new URL(c.req.url);
  let title = 'GrailRip — White-Label TCG Pack-Rip Storefront Platform';
  let description =
    'Launch a branded trading card pack-rip storefront with live TCGplayer pricing, solvency-protected odds, Stripe payments, and automated fulfillment.';
  let slugMeta = slug || '';
  let status = 200;

  if (slug || customDomainHost) {
    const store = await readStore(c.env.DB, (snapshot) => {
      if (slug) return snapshot.stores.find((s) => s.slug === slug);
      return snapshot.stores.find(
        (s) => s.customDomain && s.customDomain.toLowerCase() === customDomainHost
      );
    });
    if (store) {
      slugMeta = store.slug;
      title = store.seoTitle?.trim() || `${store.name} — Live TCG Pack Rips`;
      description = store.seoDescription?.trim() || store.tagline || `Rip verified TCG packs at ${store.name}.`;
    } else {
      status = 404;
      title = 'Storefront Not Found — GrailRip';
      description = 'This storefront does not exist or is currently unavailable.';
      slugMeta = '';
    }
  }

  const res = await c.env.ASSETS.fetch(new Request(`${url.origin}/index.html`));
  const html = await res.text();
  const canonical = slugMeta ? `${config.origin}/s/${encodeURIComponent(slugMeta)}` : config.origin;
  const metaTag = `<meta name="grailrip-store-slug" content="${escapeHtml(slugMeta)}" />`;
  const seo = `
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <link rel="canonical" href="${escapeHtml(canonical)}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:url" content="${escapeHtml(canonical)}" />
    <meta name="twitter:card" content="summary_large_image" />
    ${metaTag}
  `;
  const stripped = html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[^>]*>/gi, '')
    .replace(/<meta\s+property="og:title"[^>]*>/gi, '')
    .replace(/<meta\s+property="og:description"[^>]*>/gi, '')
    .replace(/<meta\s+name="twitter:card"[^>]*>/gi, '')
    .replace(/<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/<meta\s+name="grailrip-store-slug"[^>]*>/gi, '');

  const body = stripped.replace('</head>', `${seo}\n</head>`);
  const headers = new Headers(res.headers);
  headers.delete('ETag');
  return new Response(body, { status, headers });
}

publicRoutes.get('/healthz', (c) => c.json({ ok: true }));

publicRoutes.get('/api/health', (c) => {
  const config = c.get('config');
  return c.json({
    ok: true,
    devMode: config.devMode,
    stripeMode: config.stripeMode,
    testCreditsEnabled: config.devMode,
    tcgplayerMode: getTcgplayerIntegrationMode(config.tcgp),
  });
});

publicRoutes.get('/api/plans', (c) =>
  c.json({
    plans: getPublicPlansList(),
    accentPresets: STORE_ACCENT_PRESETS,
    packArtworkPresets: PACK_ARTWORK_PRESETS,
  })
);

publicRoutes.get('/api/stores', async (c) => {
  const limit = Math.min(50, Math.max(1, Number(c.req.query('limit') || 24)));
  const offset = Math.max(0, Number(c.req.query('offset') || 0));
  const stores = await readStore(c.env.DB, (snapshot) =>
    snapshot.stores
      .filter((s) => s.status === 'live' && s.subscriptionStatus !== 'canceled')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(offset, offset + limit)
      .map(sanitizeStoreForPublic)
  );
  return c.json({ stores, limit, offset });
});

publicRoutes.get('/api/stores/:slug', async (c) => {
  const slug = sanitizeSlug(c.req.param('slug'));
  if (!slug) throw new AppError(400, 'Invalid storefront slug.', 'INVALID_SLUG');
  const allSets = await listPokemonSets(c.get('config').tcgp);
  const found = await readStore(c.env.DB, (snapshot) => {
    const s = snapshot.stores.find((item) => item.slug === slug);
    if (!s || s.status !== 'live') return null;
    return sanitizeStoreForPublic(s);
  });
  if (!found) throw new AppError(404, 'Storefront not found or currently paused.', 'STORE_NOT_FOUND');
  const enabledSets =
    found.enabledSetIds.length > 0
      ? allSets.filter((st) => found.enabledSetIds.includes(st.groupId))
      : allSets;
  return c.json({ store: found, sets: enabledSets.length > 0 ? enabledSets : allSets });
});

publicRoutes.get('/api/recent-pulls', async (c) => {
  const storeSlug = c.req.query('storeSlug') ? sanitizeSlug(c.req.query('storeSlug')!) : '';
  const limit = Math.min(24, Math.max(1, Number(c.req.query('limit') || 12)));
  const pulls = await readStore(c.env.DB, (snapshot) => {
    const targetStore = storeSlug
      ? snapshot.stores.find((s) => s.slug === storeSlug)
      : snapshot.stores.find((s) => s.id === FLAGSHIP_STORE_ID) || resolveActiveStore(snapshot);
    const usersById = new Map(snapshot.users.map((u) => [u.id, u]));
    // Only show pulls that represent actual ownership (paid or claimed), never unclaimed Free Play rips.
    const ownedPulls = snapshot.pulls.filter((p) => p.status !== 'unclaimed' && p.status !== 'revoked');
    const filtered = targetStore
      ? ownedPulls.filter((p) => p.storeId === targetStore.id)
      : ownedPulls;
    return filtered.slice(0, limit).map((p) => {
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
        pullKind: p.pullKind || 'paid',
        createdAt: p.createdAt,
      };
    });
  });
  return c.json({ pulls });
});

publicRoutes.get('/api/sets', async (c) => {
  const config = c.get('config');
  const sets = await listPokemonSets(config.tcgp);
  return c.json({ sets, games: TCG_GAMES, tcgplayerMode: getTcgplayerIntegrationMode(config.tcgp) });
});

publicRoutes.get('/api/sets/:groupId/cards', async (c) => {
  const groupId = Number(c.req.param('groupId'));
  const storeSlug = c.req.query('storeSlug') ? sanitizeSlug(c.req.query('storeSlug')!) : '';
  if (!Number.isInteger(groupId) || groupId <= 0) {
    throw new AppError(400, 'Invalid set groupId.', 'INVALID_SET');
  }
  const config = c.get('config');
  const { set, cards, source } = await getCardsForSet(groupId, config.tcgp);
  const solvency = await readStore(c.env.DB, (snapshot) => {
    const targetStore =
      (storeSlug ? snapshot.stores.find((s) => s.slug === storeSlug) : null) ||
      resolveActiveStore(snapshot);
    if (
      storeSlug &&
      targetStore &&
      targetStore.enabledSetIds.length > 0 &&
      !targetStore.enabledSetIds.includes(set.groupId)
    ) {
      throw new AppError(400, 'This trading card set is not enabled on this storefront.', 'SET_DISABLED');
    }
    const storeId = targetStore?.id || FLAGSHIP_STORE_ID;
    const metrics = computeStoreSolvencyMetrics(snapshot, storeId);
    const setSolvency = computeSetSolvencyMetrics(snapshot, set.groupId, storeId);
    const odds = evaluateSetOddsAndSolvency(
      cards,
      setSolvency.effectiveMaxPayoutCents,
      metrics.targetMaxEvCents
    );
    const showcase = evaluateFreePlayShowcaseOdds(cards);
    return {
      odds,
      freePlay: {
        cardOdds: showcase.cardOdds,
        odds: showcase.tierOdds,
        expectedValueCents: showcase.expectedValueCents,
        boostExponent: showcase.boostExponent,
        eligibleCount: showcase.eligibleCards.length,
      },
    };
  });
  return c.json({
    set,
    source,
    cards,
    cardOdds: solvency.odds.cardOdds,
    odds: solvency.odds.tierOdds,
    expectedValueCents: solvency.odds.expectedValueCents,
    freePlay: solvency.freePlay,
  });
});

/** Clean per-store URLs with per-store SEO metadata and store context for the SPA. */
publicRoutes.get('/s/:slug', async (c) => {
  const slug = sanitizeSlug(c.req.param('slug'));
  if (!slug) throw new AppError(404, 'Storefront not found.', 'STORE_NOT_FOUND');
  return serveSeoHtml(c, slug, null);
});

/** Custom domain request context (worker runs first for matched custom-domain hosts). */
publicRoutes.get('/', async (c) => {
  const host = new URL(c.req.url).host.toLowerCase();
  const config = getConfig(c.env, c.req.raw);
  if (host && host !== new URL(config.origin).host) {
    return serveSeoHtml(c, null, host);
  }
  // Fetch /index.html explicitly: `/` is in runWorkerFirst, so fetching the
  // bare root path from ASSETS would re-enter this Worker recursively.
  // Wrap in a new Response so security middleware can set headers on the clone.
  const assetRes = await c.env.ASSETS.fetch(
    new Request(`${new URL(c.req.url).origin}/index.html`)
  );
  return new Response(assetRes.body, assetRes);
});
