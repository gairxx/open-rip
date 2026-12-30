import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Search } from 'lucide-react';
import { formatPct, formatUsd } from '../lib/api';
import type {
  FreePlayOddsData,
  PokemonCard,
  PokemonSet,
  PublicPullHighlight,
  PullRecord,
  TcgGameId,
  TierOddsSummary,
  UserProfile,
} from '../types/app';
import { PackRipStage } from './PackRipStage';

interface RipArenaProps {
  sets: PokemonSet[];
  selectedGroupId: number;
  onSelectSet: (groupId: number) => void;
  cards: PokemonCard[];
  cardOdds: Record<number, number>;
  odds: TierOddsSummary[];
  freePlayOdds?: FreePlayOddsData | null;
  paidExpectedValueCents?: number;
  playMode: 'paid' | 'free';
  onPlayModeChange: (mode: 'paid' | 'free') => void;
  onRipFreePlay: () => Promise<PullRecord | null>;
  onClaimFreePlayWallet: (pullId: string) => void;
  onClaimFreePlayStripe: (pull: PullRecord) => void;
  recentPulls: PublicPullHighlight[];
  loadingSet: boolean;
  user: UserProfile | null;
  activePull: PullRecord | null;
  ripping: boolean;
  resolvingAction: boolean;
  onRipFromWallet: () => Promise<PullRecord | null>;
  onRipWithStripe: () => void;
  onSellPull: (pullId: string) => void;
  onKeepInVault: (pullId: string) => void;
  onShipPull: (pullId: string) => void;
  onResetStage: () => void;
  onOpenAuth: (tab?: 'auth' | 'kyc') => void;
  testCreditsEnabled: boolean;
  onMintTestCredit: (amountCents: number) => Promise<void>;
  onCardRevealed: () => void;
  packPriceCents?: number;
  packArtworkUrl?: string;
  accentColor?: string;
  storeTagline?: string;
  heroBadge?: string;
  supportEmail?: string;
  customPages?: Array<{ id: string; slug: string; title: string; body: string }>;
}

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const mins = Math.max(1, Math.floor(diffMs / 60000));
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

export const RipArena: React.FC<RipArenaProps> = ({
  sets,
  selectedGroupId,
  onSelectSet,
  cards,
  cardOdds,
  odds,
  freePlayOdds,
  paidExpectedValueCents = 0,
  playMode,
  onPlayModeChange,
  onRipFreePlay,
  onClaimFreePlayWallet,
  onClaimFreePlayStripe,
  recentPulls,
  loadingSet,
  user,
  activePull,
  ripping,
  resolvingAction,
  onRipFromWallet,
  onRipWithStripe,
  onSellPull,
  onKeepInVault,
  onShipPull,
  onResetStage,
  onOpenAuth,
  testCreditsEnabled,
  onMintTestCredit,
  onCardRevealed,
  packPriceCents = 100,
  packArtworkUrl,
  accentColor = '#e11d48',
  storeTagline,
  heroBadge,
  supportEmail,
  customPages,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [catalogFilter, setCatalogFilter] = useState<'all' | 'hits'>('all');
  const [selectedGame, setSelectedGame] = useState<'all' | TcgGameId>('all');
  const [mintingCredit, setMintingCredit] = useState(false);
  const [showPaidOddsOverlay, setShowPaidOddsOverlay] = useState(false);

  const availableGames = useMemo(() => {
    const map = new Map<TcgGameId, string>();
    for (const s of sets) {
      if (s.game && !map.has(s.game)) {
        map.set(s.game, s.gameLabel || s.game);
      }
    }
    return Array.from(map.entries()).map(([id, label]) => ({ id, label }));
  }, [sets]);

  const filteredSets = useMemo(() => {
    if (selectedGame === 'all') return sets;
    const match = sets.filter((s) => s.game === selectedGame);
    return match.length > 0 ? match : sets;
  }, [sets, selectedGame]);

  const currentSet = sets.find((s) => s.groupId === selectedGroupId) ?? sets[0];

  const handleSelectGame = (gameId: 'all' | TcgGameId) => {
    setSelectedGame(gameId);
    if (gameId === 'all') return;
    const firstForGame = sets.find((s) => s.game === gameId);
    if (firstForGame && firstForGame.groupId !== selectedGroupId && !activePull && !ripping) {
      onSelectSet(firstForGame.groupId);
    }
  };

  const singleGameLabel =
    availableGames.length === 1 ? availableGames[0].label : null;

  const topChaseCards = useMemo(() => {
    return cards
      .slice()
      .sort((a, b) => b.marketPriceCents - a.marketPriceCents)
      .slice(0, 4);
  }, [cards]);

  const isFreePlay = playMode === 'free';
  const displayingPaidOdds = !isFreePlay || showPaidOddsOverlay;
  const displayedCardOdds =
    isFreePlay && !showPaidOddsOverlay ? (freePlayOdds?.cardOdds ?? {}) : cardOdds;

  const activeTierOdds = useMemo(() => {
    const source =
      displayingPaidOdds || !freePlayOdds ? odds : freePlayOdds.odds;
    return source.filter((row) => row.eligibleCount > 0);
  }, [displayingPaidOdds, freePlayOdds, odds]);

  const filteredCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return cards.filter((c) => {
      if (q && !c.name.toLowerCase().includes(q) && !c.number.toLowerCase().includes(q)) {
        return false;
      }
      if (catalogFilter === 'hits') {
        return c.rarityTier === 'ultra' || c.rarityTier === 'secret' || c.rarityTier === 'grail';
      }
      return true;
    });
  }, [cards, searchQuery, catalogFilter]);

  const canAffordWalletRip = Boolean(user && user.balanceCents >= packPriceCents);
  const priceLabel = formatUsd(packPriceCents);

  const handleQuickTestCredit = async () => {
    setMintingCredit(true);
    try {
      await onMintTestCredit(2500);
    } finally {
      setMintingCredit(false);
    }
  };

  return (
    <div className="space-y-12">
      {/* Live Community Pulls Strip (Courtyard / Arena Club style) */}
      {recentPulls.length > 0 && (
        <section aria-label="Recent community pulls" className="space-y-2.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span className="font-medium text-slate-200">Recent Community Pulls</span>
            <span>TCGplayer Market Valuations</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {recentPulls.slice(0, 4).map((item) => (
              <div
                key={item.id}
                className="flex items-center gap-3 p-2.5 bg-[#111622] border border-slate-800/90 rounded-lg"
              >
                <div className="w-10 h-14 rounded bg-[#090C12] overflow-hidden shrink-0">
                  <img
                    src={item.imageUrl}
                    alt={item.cardName}
                    className="w-full h-full object-contain"
                    referrerPolicy="no-referrer"
                    loading="lazy"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-semibold text-slate-100 truncate">{item.cardName}</p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {item.collectorHandle} · {formatRelativeTime(item.createdAt)}
                  </p>
                  <p className="text-xs font-mono font-semibold text-emerald-400 mt-0.5 flex items-center gap-1.5">
                    <span>{formatUsd(item.marketPriceCents)}</span>
                    {item.pullKind === 'free_play' && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 font-sans text-[10px] font-medium">
                        Free Play
                      </span>
                    )}
                  </p>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main 2-Column Pack Selection & Interactive Rip Stage */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Column: Vending Set Selector, Top Chase Cards & Transparent Drop Rates */}
        <div className="lg:col-span-6 flex flex-col justify-between bg-[#111622] border border-slate-800/90 rounded-xl p-6 lg:p-8 space-y-6">
          {/* Paid Rips vs Free Play segmented toggle */}
          <div
            role="tablist"
            aria-label="Rip mode"
            className="grid grid-cols-2 gap-1.5 p-1.5 bg-[#090C12] border border-slate-800 rounded-xl"
          >
            <button
              type="button"
              role="tab"
              aria-selected={!isFreePlay}
              disabled={ripping || resolvingAction}
              onClick={() => {
                onPlayModeChange('paid');
                setShowPaidOddsOverlay(false);
              }}
              className={`py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
                !isFreePlay
                  ? 'bg-rose-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
              }`}
            >
              Paid Rips · {priceLabel}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isFreePlay}
              disabled={ripping || resolvingAction}
              onClick={() => {
                onPlayModeChange('free');
                setShowPaidOddsOverlay(false);
              }}
              className={`py-2.5 px-3 rounded-lg text-xs font-semibold transition-colors ${
                isFreePlay
                  ? 'bg-emerald-600 text-white shadow'
                  : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
              }`}
            >
              Free Play · $0.00 Boosted
            </button>
          </div>

          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
              {isFreePlay ? (
                <>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-semibold">
                    Free Play · Boosted Odds
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>$0.00 Rip Cost</span>
                  <span aria-hidden="true">·</span>
                  <span>Claim at Market Value</span>
                </>
              ) : (
                <>
                  <span>{heroBadge || 'TCGplayer Verified Pricing'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{priceLabel} Digital Pack</span>
                  <span aria-hidden="true">·</span>
                  <span>Instant Buyback or Ship</span>
                </>
              )}
            </div>

            <h1 className="font-display font-bold text-3xl sm:text-4xl text-slate-50 tracking-tight leading-tight text-balance">
              {isFreePlay ? (
                <>Rip {currentSet?.gameLabel || singleGameLabel || 'Trading Card'} Packs Free</>
              ) : (
                <>
                  Rip Authentic {singleGameLabel || 'Trading Card'} Packs for{' '}
                  {priceLabel.replace('.00', '')}
                </>
              )}
            </h1>

            <p className="text-sm sm:text-base text-slate-300 leading-relaxed max-w-xl">
              {isFreePlay ? (
                <>
                  Rip for $0 with genuinely value-boosted odds. Every pull is a real in-stock card
                  at its true TCGplayer market price — pay that locked price (wallet or card) to
                  claim it to your vault and ship it home. Free Play pulls have no instant buyback.
                </>
              ) : (
                <>
                  Pick a game and set, tear open a sealed pack under the display stage, and choose to
                  take an instant 100% market buyback, vault your card, or ship it physically to your
                  door.
                </>
              )}
            </p>
          </div>

          {/* Vending Machine Game & Set Selector */}
          <div className="space-y-3">
            {availableGames.length > 1 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={Boolean(activePull) || ripping}
                  onClick={() => handleSelectGame('all')}
                  className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                    selectedGame === 'all'
                      ? 'bg-slate-100 border-slate-100 text-slate-950'
                      : 'bg-[#090C12] border-slate-800 text-slate-400 hover:text-slate-100 hover:border-slate-700'
                  }`}
                >
                  All Games
                </button>
                {availableGames.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    disabled={Boolean(activePull) || ripping}
                    onClick={() => handleSelectGame(g.id)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                      selectedGame === g.id
                        ? 'bg-rose-600 border-rose-500 text-white'
                        : 'bg-[#090C12] border-slate-800 text-slate-400 hover:text-slate-100 hover:border-slate-700'
                    }`}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
            )}

            <div className="flex items-center justify-between">
              <label htmlFor="set-selector" className="text-xs font-medium text-slate-300">
                Select Pack Edition
              </label>
              {currentSet && (
                <span className="text-xs font-mono text-slate-400">
                  {currentSet.gameLabel ? `${currentSet.gameLabel} · ` : ''}
                  {currentSet.abbreviation} · {cards.length} cards
                </span>
              )}
            </div>

            {filteredSets.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {filteredSets.slice(0, 4).map((s) => {
                  const selected = s.groupId === selectedGroupId;
                  return (
                    <button
                      key={s.groupId}
                      type="button"
                      disabled={Boolean(activePull) || ripping}
                      onClick={() => onSelectSet(s.groupId)}
                      className={`px-3 py-2.5 rounded-lg border text-left transition-colors ${
                        selected
                          ? 'bg-rose-600/15 border-rose-500 text-slate-50'
                          : 'bg-[#090C12] border-slate-800 hover:border-slate-700 text-slate-300'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs font-semibold">
                        <span className="truncate">{s.name}</span>
                        <span
                          className={`font-mono shrink-0 ${
                            isFreePlay ? 'text-emerald-300' : 'text-emerald-400'
                          }`}
                        >
                          {isFreePlay ? 'FREE' : priceLabel.replace('.00', '')}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 truncate mt-0.5">
                        {s.gameLabel ? `${s.gameLabel} · ` : ''}
                        {s.abbreviation}
                      </p>
                    </button>
                  );
                })}
              </div>
            )}

            {filteredSets.length > 4 && (
              <select
                id="set-selector"
                value={selectedGroupId}
                disabled={Boolean(activePull) || ripping}
                onChange={(e) => onSelectSet(Number(e.target.value))}
                className="w-full px-4 py-2.5 bg-[#090C12] border border-slate-700/80 focus:border-rose-500 rounded-lg text-xs font-medium text-slate-100 outline-none transition-colors disabled:opacity-60"
              >
                {filteredSets.map((s) => (
                  <option key={s.groupId} value={s.groupId}>
                    {s.gameLabel ? `[${s.gameLabel}] ` : ''}
                    {s.name} ({s.abbreviation})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Top Chase Cards Showcase (Featured Hits in Pack) */}
          {topChaseCards.length > 0 && (
            <div className="space-y-2.5 border-t border-slate-800 pt-5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-200">Top Chase Cards in This Pack</span>
                <span className="text-slate-400">In Stock & Ready to Ship</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                {topChaseCards.map((card) => (
                  <div
                    key={card.productId}
                    className="bg-[#090C12] border border-slate-800/90 rounded-lg p-2 flex flex-col justify-between"
                  >
                    <div className="aspect-[3/4] rounded overflow-hidden bg-[#111622] mb-1.5">
                      <img
                        src={card.imageUrl}
                        alt={card.name}
                        className="w-full h-full object-contain"
                        referrerPolicy="no-referrer"
                        loading="lazy"
                      />
                    </div>
                    <p className="text-[11px] font-medium text-slate-100 truncate">{card.name}</p>
                    <div className="flex items-center justify-between text-[10px] font-mono mt-0.5">
                      <span className="text-emerald-400 font-semibold">
                        {formatUsd(card.marketPriceCents)}
                      </span>
                      <span
                        className="text-slate-400 truncate max-w-[72px]"
                        title={isFreePlay && !showPaidOddsOverlay ? 'Free Play boosted odds' : 'Paid pack odds'}
                      >
                        {(displayedCardOdds[card.productId] ?? 0) > 0
                          ? formatPct(displayedCardOdds[card.productId])
                          : `#${card.number}`}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Published Fair Drop Rates Table (Free Play showcase odds kept strictly separate) */}
          <div id="drop-rates" className="border-t border-slate-800 pt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-medium text-slate-200">
                {displayingPaidOdds
                  ? 'Paid Pack Drop Rates (Standard Odds)'
                  : 'Free Play Showcase Drop Rates (Boosted Odds)'}
              </span>
              {isFreePlay ? (
                <button
                  type="button"
                  onClick={() => setShowPaidOddsOverlay((v) => !v)}
                  className="px-2.5 py-1 rounded-md border border-slate-700 text-[11px] text-slate-300 hover:text-white hover:border-slate-500 transition-colors"
                >
                  {showPaidOddsOverlay ? 'Show Free Play Odds' : 'View Paid Pack Odds'}
                </button>
              ) : (
                <span className="text-slate-400">Verifiable Odds per {priceLabel} Rip</span>
              )}
            </div>
            {isFreePlay && !showPaidOddsOverlay && (
              <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] text-emerald-100/90 leading-relaxed space-y-1">
                <p>
                  <strong>Boosted odds, never fake prices:</strong> Free Play draws from the same
                  real in-stock cards with value-weighted probability, so chase cards appear more
                  often than in paid packs.
                </p>
                <p className="text-emerald-200/80">
                  Avg Free Play pull market value:{' '}
                  <strong>{formatUsd(freePlayOdds?.expectedValueCents ?? 0)}</strong> vs{' '}
                  {priceLabel} paid pack avg{' '}
                  <strong>{formatUsd(paidExpectedValueCents)}</strong>. Claim price is always the
                  card&apos;s locked market value.
                </p>
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800/80">
                    <th className="text-left py-2 font-medium">Rarity Tier</th>
                    <th className="text-right py-2 font-medium">Cards</th>
                    <th className="text-right py-2 font-medium">Top Hit Value</th>
                    <th className="text-right py-2 font-medium">Drop Rate</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/50">
                  {activeTierOdds.map((row) => (
                    <tr key={row.tier} className="text-slate-300">
                      <td className="py-2 font-medium">{row.label}</td>
                      <td className="py-2 text-right font-mono text-slate-400">
                        {row.eligibleCount}
                      </td>
                      <td className="py-2 text-right font-mono text-slate-300">
                        {formatUsd(row.maxPriceCents)}
                      </td>
                      <td className="py-2 text-right font-mono font-semibold text-slate-100">
                        {formatPct(row.probability)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Right Column: Interactive Swipe-to-Tear Pack, Canvas Particles & Reveal Stage */}
        <PackRipStage
          currentSet={currentSet}
          user={user}
          activePull={activePull}
          loadingSet={loadingSet}
          ripping={ripping}
          resolvingAction={resolvingAction}
          canAffordWalletRip={isFreePlay ? true : canAffordWalletRip}
          freePlayMode={isFreePlay}
          onRipFreePlay={onRipFreePlay}
          onClaimFreePlayWallet={onClaimFreePlayWallet}
          onClaimFreePlayStripe={onClaimFreePlayStripe}
          packPriceCents={isFreePlay ? 0 : packPriceCents}
          packArtworkUrl={packArtworkUrl}
          accentColor={accentColor}
          testCreditsEnabled={testCreditsEnabled}
          mintingCredit={mintingCredit}
          onOpenAuth={onOpenAuth}
          onRipFromWallet={onRipFromWallet}
          onRipWithStripe={onRipWithStripe}
          onMintTestCredit={handleQuickTestCredit}
          onSellPull={onSellPull}
          onKeepInVault={onKeepInVault}
          onShipPull={onShipPull}
          onResetStage={onResetStage}
          onCardRevealed={onCardRevealed}
        />
      </section>

      {/* How GrailRip Works (3-Step Phygital Loop) */}
      <section id="how-it-works" className="grid grid-cols-1 md:grid-cols-3 gap-5">
        <div className="bg-[#111622] border border-slate-800/90 rounded-xl p-6 space-y-2">
          <p className="font-mono text-xs text-rose-400 font-semibold">
            {isFreePlay ? '01. Rip Free ($0.00)' : `01. Select & Rip for ${priceLabel.replace('.00', '')}`}
          </p>
          <h3 className="font-display font-semibold text-base text-slate-100">
            {isFreePlay ? 'Unseal with Boosted Odds' : 'Buy a Sealed Digital Pack'}
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {isFreePlay
              ? 'Tear open a Free Play showcase pack at zero cost. Value-weighted draw odds boost chase frequency — published transparently above.'
              : 'Pick any supported TCGplayer game and set with transparent published odds, tear open the foil pack, and inspect your pull with real-time 3D holographic lighting.'}
          </p>
        </div>

        <div className="bg-[#111622] border border-slate-800/90 rounded-xl p-6 space-y-2">
          <p className="font-mono text-xs text-emerald-400 font-semibold">
            {isFreePlay ? '02. Claim at Market Value' : '02. Instant Buyback or Vault'}
          </p>
          <h3 className="font-display font-semibold text-base text-slate-100">
            {isFreePlay ? 'Own the Real Card' : 'Immediate Collector Liquidity'}
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            {isFreePlay
              ? 'Love your pull? Claim it by paying its locked TCGplayer market value via wallet balance or Stripe Checkout. Skip any pull you don’t want — you never paid a cent.'
              : 'Don’t want to keep a pull? Sell it back instantly at 100% of TCGplayer market value and withdraw any balance of $5.00 or more via Stripe.'}
          </p>
        </div>

        <div className="bg-[#111622] border border-slate-800/90 rounded-xl p-6 space-y-2">
          <p className="font-mono text-xs text-amber-400 font-semibold">
            03. Physical Fulfillment
          </p>
          <h3 className="font-display font-semibold text-base text-slate-100">
            Redeem Cards to Your Door
          </h3>
          <p className="text-xs text-slate-400 leading-relaxed">
            Verify your shipping address to redeem any card in your Vault. Cards are sourced from
            verified TCGplayer listings and shipped with tracking.
          </p>
        </div>
      </section>

      {/* Full Pack Card Pool */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="font-display font-semibold text-xl text-slate-100">
              {currentSet?.name || 'Set'} Pack Pool
            </h2>
            <p className="text-xs text-slate-400 mt-1">
              {storeTagline ? `${storeTagline} · ` : ''}Live TCGplayer market values and{' '}
              {displayingPaidOdds
                ? `paid pack (${priceLabel}) drop rates.`
                : 'Free Play boosted showcase odds (free rip; claim at market value).'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search card or number"
                className="pl-8 pr-3 py-2 bg-[#111622] border border-slate-800 focus:border-rose-500 rounded-lg text-xs text-slate-100 outline-none w-48"
              />
            </div>

            <div className="flex items-center gap-1 p-1 bg-[#111622] border border-slate-800 rounded-lg">
              {(['all', 'hits'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setCatalogFilter(tab)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    catalogFilter === tab
                      ? 'bg-slate-800 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  {tab === 'all' ? 'All Cards' : 'Chase Hits'}
                </button>
              ))}
            </div>
          </div>
        </div>

        {loadingSet ? (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {Array.from({ length: 10 }).map((_, idx) => (
              <div
                key={idx}
                className="h-72 bg-[#111622] border border-slate-800 rounded-xl animate-pulse"
              />
            ))}
          </div>
        ) : filteredCards.length === 0 ? (
          <div className="py-12 text-center bg-[#111622] border border-slate-800 rounded-xl">
            <p className="text-sm text-slate-300">No cards match the current filter.</p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setCatalogFilter('all');
              }}
              className="mt-3 px-4 py-2 text-xs font-medium text-rose-400 hover:underline"
            >
              Clear filters
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            {filteredCards.slice(0, 30).map((card) => {
              const dropChance = displayedCardOdds[card.productId] ?? 0;
              return (
                <div
                  key={card.productId}
                  className="bg-[#111622] border border-slate-800/90 hover:border-slate-700 rounded-xl p-3 flex flex-col justify-between transition-colors"
                >
                  <div className="relative aspect-[3/4] rounded-lg overflow-hidden bg-[#090C12] mb-3">
                    <img
                      src={card.imageUrl}
                      alt={card.name}
                      className="w-full h-full object-contain"
                      referrerPolicy="no-referrer"
                      loading="lazy"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-xs font-semibold text-slate-100 line-clamp-2 leading-snug">
                        {card.name}
                      </h3>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate max-w-[100px]">{card.rarityLabel}</span>
                      <span className="font-mono font-semibold text-emerald-400">
                        {formatUsd(card.marketPriceCents)}
                      </span>
                    </div>
                    <div className="pt-1.5 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-mono">
                        {dropChance > 0 ? (
                          <>
                            {displayingPaidOdds ? 'Odds: ' : 'Free odds: '}
                            <strong className="text-slate-200">{formatPct(dropChance)}</strong>
                          </>
                        ) : (
                          `#${card.number}`
                        )}
                      </span>
                      <a
                        href={card.tcgplayerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-slate-400 hover:text-slate-200 inline-flex items-center gap-0.5"
                      >
                        TCGplayer
                        <ArrowUpRight className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {customPages && customPages.length > 0 && (
        <section className="bg-[#111622] border border-slate-800/90 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <h2 className="font-display font-semibold text-lg text-slate-100">Store Info</h2>
              <p className="text-xs text-slate-400">Policies and pages from this storefront.</p>
            </div>
            {supportEmail && <a className="text-xs text-slate-300 hover:text-white underline" href={`mailto:${supportEmail}`}>Contact: {supportEmail}</a>}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {customPages.map((pg) => (
              <details key={pg.id || pg.slug} className="rounded-lg border border-slate-800 bg-[#0D111A] px-4 py-3">
                <summary className="text-sm font-medium text-slate-200 cursor-pointer">{pg.title}</summary>
                <p className="mt-2 text-xs text-slate-400 whitespace-pre-wrap leading-relaxed">{pg.body}</p>
              </details>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
