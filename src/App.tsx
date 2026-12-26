/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */
import { useCallback, useEffect, useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { MerchantAuthModal } from './components/MerchantAuthModal';
import { MerchantStudio } from './components/MerchantStudio';
import { PlatformLanding } from './components/PlatformLanding';
import { RipArena } from './components/RipArena';
import { ShippingLabelModal } from './components/ShippingLabelModal';
import { StripeCheckoutModal } from './components/StripeCheckoutModal';
import { VaultAndShipments } from './components/VaultAndShipments';
import { apiRequest, formatUsd } from './lib/api';
import type {
  AccentPreset,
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

type AppView = 'platform' | 'studio' | 'storefront';
type StoreTab = 'arena' | 'vault' | 'shipments';

function parseUrlState(): { view: AppView; storeSlug: string } {
  const params = new URLSearchParams(window.location.search);
  const storeSlug = (params.get('store') || '').trim().toLowerCase();
  if (storeSlug) {
    return { view: 'storefront', storeSlug };
  }
  if (params.get('view') === 'studio') {
    return { view: 'studio', storeSlug: '' };
  }
  return { view: 'platform', storeSlug: '' };
}

export default function App() {
  const initialUrl = parseUrlState();
  const [appView, setAppView] = useState<AppView>(initialUrl.view);
  const [activeStoreSlug, setActiveStoreSlug] = useState<string>(initialUrl.storeSlug);
  const [storeTab, setStoreTab] = useState<StoreTab>('arena');

  // SaaS platform metadata
  const [plans, setPlans] = useState<SaaSPlanConfig[]>([]);
  const [accentPresets, setAccentPresets] = useState<AccentPreset[]>([]);
  const [packArtworkPresets, setPackArtworkPresets] = useState<PackArtworkPreset[]>([]);
  const [publicStores, setPublicStores] = useState<PublicStoreSummary[]>([]);
  const [allSets, setAllSets] = useState<PokemonSet[]>([]);

  // Merchant Studio auth (in-memory Bearer token only)
  const [merchantToken, setMerchantToken] = useState<string | null>(null);
  const [merchantUser, setMerchantUser] = useState<UserProfile | null>(null);
  const [merchantAuthOpen, setMerchantAuthOpen] = useState(false);
  const [pendingCreatePlan, setPendingCreatePlan] = useState<PlanTier | null>(null);

  // Active Storefront state
  const [activeStore, setActiveStore] = useState<PublicStoreSummary | null>(null);
  const [collectorToken, setCollectorToken] = useState<string | null>(null);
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
  const [loadingSet, setLoadingSet] = useState<boolean>(true);

  // Rip stage state
  const [activePull, setActivePull] = useState<PullRecord | null>(null);
  const [ripping, setRipping] = useState<boolean>(false);
  const [resolvingAction, setResolvingAction] = useState<boolean>(false);

  // Modals & banners
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [authModalTab, setAuthModalTab] = useState<'auth' | 'kyc'>('auth');
  const [stripeModalOpen, setStripeModalOpen] = useState<boolean>(false);
  const [stripePurpose, setStripePurpose] = useState<'deposit' | 'single_rip'>('deposit');
  const [inspectedLabel, setInspectedLabel] = useState<ShipmentOrder | null>(null);
  const [banner, setBanner] = useState<{ type: 'error' | 'info'; message: string } | null>(null);
  const [testCreditsEnabled, setTestCreditsEnabled] = useState<boolean>(false);

  const navigateUrl = useCallback((view: AppView, storeSlug = '') => {
    const nextUrl =
      view === 'storefront' && storeSlug
        ? `/?store=${encodeURIComponent(storeSlug)}`
        : view === 'studio'
          ? '/?view=studio'
          : '/';
    if (window.location.pathname + window.location.search !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
    setAppView(view);
    setActiveStoreSlug(storeSlug);
    setBanner(null);
    window.scrollTo({ top: 0 });
  }, []);

  const refreshPlatformDirectory = useCallback(async () => {
    try {
      const [plansRes, storesRes, setsRes] = await Promise.all([
        apiRequest<{
          plans: SaaSPlanConfig[];
          accentPresets: AccentPreset[];
          packArtworkPresets: PackArtworkPreset[];
        }>('/api/plans'),
        apiRequest<{ stores: PublicStoreSummary[] }>('/api/stores'),
        apiRequest<{ sets: PokemonSet[] }>('/api/sets'),
      ]);
      setPlans(plansRes.plans);
      setAccentPresets(plansRes.accentPresets);
      setPackArtworkPresets(plansRes.packArtworkPresets);
      setPublicStores(storesRes.stores);
      setAllSets(setsRes.sets);
    } catch {
      // Quiet fallback
    }
  }, []);

  const refreshRecentPulls = useCallback(async (slug?: string) => {
    try {
      const target = slug ? `?storeSlug=${encodeURIComponent(slug)}` : '';
      const res = await apiRequest<{ pulls: PublicPullHighlight[] }>(`/api/recent-pulls${target}`);
      setRecentPulls(res.pulls || []);
    } catch {
      // Non-critical feed failure
    }
  }, []);

  const loadSetCatalog = useCallback(async (groupId: number, slug?: string) => {
    setLoadingSet(true);
    try {
      const qs = slug ? `?storeSlug=${encodeURIComponent(slug)}` : '';
      const data = await apiRequest<{
        set: PokemonSet;
        cards: PokemonCard[];
        cardOdds: Record<number, number>;
        odds: TierOddsSummary[];
      }>(`/api/sets/${groupId}/cards${qs}`);
      setCards(data.cards);
      setCardOdds(data.cardOdds || {});
      setOdds(data.odds);
    } catch (err) {
      setBanner({ type: 'error', message: (err as Error).message });
    } finally {
      setLoadingSet(false);
    }
  }, []);

  const loadStorefront = useCallback(
    async (slug: string) => {
      setActivePull(null);
      setStoreTab('arena');
      setLoadingSet(true);
      try {
        const res = await apiRequest<{ store: PublicStoreSummary; sets: PokemonSet[] }>(
          `/api/stores/${encodeURIComponent(slug)}`
        );
        setActiveStore(res.store);
        setSets(res.sets);
        refreshRecentPulls(res.store.slug);
        if (res.sets.length > 0) {
          const initialId =
            res.sets.find((s) => s.groupId === 23237)?.groupId ?? res.sets[0].groupId;
          setSelectedGroupId(initialId);
          await loadSetCatalog(initialId, res.store.slug);
        }
      } catch (err) {
        setBanner({ type: 'error', message: (err as Error).message });
        setLoadingSet(false);
      }
    },
    [loadSetCatalog, refreshRecentPulls]
  );

  const refreshProfile = useCallback(async (token: string) => {
    const data = await apiRequest<{
      user: UserProfile;
      pulls: PullRecord[];
      shipments: ShipmentOrder[];
      withdrawals: WithdrawalRequest[];
    }>('/api/me', {}, token);
    setUser(data.user);
    setPulls(data.pulls);
    setShipments(data.shipments);
    setWithdrawals(data.withdrawals);
  }, []);

  useEffect(() => {
    apiRequest<{ testCreditsEnabled?: boolean }>('/api/health')
      .then((h) => setTestCreditsEnabled(Boolean(h.testCreditsEnabled)))
      .catch(() => setTestCreditsEnabled(false));

    refreshPlatformDirectory();

    const onPopState = () => {
      const next = parseUrlState();
      setAppView(next.view);
      setActiveStoreSlug(next.storeSlug);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [refreshPlatformDirectory]);

  useEffect(() => {
    if (appView === 'storefront' && activeStoreSlug) {
      loadStorefront(activeStoreSlug);
    }
  }, [appView, activeStoreSlug, loadStorefront]);

  const handleOpenStorefront = (slug: string) => {
    navigateUrl('storefront', slug);
  };

  const handleStartStore = (planTier?: PlanTier) => {
    if (planTier) setPendingCreatePlan(planTier);
    if (merchantToken && merchantUser) {
      navigateUrl('studio');
    } else {
      setMerchantAuthOpen(true);
    }
  };

  const handleOpenStudio = () => {
    if (merchantToken && merchantUser) {
      navigateUrl('studio');
    } else {
      setMerchantAuthOpen(true);
    }
  };

  const handleSelectSet = (groupId: number) => {
    setSelectedGroupId(groupId);
    setActivePull(null);
    loadSetCatalog(groupId, activeStore?.slug);
  };

  const handleAuthenticated = async (token: string, loggedUser: UserProfile) => {
    setCollectorToken(token);
    setUser(loggedUser);
    setBanner(null);
    await refreshProfile(token);
  };

  const executeRip = async (
    paymentSource: 'wallet' | 'stripe',
    stripeSessionId?: string
  ): Promise<PullRecord | null> => {
    if (!collectorToken) {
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
      }>(
        '/api/rip',
        {
          method: 'POST',
          body: JSON.stringify({
            groupId: selectedGroupId,
            storeSlug: activeStore?.slug,
            paymentSource,
            stripeSessionId,
          }),
        },
        collectorToken
      );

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
    if (!collectorToken) return;
    setResolvingAction(true);
    setBanner(null);
    try {
      const res = await apiRequest<{ pull: PullRecord; user: UserProfile }>(
        `/api/pulls/${pullId}/sell`,
        { method: 'POST' },
        collectorToken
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
    if (!collectorToken) return;
    setResolvingAction(true);
    try {
      const res = await apiRequest<{ pull: PullRecord }>(
        `/api/pulls/${pullId}/vault`,
        { method: 'POST' },
        collectorToken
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

  const handleShipPull = async (pullId: string) => {
    if (!collectorToken || !user) return;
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
      }>(`/api/pulls/${pullId}/ship`, { method: 'POST' }, collectorToken);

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

  const handleWithdraw = async (amountCents: number, destinationLabel: string) => {
    if (!collectorToken) return;
    const res = await apiRequest<{ withdrawal: WithdrawalRequest; user: UserProfile }>(
      '/api/withdrawals',
      {
        method: 'POST',
        body: JSON.stringify({ amountCents, destinationLabel }),
      },
      collectorToken
    );
    setUser(res.user);
    setWithdrawals((prev) => [res.withdrawal, ...prev]);
    loadSetCatalog(selectedGroupId, activeStore?.slug);
  };

  const handleSaveAddress = async (address: ShippingAddress) => {
    if (!collectorToken) return;
    const res = await apiRequest<{ user: UserProfile }>(
      '/api/me/address',
      {
        method: 'PUT',
        body: JSON.stringify(address),
      },
      collectorToken
    );
    setUser(res.user);
  };

  const handleMintTestCredit = async (amountCents: number) => {
    if (!collectorToken) return;
    const res = await apiRequest<{ user: UserProfile; creditedCents: number }>(
      '/api/debug/test-credit',
      {
        method: 'POST',
        body: JSON.stringify({ amountCents }),
      },
      collectorToken
    );
    setUser(res.user);
    loadSetCatalog(selectedGroupId, activeStore?.slug);
    setBanner({
      type: 'info',
      message: `Added ${formatUsd(res.creditedCents)} test credit. Balance: ${formatUsd(res.user.balanceCents)}.`,
    });
  };

  const jumpToArenaSection = (elementId: string) => {
    setStoreTab('arena');
    window.setTimeout(() => {
      document.getElementById(elementId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  };

  // VIEW 1: SaaS Platform Marketing Home
  if (appView === 'platform') {
    return (
      <>
        <PlatformLanding
          plans={plans}
          stores={publicStores}
          merchantSignedIn={Boolean(merchantToken && merchantUser)}
          onStartStore={handleStartStore}
          onOpenStudio={handleOpenStudio}
          onOpenStorefront={handleOpenStorefront}
        />
        <MerchantAuthModal
          isOpen={merchantAuthOpen}
          onClose={() => setMerchantAuthOpen(false)}
          onAuthenticated={(token, mUser) => {
            setMerchantToken(token);
            setMerchantUser(mUser);
            navigateUrl('studio');
          }}
        />
      </>
    );
  }

  // VIEW 2: Merchant Studio Dashboard
  if (appView === 'studio') {
    if (!merchantToken || !merchantUser) {
      return (
        <>
          <PlatformLanding
            plans={plans}
            stores={publicStores}
            merchantSignedIn={false}
            onStartStore={handleStartStore}
            onOpenStudio={handleOpenStudio}
            onOpenStorefront={handleOpenStorefront}
          />
          <MerchantAuthModal
            isOpen={true}
            onClose={() => navigateUrl('platform')}
            onAuthenticated={(token, mUser) => {
              setMerchantToken(token);
              setMerchantUser(mUser);
            }}
          />
        </>
      );
    }

    return (
      <MerchantStudio
        token={merchantToken}
        user={merchantUser}
        plans={plans}
        accentPresets={accentPresets}
        packArtworkPresets={packArtworkPresets}
        allSets={allSets}
        autoOpenCreatePlan={pendingCreatePlan}
        onClearAutoCreate={() => setPendingCreatePlan(null)}
        onOpenStorefront={handleOpenStorefront}
        onBackToPlatform={() => navigateUrl('platform')}
        onSignOut={() => {
          setMerchantToken(null);
          setMerchantUser(null);
          navigateUrl('platform');
        }}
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
    <div className="min-h-screen bg-[#090C12] text-slate-100 flex flex-col">
      {/* Public Consumer 3-Zone Top Navigation Bar */}
      <header className="sticky top-0 z-40 bg-[#090C12]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setStoreTab('arena')}
            className="font-display font-bold text-xl tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {storeName}
          </button>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              type="button"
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
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-8 space-y-6">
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

        {storeTab === 'arena' && (
          <RipArena
            sets={sets}
            selectedGroupId={selectedGroupId}
            onSelectSet={handleSelectSet}
            cards={cards}
            cardOdds={cardOdds}
            odds={odds}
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
            onSellPull={handleSellPull}
            onShipPull={handleShipPull}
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
              onClick={() => navigateUrl('platform')}
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              Powered by GrailRip
            </button>
            {user && (
              <button
                type="button"
                onClick={() => {
                  setCollectorToken(null);
                  setUser(null);
                  setPulls([]);
                  setShipments([]);
                  setWithdrawals([]);
                }}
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
        onClose={() => setAuthModalOpen(false)}
        token={collectorToken}
        user={user}
        onAuthenticated={handleAuthenticated}
        onUserUpdated={(updated) => setUser(updated)}
      />

      {collectorToken && (
        <StripeCheckoutModal
          isOpen={stripeModalOpen}
          onClose={() => setStripeModalOpen(false)}
          token={collectorToken}
          purpose={stripePurpose}
          groupId={selectedGroupId}
          setName={selectedSetName}
          storeSlug={activeStore?.slug}
          packPriceCents={storePackPrice}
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
