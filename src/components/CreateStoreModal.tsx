import React, { useEffect, useState } from 'react';
import { Check, CreditCard, Lock, X } from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type {
  AccentPreset,
  MerchantStore,
  PackArtworkPreset,
  PlanTier,
  PokemonSet,
  SaaSPlanConfig,
  TcgGameId,
} from '../types/app';

interface CreateStoreModalProps {
  isOpen: boolean;
  onClose: () => void;
  plans: SaaSPlanConfig[];
  accentPresets: AccentPreset[];
  packArtworkPresets: PackArtworkPreset[];
  allSets: PokemonSet[];
  initialPlanTier?: PlanTier;
  onCreated: (store: MerchantStore) => void;
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export const CreateStoreModal: React.FC<CreateStoreModalProps> = ({
  isOpen,
  onClose,
  plans,
  accentPresets,
  packArtworkPresets,
  allSets,
  initialPlanTier = 'growth',
  onCreated,
}) => {
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [tagline, setTagline] = useState('');
  const [planTier, setPlanTier] = useState<PlanTier>(initialPlanTier);
  const [accentColor, setAccentColor] = useState(accentPresets[0]?.hex || '#e11d48');
  const [packArtworkUrl, setPackArtworkUrl] = useState(
    packArtworkPresets[0]?.url || '/assets/aistudio/rips_pack_cutout.png'
  );
  const [packPriceDollars, setPackPriceDollars] = useState('1.00');
  const [initialReserveDollars, setInitialReserveDollars] = useState('1000');
  const [enabledSetIds, setEnabledSetIds] = useState<number[]>([23237, 23213, 22937]);
  const [setGameFilter, setSetGameFilter] = useState<'all' | TcgGameId>('all');

  const [pendingSession, setPendingSession] = useState<{
    sessionId: string;
    planName: string;
    monthlyPriceCents: number;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      setPlanTier(initialPlanTier);
      const matched = plans.find((p) => p.id === initialPlanTier);
      if (matched) {
        setEnabledSetIds((prev) => prev.slice(0, matched.maxSetsPerStore));
      }
      setError(null);
      setPendingSession(null);
    }
  }, [isOpen, initialPlanTier, plans]);

  if (!isOpen) return null;

  const selectedPlan = plans.find((p) => p.id === planTier) || plans[0];

  const toggleSet = (groupId: number) => {
    setEnabledSetIds((prev) => {
      if (prev.includes(groupId)) {
        return prev.length > 1 ? prev.filter((id) => id !== groupId) : prev;
      }
      if (selectedPlan && prev.length >= selectedPlan.maxSetsPerStore) {
        return prev;
      }
      return [...prev, groupId];
    });
  };

  const launchStoreWithSession = async (sessionId: string) => {
    const isAffiliate = planTier === 'free';
    const packPriceCents = isAffiliate
      ? 100
      : Math.max(100, Math.min(5000, Math.round(Number(packPriceDollars || 1) * 100)));
    const initialReserveCents = isAffiliate
      ? 100000
      : Math.max(25000, Math.round(Number(initialReserveDollars || 1000) * 100));
    const maxSets = selectedPlan?.maxSetsPerStore || 2;

    const res = await apiRequest<{ store: MerchantStore }>('/api/merchant/stores', {
      method: 'POST',
      body: JSON.stringify({
        name: name.trim(),
        slug: slugify(slug || name),
        tagline: tagline.trim(),
        planTier,
        accentColor,
        packArtworkUrl,
        packPriceCents,
        initialReserveCents,
        enabledSetIds: enabledSetIds.slice(0, maxSets),
        subscriptionSessionId: sessionId,
      }),
    });

    setName('');
    setSlug('');
    setSlugEdited(false);
    setTagline('');
    setPendingSession(null);
    onCreated(res.store);
    onClose();
  };

  const handleStartSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanedSlug = slugify(slug || name);
    if (name.trim().length < 2) {
      setError('Enter a store name (at least 2 characters).');
      return;
    }
    if (cleanedSlug.length < 3) {
      setError('Store URL slug must be at least 3 characters.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        mode: 'live_stripe' | 'preview_checkout' | 'free_plan';
        sessionId: string;
        checkoutUrl?: string;
        plan: SaaSPlanConfig;
      }>('/api/merchant/subscription-checkout', {
        method: 'POST',
        body: JSON.stringify({
          planTier,
          storeName: name.trim(),
        }),
      });

      if (res.mode === 'free_plan') {
        await launchStoreWithSession(res.sessionId);
        return;
      }

      if (res.mode === 'live_stripe' && res.checkoutUrl) {
        const packPriceCents = Math.max(
          100,
          Math.min(5000, Math.round(Number(packPriceDollars || 1) * 100))
        );
        const initialReserveCents = Math.max(
          25000,
          Math.round(Number(initialReserveDollars || 1000) * 100)
        );
        try {
          sessionStorage.setItem(
            'gr_pending_subscription',
            JSON.stringify({
              intent: 'create_store',
              planTier,
              sessionId: res.sessionId,
              storePayload: {
                name: name.trim(),
                slug: slugify(slug || name),
                tagline: tagline.trim(),
                planTier,
                accentColor,
                packArtworkUrl,
                packPriceCents,
                initialReserveCents,
                enabledSetIds: enabledSetIds.slice(0, selectedPlan?.maxSetsPerStore || 2),
              },
            })
          );
        } catch {
          setError('Unable to save store setup for after payment. Please try again.');
          return;
        }
        window.location.assign(res.checkoutUrl);
        return;
      }

      setPendingSession({
        sessionId: res.sessionId,
        planName: res.plan.name,
        monthlyPriceCents: res.plan.monthlyPriceCents,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmAndLaunch = async () => {
    if (!pendingSession) return;
    setLoading(true);
    setError(null);
    try {
      await launchStoreWithSession(pendingSession.sessionId);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#111622] border border-slate-800 rounded-xl shadow-2xl overflow-hidden my-6">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div>
            <h3 className="font-display font-semibold text-base text-slate-100">
              Launch New Rip Storefront
            </h3>
            <p className="text-xs text-slate-400">
              Configure branding, pricing, and monthly subscription plan.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!pendingSession ? (
          <form onSubmit={handleStartSubscription} className="p-6 space-y-5 max-h-[80vh] overflow-y-auto">
            {/* Monthly Plan Selector */}
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-300">Monthly Plan</label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {plans.map((p) => {
                  const active = planTier === p.id;
                  const isFree = p.monthlyPriceCents === 0;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setPlanTier(p.id);
                        setEnabledSetIds((prev) => prev.slice(0, p.maxSetsPerStore));
                      }}
                      className={`text-left p-3.5 rounded-lg border transition-colors ${
                        active
                          ? 'bg-rose-950/35 border-rose-500 text-slate-50'
                          : 'bg-[#090C12] border-slate-800 text-slate-300 hover:border-slate-700'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-display font-semibold text-sm">{p.name}</span>
                        <span className="font-mono text-xs font-semibold tabular-nums">
                          {isFree
                            ? '$0/mo'
                            : `${formatUsd(p.monthlyPriceCents).replace('.00', '')}/mo`}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1">
                        {p.platformFeePct}% platform fee · {p.maxSetsPerStore} sets max
                      </p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Store Name</label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => {
                    const next = e.target.value;
                    setName(next);
                    if (!slugEdited) setSlug(slugify(next));
                  }}
                  placeholder="Apex Card Vault"
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">Store URL Slug</label>
                <div className="flex items-center rounded-lg bg-[#090C12] border border-slate-800 focus-within:border-rose-500 overflow-hidden">
                  <span className="pl-3 pr-1 text-xs font-mono text-slate-500 whitespace-nowrap">
                    /s/
                  </span>
                  <input
                    type="text"
                    required
                    value={slug}
                    onChange={(e) => {
                      setSlugEdited(true);
                      setSlug(slugify(e.target.value));
                    }}
                    placeholder="apex-vault"
                    className="w-full pr-3 py-2.5 bg-transparent text-sm font-mono text-slate-100 outline-none"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-medium text-slate-300">Storefront Tagline</label>
              <input
                type="text"
                value={tagline}
                onChange={(e) => setTagline(e.target.value)}
                placeholder="Verified packs with instant buyback and tracked shipping."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
              />
            </div>

            {planTier === 'free' && (
              <div className="bg-amber-950/30 border border-amber-500/40 rounded-lg p-3.5 text-xs text-amber-200 leading-relaxed">
                <strong>Hosted affiliate plan:</strong> GrailRip sets the $1.00 pack price, odds,
                and funded reserves. You earn 10% of every rip. Upgrade to Starter or higher to
                control pricing, margins, and liquidity.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Pack Price (USD){' '}
                  {planTier === 'free' && (
                    <span className="text-slate-500 font-normal">(platform-set)</span>
                  )}
                </label>
                <input
                  type="number"
                  min="1"
                  max="50"
                  step="0.50"
                  disabled={planTier === 'free'}
                  value={planTier === 'free' ? '1.00' : packPriceDollars}
                  onChange={(e) => setPackPriceDollars(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 disabled:opacity-50 text-sm font-mono text-slate-100 outline-none tabular-nums"
                />
              </div>

              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-slate-300">
                  Starting Reserve Pool (USD){' '}
                  {planTier === 'free' && (
                    <span className="text-slate-500 font-normal">(platform-funded)</span>
                  )}
                </label>
                <input
                  type="number"
                  min="250"
                  max="100000"
                  step="50"
                  disabled={planTier === 'free'}
                  value={planTier === 'free' ? '1000' : initialReserveDollars}
                  onChange={(e) => setInitialReserveDollars(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 disabled:opacity-50 text-sm font-mono text-slate-100 outline-none tabular-nums"
                />
              </div>
            </div>

            {/* Accent Color & Pack Art */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">Brand Accent</label>
                <div className="flex items-center gap-2">
                  {accentPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setAccentColor(preset.hex)}
                      title={preset.label}
                      className={`w-9 h-9 rounded-lg border-2 flex items-center justify-center transition-transform ${
                        accentColor === preset.hex ? 'border-white scale-105' : 'border-transparent'
                      }`}
                      style={{ backgroundColor: preset.hex }}
                    >
                      {accentColor === preset.hex && <Check className="w-4 h-4 text-white" />}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-medium text-slate-300">Pack Artwork</label>
                <div className="flex items-center gap-2">
                  {packArtworkPresets.map((art) => (
                    <button
                      key={art.id}
                      type="button"
                      onClick={() => setPackArtworkUrl(art.url)}
                      className={`flex-1 flex items-center gap-2 p-2 rounded-lg border text-left text-xs transition-colors ${
                        packArtworkUrl === art.url
                          ? 'border-rose-500 bg-rose-950/25 text-slate-100'
                          : 'border-slate-800 bg-[#090C12] text-slate-400 hover:border-slate-700'
                      }`}
                    >
                      <img
                        src={art.url}
                        alt={art.label}
                        className="w-6 h-10 object-contain shrink-0"
                        referrerPolicy="no-referrer"
                      />
                      <span className="truncate">{art.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {allSets.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-300">Enabled TCGplayer Sets</span>
                  <span className="text-slate-500 tabular-nums">
                    {enabledSetIds.length} / {selectedPlan?.maxSetsPerStore || 3} selected
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      ['all', 'All Games'],
                      ['pokemon', 'Pokémon'],
                      ['one-piece', 'One Piece'],
                      ['magic', 'Magic'],
                      ['yugioh', 'Yu-Gi-Oh!'],
                      ['lorcana', 'Lorcana'],
                    ] as const
                  ).map(([gid, label]) => (
                    <button
                      key={gid}
                      type="button"
                      onClick={() => setSetGameFilter(gid)}
                      className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                        setGameFilter === gid
                          ? 'bg-slate-200 border-slate-200 text-slate-950'
                          : 'bg-[#090C12] border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-40 overflow-y-auto pr-1">
                  {allSets
                    .filter((s) => setGameFilter === 'all' || s.game === setGameFilter)
                    .map((s) => {
                      const active = enabledSetIds.includes(s.groupId);
                      return (
                        <button
                          key={s.groupId}
                          type="button"
                          onClick={() => toggleSet(s.groupId)}
                          className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                            active
                              ? 'border-emerald-500/70 bg-emerald-950/30 text-emerald-100'
                              : 'border-slate-800 bg-[#090C12] text-slate-400 hover:border-slate-700'
                          }`}
                        >
                          <p className="text-xs truncate">{s.name}</p>
                          <p className="text-[10px] text-slate-500 truncate mt-0.5">
                            {s.gameLabel} · {s.abbreviation}
                          </p>
                        </button>
                      );
                    })}
                </div>
              </div>
            )}

            {error && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-800">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2.5 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={loading}
                className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2"
              >
                <Lock className="w-3.5 h-3.5" />
                {loading
                  ? selectedPlan?.monthlyPriceCents === 0
                    ? 'Launching storefront...'
                    : 'Creating checkout...'
                  : selectedPlan?.monthlyPriceCents === 0
                    ? 'Launch Free Affiliate Store ($0/mo · 10% earnings)'
                    : `Continue to Billing (${formatUsd(selectedPlan?.monthlyPriceCents || 4900)}/mo)`}
              </button>
            </div>
          </form>
        ) : (
          <div className="p-6 space-y-5">
            <div className="p-4 bg-[#090C12] border border-slate-800 rounded-lg space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <CreditCard className="w-4 h-4 text-emerald-400" />
                Confirm Monthly Subscription
              </div>
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Storefront</span>
                <span className="font-medium text-slate-100">
                  {name} (/s/{slugify(slug || name)})
                </span>
              </div>
              <div className="flex items-center justify-between text-xs text-slate-400">
                <span>Plan</span>
                <span className="font-mono font-semibold text-emerald-400 tabular-nums">
                  {pendingSession.planName} · {formatUsd(pendingSession.monthlyPriceCents)} / month
                </span>
              </div>
              <p className="text-xs text-slate-400 pt-2 border-t border-slate-800">
                Stripe Preview Billing is active. Add <code className="font-mono">STRIPE_SECRET_KEY</code>{' '}
                in Secrets to process live recurring charges.
              </p>
            </div>

            {error && (
              <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                {error}
              </div>
            )}

            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setPendingSession(null)}
                className="flex-1 py-2.5 px-4 rounded-lg border border-slate-700 text-xs font-medium text-slate-300 hover:text-white"
              >
                Back
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={handleConfirmAndLaunch}
                className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold"
              >
                {loading ? 'Launching storefront...' : 'Activate & Launch Store'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
