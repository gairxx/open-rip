/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminDashboard } from './components/AdminDashboard';
import { AuthModal } from './components/AuthModal';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LegalPage } from './components/LegalPage';
import { MerchantAuthModal } from './components/MerchantAuthModal';
import { MerchantStudio } from './components/MerchantStudio';
import { PlatformLanding } from './components/PlatformLanding';
import { RipArena } from './components/RipArena';
import { ShippingLabelModal } from './components/ShippingLabelModal';
import { StripeCheckoutModal } from './components/StripeCheckoutModal';
import { VaultAndShipments } from './components/VaultAndShipments';
import { apiRequest, formatUsd, isAbortError } from './lib/api';
import type {
  AccentPreset,
  FreePlayOddsData,
  PackArtworkPreset,
  PlanTier,
  PokemonCard,
  PokemonSet,
  PublicPullHighlight,
  PublicStoreSummary,
  PullRecord,
  SaaSPlanConfig,
  ShipmentOrder,
  ShippingAddress,
  TierOddsSummary,
  UserProfile,
  WithdrawalRequest,
} from './types/app';

type AppView = 'platform' | 'studio' | 'storefront' | 'admin' | 'terms' | 'privacy' | 'contact';
type StoreTab = 'arena' | 'vault' | 'shipments';

interface SessionResponse {
  collector:
    | {
        user: UserProfile;
        pulls: PullRecord[];
        shipments: ShipmentOrder[];
        withdrawals: WithdrawalRequest[];
        role: UserProfile['role'];
      }
    | null;
  merchant: {
    role: UserProfile['role'];
    email: string;
    user: UserProfile | null;
  } | null;
}

function parseUrlState(): { view: AppView; storeSlug: string } {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const storeMatch = path.match(/^\/s\/([a-z0-9-]+)\/?$/i);
  if (storeMatch) {
    return { view: 'storefront', storeSlug: storeMatch[1].toLowerCase() };
  }
  if (path === '/studio' || params.get('view') === 'studio') {
    return { view: 'studio', storeSlug: '' };
  }
  if (path === '/admin' || params.get('view') === 'admin') {
    return { view: 'admin', storeSlug: '' };
  }
  if (path === '/terms') return { view: 'terms', storeSlug: '' };
  if (path === '/privacy') return { view: 'privacy', storeSlug: '' };
  if (path === '/contact') return { view: 'contact', storeSlug: '' };
  const legacySlug = (params.get('store') || '').trim().toLowerCase();
  if (legacySlug) {
    return { view: 'storefront', storeSlug: legacySlug };
  }
  const metaSlug = (
    document.querySelector('meta[name="grailrip-store-slug"]')?.getAttribute('content') || ''
  )
    .trim()
    .toLowerCase();
  if (metaSlug && /^[a-z0-9-]+$/.test(metaSlug)) {
    return { view: 'storefront', storeSlug: metaSlug };
  }
  return { view: 'platform', storeSlug: '' };
}

function readSessionStorage<T>(key: string): T | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    sessionStorage.removeItem(key);
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function stripReturnParams(): void {
  const params = new URLSearchParams(window.location.search);
  let changed = false;
  for (const key of [
    'stripe_session_id',
    'stripe_canceled',
    'subscription_session_id',
    'connect',
    'view',
    'store',
    'purpose',
    'storeSlug',
    'storeId',
    'store_id',
    'groupId',
    'pullId',
  ]) {
    if (params.has(key)) {
      params.delete(key);
      changed = true;
    }
  }
  if (changed) {
    const qs = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`);
  }
}

function AppShell() {
  const initialUrl = parseUrlState();
  const [appView, setAppView] = useState<AppView>(initialUrl.view);
  const [activeStoreSlug, setActiveStoreSlug] = useState<string>(initialUrl.storeSlug);
  const [storeTab, setStoreTab] = useState<StoreTab>('arena');
  const postLoadStoreTabRef = useRef<StoreTab | null>(null);
  const [sessionReady, setSessionReady] = useState(false);

  // SaaS platform metadata
  const [plans, setPlans] = useState<SaaSPlanConfig[]>([]);
  const [accentPresets, setAccentPresets] = useState<AccentPreset[]>([]);
  const [packArtworkPresets, setPackArtworkPresets] = useState<PackArtworkPreset[]>([]);
  const [publicStores, setPublicStores] = useState<PublicStoreSummary[]>([]);
  const [allSets, setAllSets] = useState<PokemonSet[]>([]);

  // Merchant Studio auth restored from HttpOnly cookie session
  const [merchantUser, setMerchantUser] = useState<UserProfile | null>(null);
  const [merchantAuthOpen, setMerchantAuthOpen] = useState(false);
  const [pendingCreatePlan, setPendingCreatePlan] = useState<PlanTier | null>(null);

  // Active Storefront state
  const [activeStore, setActiveStore] = useState<PublicStoreSummary | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [pulls, setPulls] = useState<PullRecord[]>([]);
  const [shipments, setShipments] = useState<ShipmentOrder[]>([]);
  const [withdrawals, setWithdrawals] = useState<WithdrawalRequest[]>([]);
  const [recentPulls, setRecentPulls] = useState<PublicPullHighlight[]>([]);

  // TCGplayer sets & cards for active storefront
  const [sets, setSets] = useState<PokemonSet[]>([]);
  const [selectedGroupId, setSelectedGroupId] = useState<number>(23237);
  const [cards, setCards] = useState<PokemonCard[]>([]);
  const [cardOdds, setCardOdds] = useState<Record<number, number>>({});
  const [odds, setOdds] = useState<TierOddsSummary[]>([]);
  const [freePlayOdds, setFreePlayOdds] = useState<FreePlayOddsData | null>(null);
  const [paidExpectedValueCents, setPaidExpectedValueCents] = useState<number>(0);
  const [playMode, setPlayMode] = useState<'paid' | 'free'>('paid');
  const [loadingSet, setLoadingSet] = useState<boolean>(true);

  // Rip stage state
  const [activePull, setActivePull] = useState<PullRecord | null>(null);
  const [ripping, setRipping] = useState<boolean>(false);
  const [resolvingAction, setResolvingAction] = useState<boolean>(false);

  // Modals & banners
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [authModalTab, setAuthModalTab] = useState<'auth' | 'kyc'>('auth');
  const [stripeModalOpen, setStripeModalOpen] = useState<boolean>(false);
  const [stripePurpose, setStripePurpose] = useState<'deposit' | 'single_rip' | 'free_play_claim'>('deposit');
  const [claimTargetPull, setClaimTargetPull] = useState<PullRecord | null>(null);
  const [inspectedLabel, setInspectedLabel] = useState<ShipmentOrder | null>(null);
  const [banner, setBanner] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const [devMode, setDevMode] = useState<boolean>(false);
  const [testCreditsEnabled, setTestCreditsEnabled] = useState<boolean>(false);

  const navigateUrl = useCallback((view: AppView, storeSlug = '') => {
    const nextUrl =
      view === 'storefront' && storeSlug
        ? `/s/${encodeURIComponent(storeSlug)}`
        : view === 'studio'
          ? '/studio'
          : view === 'admin'
            ? '/admin'
            : view === 'terms'
              ? '/terms'
              : view === 'privacy'
                ? '/privacy'
                : view === 'contact'
                  ? '/contact'
                  : '/';
    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
    setAppView(view);
    setActiveStoreSlug(storeSlug);
    setBanner(null);
    window.scrollTo({ top: 0 });
  }, []);

  const refreshPlatformDirectory = useCallback(async (signal?: AbortSignal) => {
    try {
      const [plansRes, storesRes, setsRes] = await Promise.all([
        apiRequest<{
          plans: SaaSPlanConfig[];
          accentPresets: AccentPreset[];
          packArtworkPresets: PackArtworkPreset[];
        }>('/api/plans', { signal }),
        apiRequest<{ stores: PublicStoreSummary[] }>('/api/stores', { signal }),
        apiRequest<{ sets: PokemonSet[] }>('/api/sets', { signal }),
      ]);
      setPlans(plansRes.plans);
      setAccentPresets(plansRes.accentPresets);
      setPackArtworkPresets(plansRes.packArtworkPresets);
      setPublicStores(storesRes.stores);
      setAllSets(setsRes.sets);
    } catch (err) {
      if (!isAbortError(err)) {
        setBanner({ type: 'error', message: `Unable to load catalog: ${(err as Error).message}` });
      }
    }
  }, []);

  const refreshRecentPulls = useCallback(async (slug?: string, signal?: AbortSignal) => {
    try {
      const target = slug ? `?storeSlug=${encodeURIComponent(slug)}` : '';
      const res = await apiRequest<{ pulls: PublicPullHighlight[] }>(
        `/api/recent-pulls${target}`,
        { signal }
      );
      setRecentPulls(res.pulls || []);
    } catch (err) {
      if (!isAbortError(err)) {
        // Non-critical feed failure
      }
    }
  }, []);

  const loadSetCatalog = useCallback(
    async (groupId: number, slug?: string, signal?: AbortSignal) => {
      setLoadingSet(true);
      try {
        const qs = slug ? `?storeSlug=${encodeURIComponent(slug)}` : '';
        const data = await apiRequest<{
          set: PokemonSet;
          cards: PokemonCard[];
          cardOdds: Record<number, number>;
          odds: TierOddsSummary[];
          expectedValueCents?: number;
          freePlay?: FreePlayOddsData;
        }>(`/api/sets/${groupId}/cards${qs}`, { signal });
        setCards(data.cards);
        setCardOdds(data.cardOdds || {});
        setOdds(data.odds);
        setFreePlayOdds(data.freePlay || null);
        setPaidExpectedValueCents(data.expectedValueCents ?? 0);
      } catch (err) {
        if (!isAbortError(err)) {
          setBanner({ type: 'error', message: (err as Error).message });
        }
      } finally {
        if (!signal?.aborted) setLoadingSet(false);
      }
    },
    []
  );

  const loadStorefront = useCallback(
    async (slug: string, signal?: AbortSignal) => {
      setActivePull(null);
      setPlayMode('paid');
      setStoreTab(postLoadStoreTabRef.current || 'arena');
      postLoadStoreTabRef.current = null;
      setLoadingSet(true);
      try {
        const res = await apiRequest<{ store: PublicStoreSummary; sets: PokemonSet[] }>(
          `/api/stores/${encodeURIComponent(slug)}`,
          { signal }
        );
        setActiveStore(res.store);
        setSets(res.sets);
        refreshRecentPulls(res.store.slug, signal);
        if (res.sets.length > 0) {
          const initialId =
            res.sets.find((s) => s.groupId === 23237)?.groupId ?? res.sets[0].groupId;
          setSelectedGroupId(initialId);
          await loadSetCatalog(initialId, res.store.slug, signal);
        }
      } catch (err) {
        if (!isAbortError(err)) {
          setBanner({ type: 'error', message: (err as Error).message });
          setLoadingSet(false);
        }
      }
    },
    [loadSetCatalog, refreshRecentPulls]
  );

  const refreshProfile = useCallback(async (signal?: AbortSignal) => {
    const data = await apiRequest<{
      role?: UserProfile['role'];
      user?: UserProfile;
      pulls?: PullRecord[];
      shipments?: ShipmentOrder[];
      withdrawals?: WithdrawalRequest[];
    }>('/api/me', { signal });
    if (data.role === 'admin') return;
    if (data.user) setUser(data.user);
    setPulls(data.pulls || []);
    setShipments(data.shipments || []);
    setWithdrawals(data.withdrawals || []);
  }, []);

  /** Complete any Stripe Checkout redirect after the cookie session is restored. */
  const handleStripeReturn = useCallback(
    async (session: SessionResponse, signal?: AbortSignal) => {
      const params = new URLSearchParams(window.location.search);
      const stripeSessionId = params.get('stripe_session_id');
      const subscriptionSessionId = params.get('subscription_session_id');
      const canceled = params.get('stripe_canceled');
      const canceledView = params.get('view');
      const connectParam = params.get('connect');
      const connectView = params.get('view');
      const connectReturned = connectParam === 'returned';
      const connectRefresh = connectParam === 'refresh';
      if (
        !stripeSessionId &&
        !subscriptionSessionId &&
        !canceled &&
        !connectReturned &&
        !connectRefresh
      ) {
        return;
      }

      const urlPurpose = params.get('purpose');
      const urlStoreSlug = params.get('storeSlug') || undefined;
      const urlStoreId = params.get('storeId') || undefined;
      const urlStoreIdAlt = params.get('store_id') || undefined;
      const urlGroupId = Number(params.get('groupId') || 0) || undefined;
      const urlPullId = params.get('pullId') || undefined;

      stripReturnParams();
      if (canceled) {
        const pendingCheckout = readSessionStorage<{
          purpose?: string;
          storeSlug?: string;
          pullId?: string;
        }>('gr_pending_checkout');
        if (
          pendingCheckout?.purpose === 'free_play_claim' &&
          (urlStoreSlug || pendingCheckout.storeSlug)
        ) {
          navigateUrl('storefront', (urlStoreSlug || pendingCheckout.storeSlug)!);
        } else {
          navigateUrl(canceledView === 'studio' ? 'studio' : 'platform');
        }
        setBanner({ type: 'info', message: 'Checkout canceled. No charge was made.' });
        return;
      }
      if (connectRefresh) {
        const isMerchantReturn = connectView === 'studio';
        navigateUrl(isMerchantReturn ? 'studio' : 'platform');
        try {
          const res = await apiRequest<{
            onboardingUrl: string | null;
            payoutsEnabled: boolean;
          }>('/api/stripe/connect', {
            method: 'POST',
            body: JSON.stringify({
              returnView: isMerchantReturn ? 'studio' : 'vault',
              preferRole: isMerchantReturn ? 'merchant' : 'collector',
            }),
            signal,
          });
          if (res.onboardingUrl) {
            window.location.assign(res.onboardingUrl);
            return;
          }
          setBanner({ type: 'info', message: 'Stripe Connect recipient transfers are active.' });
        } catch (err) {
          if (!isAbortError(err)) {
            setBanner({ type: 'error', message: (err as Error).message });
          }
        }
        return;
      }
      if (connectReturned) {
        await refreshProfile(signal).catch(() => undefined);
        const isMerchantReturn = connectView === 'studio';
        navigateUrl(isMerchantReturn ? 'studio' : 'platform');
        setBanner({
          type: 'info',
          message:
            'Stripe Connect onboarding submitted. Once Stripe verifies your details and activates recipient transfers, queued payouts are sent automatically.',
        });
        return;
      }

      if (stripeSessionId) {
        const pending = readSessionStorage<{
          purpose: 'deposit' | 'single_rip' | 'store_reserve' | 'free_play_claim';
          groupId?: number;
          storeSlug?: string;
          storeId?: string;
          pullId?: string;
        }>('gr_pending_checkout');
        const purpose: 'deposit' | 'single_rip' | 'store_reserve' | 'free_play_claim' =
          urlPurpose === 'single_rip' ||
          urlPurpose === 'deposit' ||
          urlPurpose === 'store_reserve' ||
          urlPurpose === 'free_play_claim'
            ? urlPurpose
            : pending?.purpose || 'deposit';
        const storeSlug = urlStoreSlug || pending?.storeSlug;
        const groupId = urlGroupId || pending?.groupId || selectedGroupId;
        const claimPullId = urlPullId || pending?.pullId;

        if (purpose === 'free_play_claim') {
          if (!session.collector || !claimPullId) {
            setBanner({
              type: 'error',
              message:
                !claimPullId
                  ? 'Missing pull reference for this Free Play claim. Check My Vault — your payment is also reconciled automatically by Stripe.'
                  : 'Sign in as the collector who started checkout to claim your Free Play card.',
            });
          } else {
            try {
              const res = await apiRequest<{
                pull: PullRecord;
                user?: UserProfile;
                pending?: boolean;
              }>(`/api/pulls/${claimPullId}/vault`, {
                method: 'POST',
                body: JSON.stringify({
                  paymentSource: 'stripe',
                  stripeSessionId,
                }),
                signal,
              });
              if (res.user) setUser(res.user);
              setPulls((prev) => [
                res.pull,
                ...prev.filter((p) => p.id !== res.pull.id),
              ]);
              if (storeSlug) {
                postLoadStoreTabRef.current = 'vault';
                navigateUrl('storefront', storeSlug);
                setStoreTab('vault');
              } else {
                navigateUrl('platform');
              }
              setBanner({
                type: 'info',
                message:
                  res.pending || res.pull.status === 'unclaimed'
                    ? `Stripe payment received for ${res.pull.card.name} — your claim is finalizing in the background and will appear in My Vault automatically.`
                    : `Payment verified — ${res.pull.card.name} is claimed in your Vault and ready to ship!`,
              });
              void refreshRecentPulls(storeSlug);
            } catch (err) {
              if (!isAbortError(err)) {
                setBanner({
                  type: 'error',
                  message: `Claim status: ${(err as Error).message} Check My Vault or contact support with your Stripe receipt if needed.`,
                });
              }
            }
          }
        } else if (purpose === 'store_reserve') {
          try {
            await apiRequest('/api/stripe/confirm-deposit', {
              method: 'POST',
              body: JSON.stringify({
                sessionId: stripeSessionId,
                storeId: urlStoreId || pending?.storeId,
                preferRole: 'merchant',
              }),
              signal,
            });
            navigateUrl('studio');
            setBanner({ type: 'info', message: 'Reserve top-up verified and credited to your storefront treasury.' });
          } catch (err) {
            if (!isAbortError(err)) {
              setBanner({ type: 'error', message: (err as Error).message });
            }
          }
        } else {
          if (!session.collector) {
            setBanner({
              type: 'error',
              message: 'Sign in as the collector who started checkout to complete this payment.',
            });
            return;
          }
          try {
            if (purpose === 'single_rip') {
              const res = await apiRequest<{ pull: PullRecord; user: UserProfile }>(
                '/api/rip',
                {
                  method: 'POST',
                  body: JSON.stringify({
                    groupId,
                    storeSlug,
                    paymentSource: 'stripe',
                    stripeSessionId,
                  }),
                  signal,
                }
              );
              setUser(res.user);
              if (storeSlug) {
                navigateUrl('storefront', storeSlug);
              } else {
                navigateUrl('platform');
              }
              setActivePull(res.pull);
              setPulls((prev) => [res.pull, ...prev]);
              setBanner({ type: 'info', message: 'Payment verified — your pack is ready to reveal.' });
            } else {
              const res = await apiRequest<{ user: UserProfile }>(
                '/api/stripe/confirm-deposit',
                {
                  method: 'POST',
                  body: JSON.stringify({ sessionId: stripeSessionId }),
                  signal,
                }
              );
              setUser(res.user);
              if (storeSlug) navigateUrl('storefront', storeSlug);
              setBanner({
                type: 'info',
                message: `Wallet credited. Current balance: ${formatUsd(res.user.balanceCents)}.`,
              });
            }
          } catch (err) {
            if (!isAbortError(err)) {
              setBanner({ type: 'error', message: (err as Error).message });
            }
          }
        }
      }

      if (subscriptionSessionId) {
        const pending = readSessionStorage<{
          intent: 'create_store' | 'change_plan';
          planTier: PlanTier;
          storeId?: string;
          storePayload?: Record<string, unknown>;
        }>('gr_pending_subscription');
        if (!session.merchant) {
          setBanner({
            type: 'error',
            message: 'Sign in to Merchant Studio to complete your subscription.',
          });
          return;
        }
        try {
          const verified = await apiRequest<{
            planTier?: PlanTier;
            subscriptionId?: string;
          }>('/api/merchant/subscription-session', {
            method: 'POST',
            body: JSON.stringify({
              sessionId: subscriptionSessionId,
              planTier: pending?.planTier,
              userId: session.merchant.user?.id,
            }),
            signal,
          });
          const planTier = verified.planTier || pending?.planTier || 'starter';
          if (pending?.intent === 'create_store' && pending.storePayload) {
            const created = await apiRequest<{ store: { slug: string } }>(
              '/api/merchant/stores',
              {
                method: 'POST',
                body: JSON.stringify({
                  ...pending.storePayload,
                  planTier,
                  subscriptionSessionId,
                }),
                signal,
              }
            );
            setMerchantUser(session.merchant.user);
            navigateUrl('storefront', created.store.slug);
          } else if (pending?.intent === 'change_plan' && pending.storeId) {
            await apiRequest(`/api/merchant/stores/${pending.storeId}/plan`, {
              method: 'POST',
              body: JSON.stringify({
                planTier,
                subscriptionSessionId,
              }),
              signal,
            });
            navigateUrl('studio');
          } else {
            // No local draft (e.g. another tab): store creation is idempotent and can also
            // consume the pending_subscriptions row recorded by the Stripe webhook.
            const storeId = urlStoreId || urlStoreIdAlt || pending?.storeId;
            if (!storeId) {
              try {
                const created = await apiRequest<{ store: { slug: string }; duplicate?: boolean }>(
                  '/api/merchant/stores',
                  {
                    method: 'POST',
                    body: JSON.stringify({
                      name: 'My Rip Store',
                      slug: `rip-${Math.random().toString(36).slice(2, 8)}`,
                      tagline: 'Verified packs with instant buyback.',
                      planTier,
                      subscriptionSessionId,
                      subscriptionId: verified.subscriptionId,
                    }),
                    signal,
                  }
                );
                setMerchantUser(session.merchant.user);
                navigateUrl('storefront', created.store.slug);
                setBanner({ type: 'info', message: 'Subscription confirmed and storefront launched.' });
                return;
              } catch {
                // Fall through to Merchant Studio where the merchant can launch manually.
              }
            }
            navigateUrl('studio');
          }
          setBanner({ type: 'info', message: 'Subscription confirmed and activated.' });
        } catch (err) {
          if (!isAbortError(err)) {
            navigateUrl('studio');
            setBanner({ type: 'error', message: (err as Error).message });
          }
        }
      }
    },
    [navigateUrl, refreshProfile, refreshRecentPulls, selectedGroupId]
  );

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    apiRequest<{ devMode?: boolean; testCreditsEnabled?: boolean }>('/api/health', { signal })
      .then((h) => {
        setDevMode(Boolean(h.devMode));
        setTestCreditsEnabled(Boolean(h.testCreditsEnabled));
      })
      .catch(() => {
        setDevMode(false);
        setTestCreditsEnabled(false);
      });

    refreshPlatformDirectory(signal);

    (async () => {
      try {
        const session = await apiRequest<SessionResponse>('/api/auth/session', { signal });
        if (session.collector) {
          setUser(session.collector.user);
          setPulls(session.collector.pulls || []);
          setShipments(session.collector.shipments || []);
          setWithdrawals(session.collector.withdrawals || []);
        }
        if (session.merchant) {
          setMerchantUser(
            session.merchant.user || {
              id: 'admin',
              email: session.merchant.email,
              displayName: 'Operator',
              role: 'admin',
              balanceCents: 0,
              kycStatus: 'verified',
              createdAt: '',
            }
          );
        }
        await handleStripeReturn(session, signal);
      } catch (err) {
        if (!isAbortError(err)) {
          setBanner({ type: 'error', message: `Could not restore session: ${(err as Error).message}` });
        }
      } finally {
        if (!signal.aborted) setSessionReady(true);
      }
    })();

    const onPopState = () => {
      const next = parseUrlState();
      setAppView(next.view);
      setActiveStoreSlug(next.storeSlug);
      setBanner(null);
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      controller.abort();
      window.removeEventListener('popstate', onPopState);
    };
  }, [handleStripeReturn, refreshPlatformDirectory]);

  useEffect(() => {
    if (!sessionReady) return;
    const controller = new AbortController();
    if (appView === 'storefront' && activeStoreSlug) {
      loadStorefront(activeStoreSlug, controller.signal);
    }
    return () => controller.abort();
  }, [appView, activeStoreSlug, loadStorefront, sessionReady]);

  const handleOpenStorefront = (slug: string) => {
    navigateUrl('storefront', slug);
  };

  const handleStartStore = (planTier?: PlanTier) => {
    if (planTier) setPendingCreatePlan(planTier);
    if (merchantUser) {
      navigateUrl('studio');
    } else {
      setMerchantAuthOpen(true);
    }
  };

  const handleOpenStudio = () => {
    if (merchantUser) {
      navigateUrl(merchantUser.role === 'admin' ? 'admin' : 'studio');
    } else {
      setMerchantAuthOpen(true);
    }
  };

  const handleSelectSet = (groupId: number) => {
    setSelectedGroupId(groupId);
    setActivePull(null);
    setClaimTargetPull(null);
    loadSetCatalog(groupId, activeStore?.slug);
  };

  const handlePlayModeChange = (mode: 'paid' | 'free') => {
    setPlayMode(mode);
    setActivePull(null);
    setClaimTargetPull(null);
  };

  const handleAuthenticated = async (loggedUser: UserProfile) => {
    setUser(loggedUser);
    setBanner(null);
    await refreshProfile();
  };

  const handleSignOut = async () => {
    try {
      await apiRequest('/api/auth/logout', { method: 'POST' });
    } finally {
      setUser(null);
      setMerchantUser(null);
      setPulls([]);
      setShipments([]);
      setWithdrawals([]);
      navigateUrl('platform');
    }
  };

  const executeRip = async (
    paymentSource: 'wallet' | 'stripe' | 'free_play',
    stripeSessionId?: string
  ): Promise<PullRecord | null> => {
    if (!user) {
      setAuthModalTab('auth');
      setAuthModalOpen(true);
      return null;
    }
    setRipping(true);
    setBanner(null);

    try {
      const res = await apiRequest<{
        pull: PullRecord;
        user: UserProfile;
      }>('/api/rip', {
        method: 'POST',
        body: JSON.stringify({
          groupId: selectedGroupId,
          storeSlug: activeStore?.slug,
          paymentSource,
          stripeSessionId,
        }),
      });

      setUser(res.user);
      setActivePull(res.pull);
      setPulls((prev) => [res.pull, ...prev]);
      return res.pull;
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
      return null;
    } finally {
      setRipping(false);
    }
  };

  const handleSellPull = async (pullId: string) => {
    if (!user) return;
    setResolvingAction(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ pull: PullRecord; user: UserProfile }>(
        `/api/pulls/${pullId}/sell`,
        { method: 'POST' }
      );
      setUser(res.user);
      setPulls((prev) => prev.map((p) => (p.id === pullId ? res.pull : p)));
      if (activePull?.id === pullId) setActivePull(null);
      setBanner({
        type: 'info',
        message: `Buyback complete: ${res.pull.card.name} credited ${formatUsd(res.pull.card.marketPriceCents)}. Next pack ready to swipe!`,
      });
      loadSetCatalog(selectedGroupId, activeStore?.slug);
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
    } finally {
      setResolvingAction(false);
    }
  };

  const handleKeepInVault = async (pullId: string) => {
    if (!user) return;
    setResolvingAction(true);
    try {
      const res = await apiRequest<{ pull: PullRecord }>(
        `/api/pulls/${pullId}/vault`,
        { method: 'POST' }
      );
      setPulls((prev) => prev.map((p) => (p.id === pullId ? res.pull : p)));
      if (activePull?.id === pullId) setActivePull(null);
      setBanner({
        type: 'info',
        message: `${res.pull.card.name} saved to My Vault. Next pack ready to swipe!`,
      });
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
    } finally {
      setResolvingAction(false);
    }
  };

  const handleClaimFreePlayWallet = async (pullId: string) => {
    if (!user) {
      setAuthModalTab('auth');
      setAuthModalOpen(true);
      return;
    }
    setResolvingAction(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ pull: PullRecord; user?: UserProfile }>(
        `/api/pulls/${pullId}/vault`,
        {
          method: 'POST',
          body: JSON.stringify({ paymentSource: 'wallet' }),
        }
      );
      if (res.user) setUser(res.user);
      setPulls((prev) =>
        prev.some((p) => p.id === pullId)
          ? prev.map((p) => (p.id === pullId ? res.pull : p))
          : [res.pull, ...prev]
      );
      setActivePull((prev) => (prev?.id === pullId ? res.pull : prev));
      setBanner({
        type: 'info',
        message: `Claimed ${res.pull.card.name}! Paid ${formatUsd(res.pull.claimPriceCents ?? res.pull.card.marketPriceCents)} from wallet — card is now in My Vault and ready to ship.`,
      });
      refreshRecentPulls(activeStore?.slug);
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
    } finally {
      setResolvingAction(false);
    }
  };

  const handleOpenClaimStripe = (pull: PullRecord) => {
    setClaimTargetPull(pull);
    setStripePurpose('free_play_claim');
    setStripeModalOpen(true);
  };

  const handleCompleteStripeClaim = async (stripeSessionId: string) => {
    if (!claimTargetPull) {
      throw new Error('No Free Play pull selected for this payment.');
    }
    const pullId = claimTargetPull.id;
    const res = await apiRequest<{
      pull: PullRecord;
      user?: UserProfile;
      pending?: boolean;
    }>(`/api/pulls/${pullId}/vault`, {
      method: 'POST',
      body: JSON.stringify({
        paymentSource: 'stripe',
        stripeSessionId,
      }),
    });
    if (res.user) setUser(res.user);
    setPulls((prev) =>
      prev.some((p) => p.id === pullId)
        ? prev.map((p) => (p.id === pullId ? res.pull : p))
        : [res.pull, ...prev]
    );
    setActivePull((prev) => (prev?.id === pullId ? res.pull : prev));
    setClaimTargetPull(null);
    setBanner({
      type: 'info',
      message:
        res.pending || res.pull.status === 'unclaimed'
          ? `Stripe payment received — your claim is finalizing and will appear in My Vault automatically.`
          : `Payment verified — ${res.pull.card.name} is claimed in your Vault and ready to ship!`,
    });
    refreshRecentPulls(activeStore?.slug);
  };

  const handleShipPull = async (pullId: string) => {
    if (!user) return;
    if (user.kycStatus !== 'verified') {
      setAuthModalTab('kyc');
      setAuthModalOpen(true);
      setBanner({
        type: 'error',
        message: 'Complete identity and address verification before shipping physical cards.',
      });
      return;
    }

    setResolvingAction(true);
    setBanner(null);
    try {
      const res = await apiRequest<{
        pull: PullRecord;
        shipment: ShipmentOrder;
        user: UserProfile;
      }>(`/api/pulls/${pullId}/ship`, { method: 'POST' });

      setUser(res.user);
      setPulls((prev) => prev.map((p) => (p.id === pullId ? res.pull : p)));
      setShipments((prev) => [res.shipment, ...prev]);
      if (activePull?.id === pullId) setActivePull(null);
      setInspectedLabel(res.shipment);
      setBanner({
        type: 'info',
        message: `Shipping label created for ${res.pull.card.name}. Next pack ready to swipe!`,
      });
      loadSetCatalog(selectedGroupId, activeStore?.slug);
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
    } finally {
      setResolvingAction(false);
    }
  };

  const handleWithdraw = async (
    amountCents: number,
    destinationLabel: string
  ): Promise<{ withdrawal: WithdrawalRequest; pending?: boolean }> => {
    if (!user) throw new Error('Sign in to withdraw funds.');
    const res = await apiRequest<{
      withdrawal: WithdrawalRequest;
      user: UserProfile;
      pending?: boolean;
    }>('/api/withdrawals', {
      method: 'POST',
      body: JSON.stringify({ amountCents, destinationLabel }),
    });
    setUser(res.user);
    setWithdrawals((prev) => [res.withdrawal, ...prev]);
    loadSetCatalog(selectedGroupId, activeStore?.slug);
    return { withdrawal: res.withdrawal, pending: res.pending };
  };

  const handleSaveAddress = async (address: ShippingAddress) => {
    if (!user) return;
    const res = await apiRequest<{ user: UserProfile }>('/api/me/address', {
      method: 'PUT',
      body: JSON.stringify(address),
    });
    setUser(res.user);
  };

  const handleMintTestCredit = async (amountCents: number) => {
    if (!user || !devMode) return;
    const res = await apiRequest<{ user: UserProfile; creditedCents: number }>(
      '/api/debug/test-credit',
      {
        method: 'POST',
        body: JSON.stringify({ amountCents }),
      }
    );
    setUser(res.user);
    loadSetCatalog(selectedGroupId, activeStore?.slug);
    setBanner({
      type: 'info',
      message: `Added ${formatUsd(res.creditedCents)} DEV test credit. Balance: ${formatUsd(res.user.balanceCents)}.`,
    });
  };

  const jumpToArenaSection = (elementId: string) => {
    setStoreTab('arena');
    window.setTimeout(() => {
      document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  if (!sessionReady) {
    return (
      <div className="min-h-screen bg-[#090C12] text-slate-100 flex items-center justify-center">
        <p role="status" className="text-sm text-slate-400">
          Loading your session…
        </p>
      </div>
    );
  }

  if (appView === 'terms' || appView === 'privacy' || appView === 'contact') {
    return <LegalPage kind={appView} onBack={() => navigateUrl('platform')} />;
  }

  // VIEW: Operator Admin Console
  if (appView === 'admin') {
    return (
      <>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-rose-600 focus:text-white focus:rounded"
        >
          Skip to content
        </a>
        <main id="main-content" className="max-w-7xl mx-auto px-4 sm:px-6 py-6 space-y-4">
          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => navigateUrl('platform')}
              className="text-xs text-slate-400 hover:text-slate-100"
            >
              ← Back to GrailRip
            </button>
            {merchantUser?.role === 'admin' && (
              <button
                type="button"
                onClick={handleSignOut}
                className="text-xs text-slate-400 hover:text-slate-100"
              >
                Sign out
              </button>
            )}
          </div>
          <AdminDashboard
            adminAuthenticated={merchantUser?.role === 'admin'}
            onAdminAuthenticated={async () => {
              const session = await apiRequest<SessionResponse>('/api/auth/session');
              setMerchantUser(
                session.merchant?.user || {
                  id: 'admin',
                  email: session.merchant?.email || 'admin@grailrip.io',
                  displayName: 'Operator',
                  role: 'admin',
                  balanceCents: 0,
                  kycStatus: 'verified',
                  createdAt: '',
                }
              );
            }}
            onAdminLogout={() => setMerchantUser(null)}
            onInspectLabel={setInspectedLabel}
            onSolvencyChanged={refreshPlatformDirectory}
            testCreditsEnabled={testCreditsEnabled}
          />
        </main>
        <ShippingLabelModal
          shipment={inspectedLabel}
          onClose={() => setInspectedLabel(null)}
        />
      </>
    );
  }

  // VIEW 1: SaaS Platform Marketing Home
  if (appView === 'platform') {
    return (
      <>
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-rose-600 focus:text-white focus:rounded"
        >
          Skip to content
        </a>
        <div id="main-content">
          <PlatformLanding
            plans={plans}
            stores={publicStores}
            merchantSignedIn={Boolean(merchantUser)}
            demoUser={user}
            onStartStore={handleStartStore}
            onOpenStudio={handleOpenStudio}
            onOpenStorefront={handleOpenStorefront}
            onOneClickSignIn={async () => {
              const res = await apiRequest<{ user: UserProfile }>('/api/auth/demo-collector', { method: 'POST' });
              await handleAuthenticated(res.user);
            }}
            onOpenAuth={() => { setAuthModalTab('auth'); setAuthModalOpen(true); }}
            onBanner={(type: 'error' | 'info', message: string) => setBanner({ type, message })}
            onUserUpdate={(u: UserProfile) => setUser(u)}
          />
        </div>
        <MerchantAuthModal
          isOpen={merchantAuthOpen}
          devMode={devMode}
          onClose={() => setMerchantAuthOpen(false)}
          onAuthenticated={(mUser) => {
            setMerchantUser(mUser);
            navigateUrl(mUser.role === 'admin' ? 'admin' : 'studio');
          }}
        />
      </>
    );
  }

  // VIEW 2: Merchant Studio Dashboard
  if (appView === 'studio') {
    if (!merchantUser) {
      return (
        <>
          <PlatformLanding
            plans={plans}
            stores={publicStores}
            merchantSignedIn={false}
            demoUser={user}
            onStartStore={handleStartStore}
            onOpenStudio={handleOpenStudio}
            onOpenStorefront={handleOpenStorefront}
            onOneClickSignIn={async () => {
              const res = await apiRequest<{ user: UserProfile }>('/api/auth/demo-collector', { method: 'POST' });
              await handleAuthenticated(res.user);
            }}
            onOpenAuth={() => { setAuthModalTab('auth'); setAuthModalOpen(true); }}
            onBanner={(type: 'error' | 'info', message: string) => setBanner({ type, message })}
            onUserUpdate={(u: UserProfile) => setUser(u)}
          />
          <MerchantAuthModal
            isOpen={true}
            devMode={devMode}
            onClose={() => navigateUrl('platform')}
            onAuthenticated={(mUser) => setMerchantUser(mUser)}
          />
        </>
      );
    }

    return (
      <MerchantStudio
        user={merchantUser}
        plans={plans}
        accentPresets={accentPresets}
        packArtworkPresets={packArtworkPresets}
        allSets={allSets}
        autoOpenCreatePlan={pendingCreatePlan}
        onClearAutoCreate={() => setPendingCreatePlan(null)}
        onOpenStorefront={handleOpenStorefront}
        onBackToPlatform={() => navigateUrl('platform')}
        onSignOut={handleSignOut}
        onStoresChanged={refreshPlatformDirectory}
      />
    );
  }

  // VIEW 3: Pure Public-Facing Branded Rip Storefront (Zero Admin/Merchant UI Exposed)
  const storeName = activeStore?.name || 'GrailRip';
  const storeAccent = activeStore?.accentColor || '#e11d48';
  const storePackPrice = activeStore?.packPriceCents || 100;
  const selectedSetName = sets.find((s) => s.groupId === selectedGroupId)?.name;

  return (
    <div className="min-h-screen bg-[#0d0a12] text-[#faf5ff] flex flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-4 focus:py-2 focus:bg-rose-600 focus:text-white focus:rounded"
      >
        Skip to content
      </a>

      {/* Public Consumer 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-[#0d0a12]/90 backdrop-blur-md border-b border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setStoreTab('arena')}
            className="font-display font-bold text-xl tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {storeName}
          </button>

          <nav aria-label="Storefront sections" className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              type="button"
              aria-current={storeTab === 'arena' ? 'page' : undefined}
              onClick={() => setStoreTab('arena')}
              style={storeTab === 'arena' ? { borderBottomColor: storeAccent } : undefined}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                storeTab === 'arena'
                  ? 'text-slate-50'
                  : 'border-transparent hover:text-slate-100'
              }`}
            >
              Rip Packs
            </button>
            <button
              type="button"
              aria-current={storeTab === 'vault' ? 'page' : undefined}
              onClick={() => setStoreTab('vault')}
              style={storeTab === 'vault' ? { borderBottomColor: storeAccent } : undefined}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                storeTab === 'vault'
                  ? 'text-slate-50'
                  : 'border-transparent hover:text-slate-100'
              }`}
            >
              My Vault
            </button>
            <button
              type="button"
              aria-current={storeTab === 'shipments' ? 'page' : undefined}
              onClick={() => setStoreTab('shipments')}
              style={storeTab === 'shipments' ? { borderBottomColor: storeAccent } : undefined}
              className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                storeTab === 'shipments'
                  ? 'text-slate-50'
                  : 'border-transparent hover:text-slate-100'
              }`}
            >
              Shipments
            </button>
            <button
              type="button"
              onClick={() => jumpToArenaSection('how-it-works')}
              className="py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 border-transparent hover:text-slate-100"
            >
              How It Works
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            {user ? (
              <button
                type="button"
                onClick={() => {
                  setStripePurpose('deposit');
                  setStripeModalOpen(true);
                }}
                className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <span className="font-mono font-semibold text-emerald-400">
                  {formatUsd(user.balanceCents)}
                </span>
                <span className="text-slate-400 mx-1.5">·</span>
                <span>Add Funds</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthModalTab('auth');
                  setAuthModalOpen(true);
                }}
                style={{ backgroundColor: storeAccent }}
                className="px-4 py-2 rounded-lg hover:opacity-95 text-xs font-semibold text-white transition-opacity whitespace-nowrap shrink-0"
              >
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Mobile Sub-nav */}
        <div className="md:hidden flex items-center justify-around border-t border-slate-800/80 px-2 py-2 text-xs font-medium text-slate-400">
          {(
            [
              ['arena', 'Rip Packs'],
              ['vault', 'My Vault'],
              ['shipments', 'Shipments'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-current={storeTab === key ? 'page' : undefined}
              onClick={() => setStoreTab(key)}
              className={`px-2 py-1 rounded whitespace-nowrap ${
                storeTab === key ? 'text-white bg-slate-800' : 'text-slate-400'
              }`}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => jumpToArenaSection('how-it-works')}
            className="px-2 py-1 rounded text-slate-400 whitespace-nowrap"
          >
            How It Works
          </button>
        </div>
      </header>

      {/* Main Content */}
      <main id="main-content" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div role="status" aria-live="polite">
          {banner && (
            <div
              className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-xs ${
                banner.type === 'error'
                  ? 'bg-rose-950/60 border-rose-800/80 text-rose-200'
                  : 'bg-emerald-950/50 border-emerald-800/70 text-emerald-200'
              }`}
            >
              <span>{banner.message}</span>
              <button
                type="button"
                onClick={() => setBanner(null)}
                className="text-slate-400 hover:text-white font-medium shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>

        {storeTab === 'arena' && (
          <RipArena
            sets={sets}
            selectedGroupId={selectedGroupId}
            onSelectSet={handleSelectSet}
            cards={cards}
            cardOdds={cardOdds}
            odds={odds}
            freePlayOdds={freePlayOdds}
            paidExpectedValueCents={paidExpectedValueCents}
            playMode={playMode}
            onPlayModeChange={handlePlayModeChange}
            onRipFreePlay={() => executeRip('free_play')}
            onClaimFreePlayWallet={(pullId) => {
              void handleClaimFreePlayWallet(pullId);
            }}
            onClaimFreePlayStripe={handleOpenClaimStripe}
            recentPulls={recentPulls}
            loadingSet={loadingSet}
            user={user}
            activePull={activePull}
            ripping={ripping}
            resolvingAction={resolvingAction}
            onRipFromWallet={() => executeRip('wallet')}
            onRipWithStripe={() => {
              setStripePurpose('single_rip');
              setStripeModalOpen(true);
            }}
            onSellPull={handleSellPull}
            onKeepInVault={handleKeepInVault}
            onShipPull={handleShipPull}
            onResetStage={() => setActivePull(null)}
            onOpenAuth={(tab = 'auth') => {
              setAuthModalTab(tab);
              setAuthModalOpen(true);
            }}
            testCreditsEnabled={testCreditsEnabled}
            onMintTestCredit={handleMintTestCredit}
            onCardRevealed={() => refreshRecentPulls(activeStore?.slug)}
            packPriceCents={storePackPrice}
            packArtworkUrl={activeStore?.packArtworkUrl}
            accentColor={storeAccent}
            storeTagline={activeStore?.tagline}
            heroBadge={activeStore?.heroBadge}
            supportEmail={activeStore?.supportEmail}
            customPages={(activeStore?.pages || []).map((p:any)=>({id:p.id, slug:p.slug, title:p.title, body:p.body}))}
          />
        )}

        {(storeTab === 'vault' || storeTab === 'shipments') && (
          <VaultAndShipments
            activeSection={storeTab}
            user={user}
            pulls={pulls}
            shipments={shipments}
            withdrawals={withdrawals}
            resolvingAction={resolvingAction}
            onOpenAuth={(tab = 'auth') => {
              setAuthModalTab(tab);
              setAuthModalOpen(true);
            }}
            onOpenDeposit={() => {
              setStripePurpose('deposit');
              setStripeModalOpen(true);
            }}
            onWithdraw={handleWithdraw}
            onRefreshProfile={() => refreshProfile()}
            onSellPull={handleSellPull}
            onShipPull={handleShipPull}
            onClaimFreePlayWallet={(pullId) => {
              void handleClaimFreePlayWallet(pullId);
            }}
            onClaimFreePlayStripe={handleOpenClaimStripe}
            onSaveAddress={handleSaveAddress}
            onInspectLabel={(s) => setInspectedLabel(s)}
            testCreditsEnabled={testCreditsEnabled}
            onMintTestCredit={handleMintTestCredit}
          />
        )}
      </main>

      {/* Quiet Collector Footer with Subtle Powered-by Platform Link */}
      <footer className="border-t border-slate-800/80 py-6 mt-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>{storeName} · Verified Trading Card Pack Marketplace</span>
          <div className="flex flex-wrap items-center gap-6">
            <span>Instant 100% Market Buyback</span>
            <span>$5.00 Minimum Withdrawal</span>
            <span>Insured Physical Delivery</span>
            <button
              type="button"
              onClick={() => navigateUrl('terms')}
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              Terms
            </button>
            <button
              type="button"
              onClick={() => navigateUrl('privacy')}
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              Privacy
            </button>
            <button
              type="button"
              onClick={() => navigateUrl('contact')}
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              Support
            </button>
            <button
              type="button"
              onClick={() => navigateUrl('platform')}
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              Powered by GrailRip
            </button>
            {user && (
              <button
                type="button"
                onClick={handleSignOut}
                className="text-slate-400 hover:text-slate-200"
              >
                Sign Out ({user.displayName})
              </button>
            )}
          </div>
        </div>
      </footer>

      {/* Modals */}
      <AuthModal
        isOpen={authModalOpen}
        initialTab={authModalTab}
        devMode={devMode}
        onClose={() => setAuthModalOpen(false)}
        user={user}
        onAuthenticated={handleAuthenticated}
        onUserUpdated={(updated) => setUser(updated)}
      />

      {user && (
        <StripeCheckoutModal
          isOpen={stripeModalOpen}
          onClose={() => {
            setStripeModalOpen(false);
            setClaimTargetPull(null);
          }}
          purpose={stripePurpose}
          groupId={
            stripePurpose === 'free_play_claim' && claimTargetPull
              ? claimTargetPull.groupId
              : selectedGroupId
          }
          setName={selectedSetName}
          storeSlug={activeStore?.slug}
          packPriceCents={storePackPrice}
          pullId={stripePurpose === 'free_play_claim' ? claimTargetPull?.id : undefined}
          claimAmountCents={
            claimTargetPull
              ? (claimTargetPull.claimPriceCents ?? claimTargetPull.card.marketPriceCents)
              : undefined
          }
          claimCardName={claimTargetPull?.card.name}
          onSuccessDeposit={(updatedUser) => {
            setUser(updatedUser);
            loadSetCatalog(selectedGroupId, activeStore?.slug);
            setBanner({
              type: 'info',
              message: `Wallet credited. Current balance: ${formatUsd(updatedUser.balanceCents)}.`,
            });
          }}
          onCompleteStripeRip={async (stripeSessionId) => {
            await executeRip('stripe', stripeSessionId);
          }}
          onCompleteStripeClaim={handleCompleteStripeClaim}
          testCreditsEnabled={testCreditsEnabled}
          onMintTestCredit={handleMintTestCredit}
        />
      )}

      <ShippingLabelModal
        shipment={inspectedLabel}
        onClose={() => setInspectedLabel(null)}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppShell />
    </ErrorBoundary>
  );
}
