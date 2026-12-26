import React from 'react';
import { ArrowRight, ArrowUpRight, Check } from 'lucide-react';
import { formatUsd } from '../lib/api';
import type { PlanTier, PublicStoreSummary, SaaSPlanConfig } from '../types/app';

interface PlatformLandingProps {
  plans: SaaSPlanConfig[];
  stores: PublicStoreSummary[];
  merchantSignedIn: boolean;
  onStartStore: (planTier?: PlanTier) => void;
  onOpenStudio: () => void;
  onOpenStorefront: (slug: string) => void;
}

const CAPABILITIES = [
  {
    index: '01',
    title: 'White-label rip storefront',
    description:
      'Pick your brand name, accent color, pack price, custom foil artwork, and URL slug. Customers see your brand exclusively—no platform dashboard clutter on the storefront.',
    metric: 'Under 5 min',
    metricLabel: 'Average launch time',
    span: 'lg:col-span-7',
  },
  {
    index: '02',
    title: 'Automated solvency guard',
    description:
      'Every pull checks live cash reserves, unredeemed vault liability, and set revenue before drawing a card. High-value chases never trigger unfunded payouts.',
    metric: '100% funded',
    metricLabel: 'Every pull verified server-side',
    span: 'lg:col-span-5',
  },
  {
    index: '03',
    title: 'TCGplayer sourcing & shipping labels',
    description:
      'When a collector redeems a card physically, inventory is checked against live TCGplayer listings and a tracked carrier label is generated automatically.',
    metric: '3 carriers',
    metricLabel: 'USPS, UPS & FedEx labels',
    span: 'lg:col-span-5',
  },
  {
    index: '04',
    title: 'Stripe payments, buybacks & withdrawals',
    description:
      'Accept wallet deposits or direct single-pack charges through Stripe. Collectors can sell back instantly at live market value or withdraw balances starting at $5.00.',
    metric: '$5.00 min',
    metricLabel: 'Automated Stripe payouts',
    span: 'lg:col-span-7',
  },
];

export const PlatformLanding: React.FC<PlatformLandingProps> = ({
  plans,
  stores,
  merchantSignedIn,
  onStartStore,
  onOpenStudio,
  onOpenStorefront,
}) => {
  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="min-h-screen bg-[#090C12] text-slate-100 flex flex-col">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-40 bg-[#090C12]/90 backdrop-blur-md border-b border-slate-800/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              window.scrollTo({ top: 0, behavior: 'smooth' });
            }}
            className="font-display font-bold text-xl tracking-tight text-slate-50 whitespace-nowrap shrink-0"
          >
            GrailRip
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-400">
            <button
              type="button"
              onClick={() => scrollTo('capabilities')}
              className="py-1 hover:text-slate-100 border-b-2 border-transparent hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
            >
              Features
            </button>
            <button
              type="button"
              onClick={() => scrollTo('live-stores')}
              className="py-1 hover:text-slate-100 border-b-2 border-transparent hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
            >
              Live Stores
            </button>
            <button
              type="button"
              onClick={() => scrollTo('pricing')}
              className="py-1 hover:text-slate-100 border-b-2 border-transparent hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={() => onOpenStorefront(stores[0]?.slug || 'grailrip')}
              className="py-1 hover:text-slate-100 border-b-2 border-transparent hover:border-slate-600 transition-colors whitespace-nowrap shrink-0"
            >
              Demo Store
            </button>
          </nav>

          <div className="flex items-center shrink-0">
            <button
              type="button"
              onClick={() => (merchantSignedIn ? onOpenStudio() : onStartStore('growth'))}
              className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0"
            >
              {merchantSignedIn ? 'Open Studio' : 'Start your store'}
            </button>
          </div>
        </div>
      </header>

      <main id="top" className="flex-1">
        {/* Hero Split */}
        <section className="max-w-7xl mx-auto px-4 sm:px-6 pt-16 pb-20 lg:pt-24 lg:pb-24">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-7 space-y-6">
              <p className="text-sm font-medium text-rose-400">
                Monthly software for trading card storefronts
              </p>
              <h1
                className="font-display font-bold text-slate-50 tracking-tight leading-[1.08]"
                style={{
                  fontSize: 'clamp(2.4rem, 4.4vw, 3.85rem)',
                  textWrap: 'balance',
                }}
              >
                Launch your own pack-rip storefront.
              </h1>
              <p className="text-base sm:text-lg text-slate-400 leading-relaxed max-w-xl">
                Build a branded digital pack store with interactive 3D holographic reveals,
                real-time TCGplayer market pricing, automated solvency reserves, and physical card
                fulfillment—all managed from one monthly subscription.
              </p>

              <div className="flex flex-wrap items-center gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => (merchantSignedIn ? onOpenStudio() : onStartStore('growth'))}
                  className="px-6 py-3 rounded-lg bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
                >
                  {merchantSignedIn ? 'Open merchant studio' : 'Start your store'}
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onOpenStorefront(stores[0]?.slug || 'grailrip')}
                  className="px-5 py-3 rounded-lg border border-slate-700 hover:border-slate-500 text-sm font-medium text-slate-200 hover:text-white transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  Preview live storefront
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 pt-4 text-xs text-slate-400">
                <span>Stripe billing built in</span>
                <span aria-hidden="true">·</span>
                <span>TCGplayer live catalog</span>
                <span aria-hidden="true">·</span>
                <span>Start free (10% commission)</span>
              </div>
            </div>

            <div className="lg:col-span-5 flex items-center justify-center relative">
              <div
                aria-hidden="true"
                className="absolute inset-0 rounded-full blur-3xl opacity-35 pointer-events-none"
                style={{
                  background:
                    'radial-gradient(circle at 50% 48%, rgba(225,29,72,0.52) 0%, rgba(79,70,229,0.22) 48%, transparent 72%)',
                }}
              />
              <div className="relative pack-idle-float w-[250px] sm:w-[278px] aspect-[560/998] pack-silhouette-shadow">
                <img
                  src="/assets/aistudio/rips_pack_cutout.png"
                  alt="Interactive holographic mystery booster pack"
                  className="w-full h-full object-contain select-none"
                  draggable={false}
                />
              </div>
            </div>
          </div>

          {/* 4-Column Full-Width Outcome Strip */}
          <div className="mt-16 pt-10 border-t border-slate-800/80 grid grid-cols-2 lg:grid-cols-4 gap-8">
            <div>
              <p className="font-mono font-bold text-2xl sm:text-3xl text-slate-50 tabular-nums">
                {stores.length}
              </p>
              <p className="text-xs text-slate-400 mt-1">Active storefronts in directory</p>
            </div>
            <div>
              <p className="font-mono font-bold text-2xl sm:text-3xl text-slate-50 tabular-nums">
                $0/mo
              </p>
              <p className="text-xs text-slate-400 mt-1">Start free · 10% commission per rip</p>
            </div>
            <div>
              <p className="font-mono font-bold text-2xl sm:text-3xl text-slate-50 tabular-nums">
                0.75%
              </p>
              <p className="text-xs text-slate-400 mt-1">Lowest rip fee on Scale plan</p>
            </div>
            <div>
              <p className="font-mono font-bold text-2xl sm:text-3xl text-slate-50 tabular-nums">
                $5.00
              </p>
              <p className="text-xs text-slate-400 mt-1">Minimum collector cash withdrawal</p>
            </div>
          </div>
        </section>

        {/* Asymmetric Capabilities Bento */}
        <section id="capabilities" className="border-t border-slate-800/80 bg-[#0D111A]/60 py-20">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-3">
              <p className="text-sm font-medium text-rose-400">How the platform works</p>
              <h2
                className="font-display font-bold text-3xl sm:text-4xl text-slate-50 tracking-tight"
                style={{ textWrap: 'balance' }}
              >
                Everything needed to operate a profitable rip brand.
              </h2>
              <p className="text-sm sm:text-base text-slate-400 leading-relaxed">
                Skip months of building card APIs, payout math, and shipping pipelines. Configure
                your store settings once and keep full control over pricing and branding.
              </p>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {CAPABILITIES.map((cap) => (
                <div
                  key={cap.index}
                  className={`${cap.span} bg-[#111622] border border-slate-800 rounded-xl p-7 flex flex-col justify-between gap-8`}
                >
                  <div className="space-y-3">
                    <p className="font-mono text-xs text-slate-500 tabular-nums">
                      {cap.index}. Capability
                    </p>
                    <h3 className="font-display font-semibold text-xl text-slate-50">
                      {cap.title}
                    </h3>
                    <p className="text-sm text-slate-400 leading-relaxed max-w-xl">
                      {cap.description}
                    </p>
                  </div>
                  <div className="pt-5 border-t border-slate-800/80 flex items-baseline justify-between gap-4">
                    <span className="font-mono font-bold text-lg text-slate-100 tabular-nums">
                      {cap.metric}
                    </span>
                    <span className="text-xs text-slate-500">{cap.metricLabel}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Live Stores Directory */}
        <section id="live-stores" className="py-20 border-t border-slate-800/80">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-2 max-w-xl">
                <p className="text-sm font-medium text-rose-400">Live storefronts</p>
                <h2 className="font-display font-bold text-3xl text-slate-50 tracking-tight">
                  Browse active stores running on GrailRip.
                </h2>
                <p className="text-sm text-slate-400">
                  Each storefront has its own pack price, brand theme, enabled TCGplayer sets, and
                  isolated payout reserve.
                </p>
              </div>
              <button
                type="button"
                onClick={() => (merchantSignedIn ? onOpenStudio() : onStartStore('starter'))}
                className="text-sm font-medium text-rose-400 hover:text-rose-300 transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                Add your store
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {stores.length === 0 ? (
              <div className="bg-[#111622] border border-slate-800 rounded-xl p-10 text-center space-y-3">
                <p className="text-sm text-slate-300">No storefronts are currently listed.</p>
                <button
                  type="button"
                  onClick={() => onStartStore('starter')}
                  className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white"
                >
                  Launch first store
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {stores.map((store) => (
                  <button
                    key={store.id}
                    type="button"
                    onClick={() => onOpenStorefront(store.slug)}
                    className="group text-left bg-[#111622] border border-slate-800 hover:border-slate-600 rounded-xl p-6 flex flex-col justify-between gap-6 transition-colors"
                  >
                    <div className="space-y-4">
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <h3 className="font-display font-bold text-lg text-slate-50 truncate">
                            {store.name}
                          </h3>
                          <p className="font-mono text-xs text-slate-500 truncate mt-0.5">
                            /?store={store.slug}
                          </p>
                        </div>
                        <div className="w-12 h-20 shrink-0 flex items-center justify-center">
                          <img
                            src={store.packArtworkUrl}
                            alt={`${store.name} pack`}
                            className="w-full h-full object-contain group-hover:scale-105 transition-transform"
                            referrerPolicy="no-referrer"
                          />
                        </div>
                      </div>
                      <p className="text-xs text-slate-400 leading-relaxed line-clamp-2">
                        {store.tagline}
                      </p>
                    </div>

                    <div className="pt-4 border-t border-slate-800/80 flex items-center justify-between text-xs">
                      <div className="text-slate-300 tabular-nums">
                        <span className="font-mono font-semibold text-slate-100">
                          {formatUsd(store.packPriceCents)}
                        </span>{' '}
                        pack · {store.enabledSetIds.length} sets ·{' '}
                        {store.totalRips.toLocaleString()} rips
                      </div>
                      <span
                        className="font-medium flex items-center gap-1 whitespace-nowrap shrink-0"
                        style={{ color: store.accentColor }}
                      >
                        Visit
                        <ArrowUpRight className="w-3.5 h-3.5" />
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>

        {/* Monthly Pricing Tiers */}
        <section id="pricing" className="py-20 border-t border-slate-800/80 bg-[#0D111A]/60">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-3">
              <p className="text-sm font-medium text-rose-400">Monthly pricing</p>
              <h2
                className="font-display font-bold text-3xl sm:text-4xl text-slate-50 tracking-tight"
                style={{ textWrap: 'balance' }}
              >
                Simple monthly plans built for every stage.
              </h2>
              <p className="text-sm sm:text-base text-slate-400">
                Start free with a 10% commission per rip, or upgrade to a monthly plan to lower
                your fee and unlock more sets and storefronts.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
              {plans.map((plan) => {
                const isFeatured = plan.id === 'growth';
                const isFree = plan.monthlyPriceCents === 0;
                return (
                  <div
                    key={plan.id}
                    className={`rounded-xl p-6 flex flex-col justify-between gap-7 border ${
                      isFeatured
                        ? 'bg-[#141A29] border-rose-500/70'
                        : 'bg-[#111622] border-slate-800'
                    }`}
                  >
                    <div className="space-y-5">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <h3 className="font-display font-bold text-xl text-slate-50">
                            {plan.name}
                          </h3>
                          {isFeatured && (
                            <span className="text-xs font-medium text-rose-400 whitespace-nowrap">
                              Most popular
                            </span>
                          )}
                          {isFree && (
                            <span className="text-xs font-medium text-emerald-400 whitespace-nowrap">
                              No monthly fee
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-slate-400">{plan.audience}</p>
                      </div>

                      <div className="flex items-baseline gap-1.5">
                        <span className="font-mono font-bold text-4xl text-slate-50 tabular-nums">
                          {isFree ? '$0' : formatUsd(plan.monthlyPriceCents).replace('.00', '')}
                        </span>
                        <span className="text-sm text-slate-400">
                          {isFree ? '/ month' : '/ month'}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-3 py-4 border-y border-slate-800/80 text-xs">
                        <div>
                          <p className="text-slate-500">Storefronts</p>
                          <p className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">
                            Up to {plan.maxStores}
                          </p>
                        </div>
                        <div>
                          <p className="text-slate-500">Commission</p>
                          <p className="font-mono font-semibold text-slate-100 mt-0.5 tabular-nums">
                            {plan.platformFeePct}% / rip
                          </p>
                        </div>
                      </div>

                      <ul className="space-y-3 text-sm text-slate-300">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2.5">
                            <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={() => onStartStore(plan.id)}
                      className={`w-full py-3 px-4 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap ${
                        isFeatured
                          ? 'bg-rose-600 hover:bg-rose-500 text-white'
                          : isFree
                            ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                            : 'bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100'
                      }`}
                    >
                      {isFree ? 'Start Free' : `Choose ${plan.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Quiet Footer */}
      <footer className="border-t border-slate-800/80 py-8">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <span>GrailRip · White-Label Pack Storefront Platform</span>
          <div className="flex flex-wrap items-center gap-6">
            <button
              type="button"
              onClick={() => scrollTo('capabilities')}
              className="hover:text-slate-300 transition-colors"
            >
              Features
            </button>
            <button
              type="button"
              onClick={() => scrollTo('pricing')}
              className="hover:text-slate-300 transition-colors"
            >
              Pricing
            </button>
            <button
              type="button"
              onClick={() => onOpenStorefront(stores[0]?.slug || 'grailrip')}
              className="hover:text-slate-300 transition-colors"
            >
              Demo Store
            </button>
            <button
              type="button"
              onClick={onOpenStudio}
              className="hover:text-slate-300 transition-colors"
            >
              Merchant Studio
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
};
