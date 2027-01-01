import React, { useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronDown,
  Layers,
  Package,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { formatUsd } from '../lib/api';
import type { PlanTier, PublicStoreSummary, SaaSPlanConfig, UserProfile } from '../types/app';
import { HomeDemo } from './HomeDemo';

interface PlatformLandingProps {
  plans: SaaSPlanConfig[];
  stores: PublicStoreSummary[];
  merchantSignedIn: boolean;
  demoUser: UserProfile | null;
  onStartStore: (planTier?: PlanTier) => void;
  onOpenStudio: () => void;
  onOpenStorefront: (slug: string) => void;
  onOneClickSignIn: () => Promise<void>;
  onOpenAuth: () => void;
  onBanner: (type: 'error' | 'info', message: string) => void;
  onUserUpdate: (user: UserProfile) => void;
}

type PackTier = 'vault_core' | 'anime_chase' | 'mythic';

interface OddsProfile {
  evRange: string;
  topHit: string;
  buybackRate: string;
  floor: string;
}

interface BrandSkin {
  id: string;
  tier: PackTier;
  brand: string;
  tagline: string;
  category: string;
  packName: string;
  packStyle: string;
  price: string;
  minPull: string;
  maxPull: string;
  ripLabel: string;
  accent: string;
  foil: string;
  categories: string[];
  odds: OddsProfile;
}

const TIER_META: Record<PackTier, { label: string; note: string; badge: string }> = {
  vault_core: { label: 'Vault / Core', note: 'Everyday entry floor', badge: 'CORE TIER' },
  anime_chase: { label: 'Anime / Chase', note: 'High-demand chase ceiling', badge: 'CHASE TIER' },
  mythic: { label: 'Mythic', note: 'Premium grail ceiling', badge: 'MYTHIC TIER' },
};

const CATEGORY_FILTERS = [
  'All',
  'Pokémon TCG',
  'Anime / One Piece',
  'Retro Slabs',
  'Soccer / Event Drops',
  'Basketball',
  'Football',
] as const;

const BRAND_SKINS: BrandSkin[] = [
  {
    id: 'vault-core',
    tier: 'vault_core',
    brand: 'VAULT SPORTS',
    tagline: 'UNLOCK YOUR NEXT GREAT PULL',
    category: 'VAULT / CORE • EVERYDAY RIPS',
    packName: 'SUNDAY VAULT',
    packStyle: 'CORE PACK',
    price: '$10.00',
    minPull: '$2.00',
    maxPull: '$150+',
    ripLabel: 'RIP FOR $10',
    accent: '#a855f7',
    foil: 'linear-gradient(145deg, #120b1c 0%, #4c1d95 35%, #e9d5ff 52%, #581c87 70%, #0b0712 100%)',
    categories: ['Pokémon TCG', 'Basketball', 'Football'],
    odds: { evRange: '$7.80 – $9.40', topHit: '$150+ slab / chase', buybackRate: '90% instant credit', floor: '$2.00 floor' },
  },
  {
    id: 'anime-chase',
    tier: 'anime_chase',
    brand: 'NEON PULLS',
    tagline: 'CHASE SOMETHING RARE',
    category: 'ANIME / CHASE • ROTATING DEMAND',
    packName: 'NEON MYSTERY',
    packStyle: 'CHASE PACK',
    price: '$25.00',
    minPull: '$8.00',
    maxPull: '$500+',
    ripLabel: 'RIP FOR $25',
    accent: '#22d3ee',
    foil: 'linear-gradient(145deg, #07141b 0%, #0e4f63 36%, #ec4899 54%, #164e63 72%, #060d15 100%)',
    categories: ['Anime / One Piece', 'Pokémon TCG', 'Soccer / Event Drops'],
    odds: { evRange: '$19.50 – $23.75', topHit: '$500+ manga / alt art', buybackRate: '88% instant credit', floor: '$8.00 floor' },
  },
  {
    id: 'mythic-grail',
    tier: 'mythic',
    brand: 'ROYAL HOOPS',
    tagline: 'THE GOLD STANDARD',
    category: 'MYTHIC • PREMIUM GRAIL CEILING',
    packName: 'ROYAL HOOPS',
    packStyle: 'MYTHIC PACK',
    price: '$50.00',
    minPull: '$20.00',
    maxPull: '$1,500+',
    ripLabel: 'RIP FOR $50',
    accent: '#eab308',
    foil: 'linear-gradient(145deg, #14110b 0%, #3b2f13 35%, #f5d36a 52%, #1a150c 70%, #0b0906 100%)',
    categories: ['Retro Slabs', 'Basketball', 'Soccer / Event Drops'],
    odds: { evRange: '$39.00 – $47.00', topHit: '$1,500+ grail / PSA slab', buybackRate: '85% instant credit', floor: '$20.00 floor' },
  },
];

const TICKER_ITEMS = [
  'PACKS',
  'ODDS',
  'INVENTORY',
  'CUSTOMERS',
  'PAYMENTS',
  'VAULT',
  'SHIPPING',
  'ANALYTICS',
];

const WITHOUT = [
  'Developers & engineering payroll',
  'Months or years of development',
  'Large upfront build costs',
  'Hosting & infrastructure',
  'Ongoing maintenance',
  'Security & compliance',
  'Pack & odds systems',
  'Admin software',
  'Customer accounts & vault',
];

const WITH = ['Your Brand', 'Your Domain', 'Your Packs', 'Your Customers', 'Your Business'];

const CAPABILITIES = [
  {
    title: 'Pack Management',
    body: 'Create and manage digital packs across categories, games, and price points.',
    icon: Package,
  },
  {
    title: 'Odds Engine',
    body: 'Configure pack structures, payout ceilings, and solvency-safe prize ranges.',
    icon: Layers,
  },
  {
    title: 'Card & Prize Catalog',
    body: 'Live TCGplayer-indexed card inventory priced from real market data.',
    icon: Sparkles,
  },
  {
    title: 'Customer Accounts',
    body: 'Balances, collections, KYC verification, and customer activity in one place.',
    icon: ShieldCheck,
  },
  {
    title: 'Vault',
    body: 'Collectors hold eligible pulls in a digital collection ready for buyback or shipping.',
    icon: Layers,
  },
  {
    title: 'Shipping',
    body: 'Fulfillment requests, TCGplayer procurement, and tracked carrier labels.',
    icon: Package,
  },
  {
    title: 'Payments',
    body: 'Stripe Checkout, subscriptions, instant buybacks, and automated payouts.',
    icon: ShieldCheck,
  },
  {
    title: 'Rewards',
    body: 'Promotions, referrals, and loyalty mechanics for repeat buyers.',
    icon: Sparkles,
  },
  {
    title: 'Analytics',
    body: 'Track pack volume, gross sales, margins, and revenue by month and set.',
    icon: Layers,
  },
  {
    title: 'Admin Dashboard',
    body: 'Control packs, odds, customers, payments, and fulfillment from one backend.',
    icon: ShieldCheck,
  },
];


const STEPS = [
  { n: '01', title: 'Sign up', body: 'Create your merchant account and pick a plan that matches your control needs.' },
  { n: '02', title: 'Brand', body: 'Set your store name, colors, foil pack art, tagline, and custom domain.' },
  { n: '03', title: 'Configure', body: 'Choose sets, pack pricing, payout ceilings, and enabled game categories.' },
  { n: '04', title: 'Launch', body: 'Share your live storefront. Stripe, solvency, and fulfillment run automatically.' },
];

const OPERATORS = [
  { title: 'Card Shops', body: 'Bring your existing customer base into your own digital ripping experience.' },
  { title: 'Breakers', body: 'Turn your audience into a storefront you control end to end.' },
  { title: 'Online Card Businesses', body: 'Add ripping alongside your existing collectibles and singles catalog.' },
  { title: 'Entrepreneurs', body: 'Launch a card platform without building the technology from scratch.' },
];

const FAQS = [
  {
    q: 'What is GrailRip?',
    a: 'GrailRip is white-label software for operating branded digital trading-card pack-ripping storefronts. We provide the ripping engine, odds and solvency controls, Stripe payments, customer vault, and fulfillment tools. Your customers see your brand, not a shared marketplace.',
  },
  {
    q: 'What is the difference between the Free affiliate tier and paid plans?',
    a: 'On the $0 hosted affiliate tier, GrailRip sets the $1.00 pack price, odds, and funded reserves; you keep 10% of every rip and get your own branded URL. Paid plans ($49–$399/mo) unlock pack pricing, EV margin control, liquidity management, custom domains, and up to 99.25% of each rip.',
  },
  {
    q: 'Can I use my own domain?',
    a: 'Yes. Growth and Scale plans include custom domain mapping with automatic per-store SEO metadata, canonical URLs, and Open Graph tags.',
  },
  {
    q: 'Can the storefront match my existing brand?',
    a: 'Yes. Configure your store name, accent color, pack foil artwork, tagline, enabled sets, and URL slug. The collector-facing storefront contains no merchant dashboard clutter.',
  },
  {
    q: 'How are odds and solvency handled?',
    a: 'Every pull is checked server-side against live cash reserves, unredeemed vault liability, and set revenue. Cards above the funded payout ceiling are gated so high-value chases never create unfunded liabilities.',
  },
  {
    q: 'Who handles payments and shipping?',
    a: 'Stripe powers checkout, subscriptions, buybacks, and collector payouts. Physical fulfillment checks live TCGplayer inventory, sources the card, and generates a tracked shipping label automatically.',
  },
  {
    q: 'How long does it take to launch?',
    a: 'Under five minutes. Sign up, configure your branding and sets, and share your live /s/your-brand URL.',
  },
];

function Eyebrow({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs font-semibold uppercase tracking-[0.22em] text-violet-400">{children}</p>
  );
}

function DisplayHeading({
  children,
  className = '',
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <h2
      className={`font-display font-extrabold uppercase tracking-tight text-white leading-[1.08] ${className}`}
      style={{ fontSize: 'clamp(1.6rem, 3.4vw, 2.9rem)' }}
    >
      {children}
    </h2>
  );
}

function PhoneMockup({
  skin,
  compact = false,
  showOdds = false,
}: {
  skin: BrandSkin;
  compact?: boolean;
  showOdds?: boolean;
}) {
  const tier = TIER_META[skin.tier];
  return (
    <div
      className={`wl-device rounded-[2.4rem] overflow-hidden mx-auto ${
        compact ? 'w-[248px] p-2.5' : 'w-[285px] p-3'
      }`}
    >
      <div
        className="rounded-[1.9rem] overflow-hidden border border-white/10"
        style={{ background: 'linear-gradient(180deg, #15101f 0%, #0d0a12 100%)' }}
      >
        {/* status bar */}
        <div className="flex items-center justify-between px-4 pt-2.5 pb-1.5 text-[9px] font-semibold text-white/75">
          <span>9:41</span>
          <div className="flex items-center gap-1">
            <span className="inline-block w-3 h-1.5 rounded-[2px] border border-white/50" />
            <span className="inline-block w-4 h-1.5 rounded-[2px] bg-white/60" />
          </div>
        </div>

        {/* brand header */}
        <div className="px-4 pt-2 pb-3 flex items-center justify-between border-b border-white/10">
          <div>
            <p className="font-display font-extrabold text-[11px] tracking-tight text-white">
              {skin.brand}
            </p>
            <p className="text-[7px] tracking-[0.18em] text-white/50 uppercase mt-0.5">
              {skin.tagline}
            </p>
          </div>
          <span
            className="text-[7px] font-bold uppercase px-2 py-1 rounded-full border"
            style={{ color: skin.accent, borderColor: `${skin.accent}55` }}
          >
            JOIN
          </span>
        </div>

        {/* category chips */}
        <div className="flex gap-1.5 px-4 py-2.5 overflow-x-auto no-scrollbar">
          {skin.categories.map((cat, i) => (
            <span
              key={cat}
              className="text-[8px] font-semibold px-2 py-1 rounded-full border whitespace-nowrap"
              style={i === 0 ? { color: skin.accent, borderColor: `${skin.accent}55`, backgroundColor: `${skin.accent}14` } : { borderColor: 'rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.7)' }}
            >
              {cat}
            </span>
          ))}
        </div>

        {/* pack stage */}
        <div className="px-4 pb-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[7px] font-semibold tracking-[0.16em] uppercase text-white/45">
              {skin.category}
            </p>
            <span className="text-[6px] font-bold tracking-[0.12em] uppercase px-1.5 py-0.5 rounded border"
              style={{ color: skin.accent, borderColor: `${skin.accent}55`, backgroundColor: `${skin.accent}12` }}>
              {tier.badge}
            </span>
          </div>
          <div className="relative mt-2 flex items-center justify-center py-4">
            <div
              aria-hidden="true"
              className="absolute inset-0 blur-2xl opacity-40 pointer-events-none"
              style={{ background: skin.accent }}
            />
            <div
              className="wl-device-pack relative w-[112px] h-[152px] rounded-lg border border-white/25 flex flex-col items-center justify-between py-3 px-2.5 text-center overflow-hidden"
              style={{ background: skin.foil }}
            >
              <div
                className="absolute inset-x-0 top-0 h-3 border-b border-white/25"
                style={{ background: 'linear-gradient(180deg, rgba(255,255,255,.35), transparent)' }}
              />
              <div className="mt-2">
                <p className="font-display font-black text-[10px] leading-tight text-white drop-shadow">
                  {skin.packName}
                </p>
                <p
                  className="text-[7px] font-bold tracking-[0.16em] uppercase mt-1"
                  style={{ color: skin.accent }}
                >
                  {skin.packStyle}
                </p>
              </div>
              <div className="w-full border-y border-white/20 py-1.5">
                <p className="font-display font-extrabold text-sm text-white">{skin.price}</p>
              </div>
              <div className="flex w-full justify-between text-[6px] text-white/80 uppercase">
                <span>MIN {skin.minPull}</span>
                <span>MAX {skin.maxPull}</span>
              </div>
            </div>
          </div>

          <div className="mt-1 flex gap-2">
            <button
              type="button"
              className="flex-1 text-[8px] font-bold uppercase tracking-wide py-2 rounded-md text-black"
              style={{ backgroundColor: skin.accent }}
              tabIndex={-1}
            >
              WHAT’S INSIDE?
            </button>
            <button
              type="button"
              className="flex-1 text-[8px] font-bold uppercase tracking-wide py-2 rounded-md text-white"
              style={{ backgroundColor: `${skin.accent}33`, border: `1px solid ${skin.accent}88` }}
              tabIndex={-1}
            >
              {skin.ripLabel}
            </button>
          </div>

          {showOdds && (
            <div className="mt-3 rounded-lg border border-white/10 bg-white/[0.03] p-2.5 space-y-1.5">
              <div className="flex items-center justify-between">
                <p className="text-[7px] font-bold uppercase tracking-[0.14em] text-white/55">Provably fair odds · pool-backed</p>
                <span className="text-[7px] font-mono text-emerald-300">{skin.odds.buybackRate}</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-[7px]">
                <div className="rounded bg-black/25 px-1.5 py-1">
                  <p className="text-white/40 uppercase">EV range</p>
                  <p className="text-white font-semibold mt-0.5">{skin.odds.evRange}</p>
                </div>
                <div className="rounded bg-black/25 px-1.5 py-1">
                  <p className="text-white/40 uppercase">Floor</p>
                  <p className="text-white font-semibold mt-0.5">{skin.odds.floor}</p>
                </div>
                <div className="rounded bg-black/25 px-1.5 py-1">
                  <p className="text-white/40 uppercase">Top hit</p>
                  <p className="font-semibold mt-0.5" style={{ color: skin.accent }}>{skin.odds.topHit}</p>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* bottom nav */}
        <div className="grid grid-cols-5 border-t border-white/10 py-2 text-[6px] text-white/45 text-center">
          {['Packs', 'Store', 'Vault', 'Rewards', 'Account'].map((item) => (
            <span key={item}>{item}</span>
          ))}
        </div>
      </div>
    </div>
  );
}

function FaqItem({ q, a }: { q: string; a: string }) {
  return (
    <details className="group wl-surface rounded-xl overflow-hidden">
      <summary className="list-none cursor-pointer flex items-center justify-between gap-4 px-5 py-4 text-sm sm:text-base font-semibold text-white marker:hidden">
        <span>{q}</span>
        <ChevronDown className="w-4 h-4 text-violet-400 shrink-0 transition-transform group-open:rotate-180" />
      </summary>
      <p className="px-5 pb-5 text-sm text-white/60 leading-relaxed max-w-3xl">{a}</p>
    </details>
  );
}

export const PlatformLanding: React.FC<PlatformLandingProps> = ({
  plans,
  stores,
  merchantSignedIn,
  demoUser,
  onStartStore,
  onOpenStudio,
  onOpenStorefront,
  onOneClickSignIn,
  onOpenAuth,
  onBanner,
  onUserUpdate,
}) => {
  const [heroBrand, setHeroBrand] = useState(BRAND_SKINS[0].id);
  const activeSkin = BRAND_SKINS.find((s) => s.id === heroBrand) || BRAND_SKINS[0];
  const freePlan = plans.find((p) => p.id === 'free');

  const scrollTo = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const launch = () => (merchantSignedIn ? onOpenStudio() : onStartStore('growth'));

  return (
    <div className="min-h-screen bg-[#0d0a12] text-[#faf5ff] overflow-x-hidden">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-white/10 bg-[#0d0a12]/85 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <a href="#top" className="font-display font-extrabold text-sm sm:text-base tracking-tight text-white shrink-0">
            GRAIL<span className="text-violet-400">RIP</span>
          </a>
          <nav className="hidden md:flex items-center gap-7 text-xs font-semibold text-white/65">
            <button type="button" onClick={() => scrollTo('identities')} className="hover:text-white transition-colors">Platform</button>
            <button type="button" onClick={() => scrollTo('features')} className="hover:text-white transition-colors">Features</button>
            <button type="button" onClick={() => scrollTo('how-it-works')} className="hover:text-white transition-colors">How It Works</button>
            <button type="button" onClick={() => scrollTo('pricing')} className="hover:text-white transition-colors">Pricing</button>
            <button type="button" onClick={() => scrollTo('faq')} className="hover:text-white transition-colors">FAQ</button>
          </nav>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <button
              type="button"
              onClick={onOpenStudio}
              className="text-xs font-semibold text-white/70 hover:text-white transition-colors px-2"
            >
              Log in
            </button>
            <button
              type="button"
              onClick={launch}
              className="wl-btn-primary rounded-full px-4 sm:px-5 py-2.5 text-xs font-bold text-white whitespace-nowrap"
            >
              Launch your platform
            </button>
          </div>
        </div>
      </header>

      <main id="top">
        {/* HERO */}
        <section className="relative pt-16 pb-20 sm:pt-24 sm:pb-28 overflow-hidden">
          <div aria-hidden="true" className="absolute inset-0 wl-glow pointer-events-none" />
          <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center relative">
            <div className="lg:col-span-7 space-y-7">
              <span className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full border border-violet-400/30 bg-violet-500/10 text-[11px] font-semibold uppercase tracking-[0.14em] text-violet-300">
                White-label ripping platform
              </span>
              <h1
                className="font-display font-black uppercase tracking-tight leading-[1.04] text-white"
                style={{ fontSize: 'clamp(2.1rem, 4.6vw, 4.1rem)' }}
              >
                YOUR RIPS.
                <br />
                YOUR BRAND.
                <br />
                <span className="wl-violet-text">OUR TECHNOLOGY.</span>
              </h1>
              <p className="text-base sm:text-lg text-white/65 leading-relaxed max-w-2xl">
                Launch your own fully branded digital card ripping platform without spending years
                developing the technology behind it. GrailRip gives card businesses the
                infrastructure to operate their own ripping experience while keeping their brand
                front and center.
              </p>
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={launch}
                  className="wl-btn-primary inline-flex items-center gap-2 rounded-full px-6 py-3.5 text-sm font-bold text-white"
                >
                  Launch your platform
                  <ArrowRight className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollTo('how-it-works')}
                  className="wl-btn-ghost inline-flex items-center gap-2 rounded-full px-6 py-3.5 text-sm font-bold text-white"
                >
                  See how it works
                </button>
              </div>
              <p className="text-xs sm:text-sm text-white/45">
                Built for card shops • breakers • collectibles businesses • entrepreneurs
              </p>
            </div>

            <div className="lg:col-span-5 space-y-5">
              <div className="flex items-center justify-center gap-2 flex-wrap">
                {CATEGORY_FILTERS.map((cat) => (
                  <span
                    key={cat}
                    className={`px-2.5 py-1 rounded-full text-[9px] font-bold uppercase tracking-wide border ${
                      cat === 'All' || activeSkin.categories.includes(cat)
                        ? 'border-violet-400/40 bg-violet-500/10 text-violet-200'
                        : 'border-white/10 bg-white/[0.03] text-white/35'
                    }`}
                  >
                    {cat}
                  </span>
                ))}
              </div>
              <PhoneMockup skin={activeSkin} showOdds />
              <div className="text-center space-y-2">
                <p className="text-[10px] font-bold uppercase tracking-[0.18em]" style={{ color: activeSkin.accent }}>
                  {TIER_META[activeSkin.tier].label} · {TIER_META[activeSkin.tier].note}
                </p>
                <div className="flex items-center justify-center gap-2 flex-wrap">
                  {BRAND_SKINS.map((skin) => (
                    <button
                      key={skin.id}
                      type="button"
                      onClick={() => setHeroBrand(skin.id)}
                      className={`px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide border transition-colors ${
                        heroBrand === skin.id
                          ? 'bg-violet-500/25 border-violet-400 text-white'
                          : 'border-white/10 bg-white/5 text-white/50 hover:text-white'
                      }`}
                    >
                      {TIER_META[skin.tier].label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* TICKER */}
        <div className="border-y border-white/10 bg-white/[0.02] py-4 overflow-hidden select-none">
          <div className="wl-marquee-track items-center gap-10 font-display font-bold text-xs tracking-[0.25em] text-white/45">
            {[...TICKER_ITEMS, ...TICKER_ITEMS, ...TICKER_ITEMS, ...TICKER_ITEMS].map((item, i) => (
              <span key={`${item}-${i}`} className="flex items-center gap-10 whitespace-nowrap">
                {item}
                <span className="text-violet-400/70">✦</span>
              </span>
            ))}
          </div>
        </div>

        <HomeDemo
          user={demoUser}
          onOneClickSignIn={onOneClickSignIn}
          onOpenAuth={onOpenAuth}
          onBanner={onBanner}
          onUserUpdate={onUserUpdate}
        />

        {/* INFINITE IDENTITIES */}
        <section id="identities" className="py-20 sm:py-28">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-4">
              <Eyebrow>Built for your identity</Eyebrow>
              <DisplayHeading>
                ONE PLATFORM.
                <br />
                <span className="wl-chrome-text">INFINITE IDENTITIES.</span>
              </DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                One powerful ripping engine. Completely transformed around your business. Your
                brand. Your packs. Your pricing. Your odds. Your experience.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8 items-start">
              {BRAND_SKINS.map((skin) => (
                <div key={skin.id} className="space-y-4">
                  <PhoneMockup skin={skin} compact showOdds />
                  <div className="text-center space-y-1.5">
                    <p className="font-display font-bold text-xs tracking-[0.2em] text-white/70 uppercase">
                      {skin.brand}
                    </p>
                    <p className="text-[11px] font-semibold" style={{ color: skin.accent }}>
                      {TIER_META[skin.tier].label} · {skin.price} pack · {skin.minPull}–{skin.maxPull}
                    </p>
                    <p className="text-[11px] text-white/45">EV {skin.odds.evRange} · {skin.odds.buybackRate}</p>
                  </div>
                </div>
              ))}
            </div>
            <p className="text-center text-sm text-white/45">
              Fictional brands. Real possibilities. Every experience built on the same engine — with distinct price anchors and hit ceilings per tier.
            </p>
          </div>
        </section>

        {/* LIVE STORE DIRECTORY */}
        {stores.length > 0 && (
          <section className="py-14 border-y border-white/10 bg-white/[0.015]">
            <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div className="space-y-2">
                  <Eyebrow>Live on GrailRip</Eyebrow>
                  <DisplayHeading className="!text-2xl sm:!text-3xl">
                    REAL STORES RUNNING TODAY.
                  </DisplayHeading>
                </div>
                <button
                  type="button"
                  onClick={() => onOpenStorefront(stores[0].slug)}
                  className="text-xs font-bold text-violet-300 hover:text-violet-200 inline-flex items-center gap-1.5"
                >
                  Preview a live storefront
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                {stores.slice(0, 4).map((store, idx) => {
                  const demo = BRAND_SKINS[idx % BRAND_SKINS.length];
                  return (
                  <button
                    key={store.id}
                    type="button"
                    onClick={() => onOpenStorefront(store.slug)}
                    className="wl-surface rounded-xl p-5 text-left flex flex-col justify-between gap-4 hover:border-violet-400/50 transition-colors group"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-display font-bold text-sm text-white truncate">
                          {store.name}
                        </p>
                        <p className="text-[11px] font-mono text-white/40 mt-1 truncate">
                          /s/{store.slug}
                        </p>
                      </div>
                      <span className="inline-flex items-center gap-1.5 text-[10px] font-semibold text-emerald-300">
                        <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,.8)]" />
                        Live
                      </span>
                    </div>
                    <p className="text-xs text-white/55 line-clamp-2">{store.tagline}</p>
                    <div className="rounded-lg border border-white/10 bg-white/[0.03] p-3 space-y-1.5">
                      <div className="flex items-center justify-between text-[10px] text-white/45 uppercase tracking-wide">
                        <span>Provably fair odds</span>
                        <span className="text-emerald-300 normal-case tracking-normal">Pool-backed</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-white/60">EV range</span>
                        <span className="font-mono text-white/85">{demo.odds.evRange}</span>
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-white/60">Top hit / Buyback</span>
                        <span className="font-mono text-white/85">{demo.odds.buybackRate}</span>
                      </div>
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-semibold text-white/70 pt-2 border-t border-white/10">
                      <span>{formatUsd(store.packPriceCents)} / pack · Floor visible</span>
                      <span className="text-violet-300 group-hover:translate-x-0.5 transition-transform inline-flex items-center gap-1">
                        View odds <ArrowUpRight className="w-3 h-3" />
                      </span>
                    </div>
                  </button>
                );})}
              </div>
            </div>
          </section>
        )}

        {/* WITHOUT / WITH COMPARISON */}
        <section className="py-20 sm:py-28">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-3xl space-y-4">
              <Eyebrow>Why GrailRip</Eyebrow>
              <DisplayHeading>
                WE BUILT THE TECHNOLOGY.
                <br />
                <span className="wl-violet-text">YOU BUILD THE BRAND.</span>
              </DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                Building a complete ripping platform from scratch requires developers, databases,
                payment infrastructure, inventory systems, pricing systems, customer accounts,
                shipping workflows and an admin backend — then years of maintenance. GrailRip
                removes that barrier.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr] gap-6 items-stretch">
              <div className="wl-surface rounded-2xl p-6 sm:p-8">
                <p className="font-display font-bold text-xs uppercase tracking-[0.18em] text-white/50 mb-6">
                  Without GrailRip
                </p>
                <ul className="space-y-3.5">
                  {WITHOUT.map((item) => (
                    <li key={item} className="flex items-start gap-3 text-sm text-white/55">
                      <span className="text-rose-400/70 font-bold mt-0.5">−</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex items-center justify-center">
                <span className="font-display font-black text-sm text-violet-400 border border-violet-400/40 bg-violet-500/10 w-12 h-12 rounded-full flex items-center justify-center">
                  VS
                </span>
              </div>
              <div className="wl-surface rounded-2xl p-6 sm:p-8 border-violet-400/35 bg-violet-950/15">
                <p className="font-display font-bold text-xs uppercase tracking-[0.18em] text-violet-300 mb-6">
                  With GrailRip
                </p>
                <ul className="space-y-4">
                  {WITH.map((item) => (
                    <li key={item} className="flex items-center gap-3 font-display font-bold text-base sm:text-lg text-white">
                      <span className="w-6 h-6 rounded-full bg-violet-500/25 text-violet-300 flex items-center justify-center shrink-0">
                        <Check className="w-3.5 h-3.5" />
                      </span>
                      {item}
                    </li>
                  ))}
                </ul>
                <p className="mt-8 pt-5 border-t border-white/10 text-xs text-white/45">
                  Powered by GrailRip.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* EVERYTHING BEHIND THE RIP */}
        <section id="features" className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-4">
              <Eyebrow>The platform</Eyebrow>
              <DisplayHeading>EVERYTHING BEHIND THE RIP.</DisplayHeading>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
              {CAPABILITIES.map((cap) => {
                const Icon = cap.icon;
                return (
                  <div key={cap.title} className="wl-surface rounded-xl p-5 space-y-3 min-h-[168px]">
                    <div className="w-9 h-9 rounded-lg bg-violet-500/15 border border-violet-400/25 flex items-center justify-center">
                      <Icon className="w-4 h-4 text-violet-300" />
                    </div>
                    <h3 className="font-display font-bold text-sm text-white">{cap.title}</h3>
                    <p className="text-xs text-white/55 leading-relaxed">{cap.body}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SAME ENGINE / NOT A TEMPLATE */}
        <section className="py-20 sm:py-28">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-20">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
              <div className="lg:col-span-6 space-y-5">
                <Eyebrow>Built around your business</Eyebrow>
                <DisplayHeading>
                  SAME ENGINE.
                  <br />
                  <span className="wl-chrome-text">COMPLETELY DIFFERENT BUSINESS.</span>
                </DisplayHeading>
                <p className="text-base text-white/60 leading-relaxed">
                  The technology stays. <span className="text-white font-semibold">The identity is entirely yours.</span>{' '}
                  Not the same purple app with a new logo. A consumer experience shaped around your
                  company, down to the last detail.
                </p>
                <div className="flex flex-wrap gap-2 pt-2">
                  {['LOGO', 'COLORS', 'PACK DESIGN', 'PRICING', 'ODDS', 'CATEGORIES', 'LAYOUT', 'DOMAIN'].map((chip, i) => (
                    <React.Fragment key={chip}>
                      <span className="px-3 py-1.5 rounded-full border border-white/15 bg-white/[0.04] text-[10px] font-bold tracking-wider text-white/80">
                        {chip}
                      </span>
                      {i < 7 && <span className="text-violet-400/60 self-center text-xs">+</span>}
                    </React.Fragment>
                  ))}
                </div>
              </div>
              <div className="lg:col-span-6 flex justify-center">
                <PhoneMockup skin={BRAND_SKINS[0]} />
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
              <div className="lg:col-span-6 order-2 lg:order-1 flex justify-center">
                <div className="relative">
                  <PhoneMockup skin={BRAND_SKINS[2]} />
                  <div className="absolute -bottom-2 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-full border border-emerald-400/40 bg-[#0d0a12] text-[11px] font-mono font-bold text-emerald-300 whitespace-nowrap">
                    yourbrand.com <Check className="w-3 h-3 inline ml-1" />
                  </div>
                </div>
              </div>
              <div className="lg:col-span-6 order-1 lg:order-2 space-y-5">
                <Eyebrow>End-to-end customization</Eyebrow>
                <DisplayHeading>
                  NOT A TEMPLATE.
                  <br />
                  <span className="wl-violet-text">YOUR PLATFORM.</span>
                </DisplayHeading>
                <div className="flex flex-wrap gap-2">
                  {['YOUR LOGO', 'YOUR COLORS', 'YOUR PACKS', 'YOUR ODDS', 'YOUR PRICES'].map((chip) => (
                    <span
                      key={chip}
                      className="px-3 py-1.5 rounded-full border border-violet-400/30 bg-violet-500/10 text-[10px] font-bold tracking-wider text-violet-200"
                    >
                      {chip}
                    </span>
                  ))}
                </div>
                <p className="text-base text-white/60 leading-relaxed">
                  We provide the engine. You decide what customers see — your categories, your
                  rewards, your navigation, your domain, your customer experience.
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* RIP-TO-EXIT LOOP + THEME PRESETS */}
        <section className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-6 space-y-6">
              <Eyebrow>The rip-to-exit loop</Eyebrow>
              <DisplayHeading>
                RIP. REVEAL.
                <br />
                <span className="wl-violet-text">DECIDE FAST.</span>
              </DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                After every reveal, collectors get a clear split action: vault/ship the physical slab
                or take instant buyback credit. Fees and spread are visible up front so velocity stays
                high without confusing first-time buyers.
              </p>
              <div className="wl-surface rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-white/45">Post-rip decision</p>
                    <p className="font-display font-bold text-white mt-1">Charizard ex · PSA-ready pull</p>
                  </div>
                  <span className="font-mono text-sm text-white/80">$184.00 MV</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-violet-400/35 bg-violet-500/10 p-4 space-y-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-violet-200">Vault / Ship Slab</p>
                    <p className="text-sm text-white font-semibold">Keep the grail</p>
                    <p className="text-[11px] text-white/55 leading-relaxed">Hold in vault or request insured shipping. Fulfillment + label shown before confirm.</p>
                    <p className="text-[11px] font-mono text-white/60">Ship fee: $4.95 · No spread</p>
                  </div>
                  <div className="rounded-xl border border-emerald-400/35 bg-emerald-500/10 p-4 space-y-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-emerald-200">Instant Buyback Credit</p>
                    <p className="text-sm text-white font-semibold">Rip again now</p>
                    <p className="text-[11px] text-white/55 leading-relaxed">Convert to wallet credit instantly. Transparent spread keeps reserves solvent.</p>
                    <p className="text-[11px] font-mono text-emerald-200">You receive: $165.60 (10% spread)</p>
                  </div>
                </div>
                <p className="text-[11px] text-white/40">Operator-set buyback spread and shipping fees are shown before the collector confirms.</p>
              </div>
            </div>

            <div className="lg:col-span-6 space-y-6">
              <Eyebrow>White-label theme presets</Eyebrow>
              <DisplayHeading>
                YOUR TOKENS.
                <br />
                <span className="wl-chrome-text">LIVE PREVIEW.</span>
              </DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                Expose brand tokens on day one: accent foil, grading badge style, and currency/credit
                label. Operators see exactly how their storefront will feel before launch.
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {BRAND_SKINS.map((skin) => (
                  <div key={skin.id} className="wl-surface rounded-xl p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-display font-bold text-xs uppercase tracking-wide text-white">{skin.brand}</p>
                      <span className="text-[9px] font-bold px-2 py-1 rounded-full border" style={{ color: skin.accent, borderColor: `${skin.accent}55`, backgroundColor: `${skin.accent}12` }}>
                        {skin.tier === 'mythic' ? 'PSA 10 SLAB' : skin.tier === 'anime_chase' ? 'CGC / TAG' : 'RAW / VAULT'}
                      </span>
                    </div>
                    <div className="h-16 rounded-lg border border-white/15" style={{ background: skin.foil }} />
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-white/45">Accent foil</span>
                      <span className="font-mono" style={{ color: skin.accent }}>{skin.accent.toUpperCase()}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-white/45">Credit label</span>
                      <span className="font-mono text-white/80">{skin.tier === 'mythic' ? 'Grail Credits' : skin.tier === 'anime_chase' ? 'Pull Credits' : 'Vault Credits'}</span>
                    </div>
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-white/45">Currency / locale</span>
                      <span className="font-mono text-white/80">USD · $</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* PACK PALETTES */}
        <section className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-4">
              <Eyebrow>A signature in every wrapper</Eyebrow>
              <DisplayHeading>
                TIERED FOIL PACKS.
                <br />
                <span className="wl-chrome-text">CLEAR PRICE ANCHORS.</span>
              </DisplayHeading>
              <p className="text-base text-white/60">
                Distinct visual tiers signal entry floor and hit ceiling before a click — from Vault/Core
                to Anime/Chase to Mythic grails.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
              {BRAND_SKINS.map((skin) => (
                <div key={skin.id} className="space-y-3">
                  <div
                    className="wl-device-pack h-64 rounded-xl border border-white/20 flex flex-col items-center justify-between py-6 px-4 relative overflow-hidden"
                    style={{ background: skin.foil }}
                  >
                    <div className="absolute inset-x-0 top-0 h-4 border-b border-white/25 bg-white/10" />
                    <span className="text-[9px] font-bold tracking-[0.16em] uppercase px-2 py-1 rounded-full border border-white/25 bg-black/20 text-white/90">
                      {TIER_META[skin.tier].badge}
                    </span>
                    <p className="font-display font-black text-sm uppercase tracking-wider text-white text-center px-3 drop-shadow">
                      {skin.packName}
                    </p>
                    <div className="text-center space-y-1">
                      <p className="font-display font-black text-2xl text-white">{skin.price}</p>
                      <p className="text-[10px] tracking-wider text-white/75 uppercase">Floor {skin.minPull} · Ceiling {skin.maxPull}</p>
                    </div>
                  </div>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="font-display font-bold text-xs text-white">{TIER_META[skin.tier].label}</p>
                      <p className="text-[10px] tracking-wider text-white/45 uppercase mt-0.5">{TIER_META[skin.tier].note}</p>
                    </div>
                    <p className="text-[10px] font-mono text-white/55">EV {skin.odds.evRange}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* HOW IT WORKS */}
        <section id="how-it-works" className="py-20 sm:py-28">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-4">
              <Eyebrow>How it works</Eyebrow>
              <DisplayHeading>FROM SIGNUP TO LAUNCH.</DisplayHeading>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {STEPS.map((step) => (
                <div key={step.n} className="wl-surface rounded-xl p-6 space-y-4">
                  <span className="font-display font-black text-3xl text-violet-400/70">
                    {step.n}
                  </span>
                  <h3 className="font-display font-bold text-base text-white">{step.title}</h3>
                  <p className="text-sm text-white/55 leading-relaxed">{step.body}</p>
                </div>
              ))}
            </div>
            <p className="text-sm text-white/50">
              <span className="text-white font-semibold">You focus on growing the business.</span>{' '}
              We handle the technology behind it.
            </p>
          </div>
        </section>

        {/* PRICING */}
        <section id="pricing" className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-3xl space-y-4">
              <Eyebrow>Transparent pricing</Eyebrow>
              <DisplayHeading>
                FOUR WAYS TO
                <br />
                <span className="wl-violet-text">LAUNCH.</span>
              </DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                Start on a $0 hosted affiliate storefront and keep 10% of every rip, or pay a monthly
                subscription for full pricing, margin, and liquidity control with up to 99.25% of
                every sale. Every paid plan includes full branding, Stripe, solvency controls, and
                automated fulfillment.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
              {plans.map((plan) => {
                const isGrowth = plan.id === 'growth';
                const isFree = plan.id === 'free';
                return (
                  <div
                    key={plan.id}
                    className={`wl-surface rounded-2xl p-6 flex flex-col justify-between gap-7 ${
                      isGrowth ? 'border-violet-400/70 bg-violet-950/20' : ''
                    }`}
                  >
                    <div className="space-y-5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-display font-bold text-base text-white">{plan.name}</h3>
                        {isGrowth && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-violet-300">
                            Most popular
                          </span>
                        )}
                        {isFree && (
                          <span className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                            Affiliate tier
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-white/50">{plan.audience}</p>
                      <div>
                        <p className="font-display font-black text-3xl text-white tabular-nums">
                          {formatUsd(plan.monthlyPriceCents).replace('.00', '')}
                          <span className="text-xs font-medium text-white/45"> / month</span>
                        </p>
                      </div>
                      <div className="grid grid-cols-3 gap-2 py-4 border-y border-white/10 text-center text-xs">
                        <div>
                          <p className="text-white/45 text-[10px]">Platform fee</p>
                          <p className="font-mono font-bold text-white mt-1">{plan.platformFeePct}%</p>
                        </div>
                        <div>
                          <p className="text-white/45 text-[10px]">You keep</p>
                          <p className="font-mono font-bold text-violet-300 mt-1">
                            {(100 - plan.platformFeePct).toFixed(plan.platformFeePct % 1 ? 2 : 0)}%
                          </p>
                        </div>
                        <div>
                          <p className="text-white/45 text-[10px]">Stores</p>
                          <p className="font-mono font-bold text-white mt-1">{plan.maxStores}</p>
                        </div>
                      </div>
                      <ul className="space-y-2.5 text-xs text-white/65">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2">
                            <Check className="w-3.5 h-3.5 text-violet-400 shrink-0 mt-0.5" />
                            <span>{feat}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <button
                      type="button"
                      onClick={() => (merchantSignedIn ? onOpenStudio() : onStartStore(plan.id))}
                      className={`w-full py-3 rounded-full text-xs font-bold transition-colors ${
                        isGrowth
                          ? 'wl-btn-primary text-white'
                          : 'wl-btn-ghost text-white hover:border-violet-400/50'
                      }`}
                    >
                      {isFree ? 'Start free affiliate' : `Choose ${plan.name}`}
                    </button>
                  </div>
                );
              })}
            </div>
            <p className="text-xs text-white/40">
              {freePlan ? 'Free affiliate storefronts are platform-priced and platform-funded. ' : ''}
              Paid subscriptions renew monthly; platform fees apply per completed rip.
            </p>
          </div>
        </section>

        {/* REVENUE ALIGNMENT */}
        <section className="py-20 sm:py-28">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-6 space-y-5">
              <Eyebrow>Revenue alignment</Eyebrow>
              <DisplayHeading>WHEN YOU GROW, WE GROW.</DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                Choose the monthly fee and per-rip platform fee that fit your business. Every paid
                package includes the full platform. A higher subscription lowers your per-rip fee,
                so your margins improve as volume grows.
              </p>
            </div>
            <div className="lg:col-span-6 wl-surface rounded-2xl p-7 space-y-6">
              <div className="grid grid-cols-2 gap-4">
                <div className="p-5 rounded-xl bg-white/[0.03] border border-white/10">
                  <p className="font-display font-black text-2xl text-white">$0–$399</p>
                  <p className="text-xs text-white/45 mt-1">Monthly subscription</p>
                </div>
                <div className="p-5 rounded-xl bg-violet-500/10 border border-violet-400/30">
                  <p className="font-display font-black text-2xl text-violet-300">0.75%–4%</p>
                  <p className="text-xs text-white/55 mt-1">Paid plan platform fee</p>
                </div>
              </div>
              <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wider text-white/60">
                <span>YOUR BUSINESS ↑</span>
                <span className="text-violet-400">GRAILRIP ↑</span>
              </div>
              <p className="text-[11px] text-white/35">Illustrative only.</p>
            </div>
          </div>
        </section>

        {/* BUILT FOR OPERATORS */}
        <section className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-12">
            <div className="max-w-2xl space-y-4">
              <Eyebrow>Who it’s for</Eyebrow>
              <DisplayHeading>BUILT FOR OPERATORS.</DisplayHeading>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {OPERATORS.map((op) => (
                <div key={op.title} className="wl-surface rounded-xl p-6 space-y-3">
                  <h3 className="font-display font-bold text-base text-white">{op.title}</h3>
                  <p className="text-sm text-white/55 leading-relaxed">{op.body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* CONTROL EVERYTHING */}
        <section className="py-20 sm:py-28">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 grid grid-cols-1 lg:grid-cols-12 gap-10 items-center">
            <div className="lg:col-span-5 space-y-5">
              <Eyebrow>Admin</Eyebrow>
              <DisplayHeading>CONTROL EVERYTHING.</DisplayHeading>
              <p className="text-base text-white/60 leading-relaxed">
                One centralized backend to run packs, prizes, customers, payments, and fulfillment —
                with live solvency metrics, monthly revenue analytics, and KYC review.
              </p>
            </div>
            <div className="lg:col-span-7 wl-surface rounded-2xl overflow-hidden">
              <div className="flex items-center justify-between px-5 py-3 border-b border-white/10 text-[11px] font-bold uppercase tracking-wider text-white/50">
                <span>YOUR BRAND · Dashboard</span>
                <span className="text-violet-300">Last 30 days</span>
              </div>
              <div className="p-5 grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  ['Gross volume', '$44,080'],
                  ['Packs opened', '4,948'],
                  ['Active customers', '1,204'],
                  ['Pending shipments', '12'],
                ].map(([label, value]) => (
                  <div key={label} className="p-4 rounded-xl bg-white/[0.03] border border-white/10">
                    <p className="text-[10px] text-white/45">{label}</p>
                    <p className="font-display font-bold text-lg text-white mt-1">{value}</p>
                  </div>
                ))}
              </div>
              <div className="px-5 pb-5 flex flex-wrap gap-2">
                {['Overview', 'Packs & Odds', 'Financials', 'Transactions', 'Shipping', 'Users', 'Cards', 'Analytics', 'Settings'].map((tab, i) => (
                  <span
                    key={tab}
                    className={`px-3 py-1.5 rounded-lg text-[10px] font-semibold ${
                      i === 0
                        ? 'bg-violet-500/25 border border-violet-400/40 text-white'
                        : 'bg-white/[0.03] border border-white/10 text-white/50'
                    }`}
                  >
                    {tab}
                  </span>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* STOP BUILDING SOMEONE ELSE'S BRAND */}
        <section className="py-20 sm:py-28 border-y border-white/10 bg-white/[0.015]">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 text-center space-y-8">
            <Eyebrow>Own the relationship</Eyebrow>
            <DisplayHeading>STOP BUILDING SOMEONE ELSE’S BRAND.</DisplayHeading>
            <p className="text-base text-white/60 max-w-2xl mx-auto leading-relaxed">
              Businesses selling entirely through third-party platforms are building audiences on
              infrastructure they don’t control. GrailRip lets you create your own branded
              destination.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              {['YOUR DOMAIN', 'YOUR BRAND', 'YOUR PLATFORM', 'YOUR CUSTOMERS'].map((chip) => (
                <span
                  key={chip}
                  className="px-4 py-2 rounded-full border border-violet-400/30 bg-violet-500/10 text-[11px] font-bold tracking-wider text-violet-200"
                >
                  {chip}
                </span>
              ))}
            </div>
          </div>
        </section>

        {/* FAQ */}
        <section id="faq" className="py-20 sm:py-28">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-10">
            <div className="space-y-4">
              <Eyebrow>FAQ</Eyebrow>
              <DisplayHeading>QUESTIONS, ANSWERED.</DisplayHeading>
            </div>
            <div className="space-y-3">
              {FAQS.map((item) => (
                <FaqItem key={item.q} q={item.q} a={item.a} />
              ))}
            </div>
          </div>
        </section>

        {/* FINAL CTA */}
        <section className="relative py-24 sm:py-32 overflow-hidden border-t border-white/10">
          <div aria-hidden="true" className="absolute inset-0 wl-glow pointer-events-none" />
          <div className="max-w-4xl mx-auto px-4 sm:px-6 text-center space-y-7 relative">
            <DisplayHeading className="!text-3xl sm:!text-5xl">
              YOUR CARD BUSINESS DESERVES
              <br />
              <span className="wl-violet-text">ITS OWN PLATFORM.</span>
            </DisplayHeading>
            <p className="text-base text-white/60 max-w-xl mx-auto">
              Stop sending your customers somewhere else to rip. Build an experience around your
              brand.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={launch}
                className="wl-btn-primary inline-flex items-center gap-2 rounded-full px-7 py-3.5 text-sm font-bold text-white"
              >
                Launch your platform
                <ArrowRight className="w-4 h-4" />
              </button>
              {stores[0] && (
                <button
                  type="button"
                  onClick={() => onOpenStorefront(stores[0].slug)}
                  className="wl-btn-ghost inline-flex items-center gap-2 rounded-full px-7 py-3.5 text-sm font-bold text-white"
                >
                  View live example
                  <ArrowUpRight className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </section>
      </main>

      {/* Footer */}
      <footer className="border-t border-white/10 py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 space-y-10">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-8 text-xs">
            <div className="space-y-3">
              <p className="font-display font-extrabold text-sm text-white">
                GRAIL<span className="text-violet-400">RIP</span>
              </p>
              <p className="text-white/45">YOUR BRAND. OUR TECHNOLOGY.</p>
            </div>
            <div className="space-y-2.5">
              <p className="font-display font-bold text-white/80 uppercase tracking-wider">Platform</p>
              <button type="button" onClick={() => scrollTo('features')} className="block text-white/50 hover:text-white">Features</button>
              <button type="button" onClick={() => scrollTo('how-it-works')} className="block text-white/50 hover:text-white">How It Works</button>
              <button type="button" onClick={() => scrollTo('pricing')} className="block text-white/50 hover:text-white">Pricing</button>
            </div>
            <div className="space-y-2.5">
              <p className="font-display font-bold text-white/80 uppercase tracking-wider">Explore</p>
              {stores[0] && (
                <button type="button" onClick={() => onOpenStorefront(stores[0].slug)} className="block text-white/50 hover:text-white">
                  Live example store
                </button>
              )}
              <button type="button" onClick={onOpenStudio} className="block text-white/50 hover:text-white">
                Merchant Studio
              </button>
              <a href="/contact" className="block text-white/50 hover:text-white">Contact sales</a>
            </div>
            <div className="space-y-2.5">
              <p className="font-display font-bold text-white/80 uppercase tracking-wider">Company</p>
              <a href="/terms" className="block text-white/50 hover:text-white">Terms of Service</a>
              <a href="/privacy" className="block text-white/50 hover:text-white">Privacy Policy</a>
              <a href="/contact" className="block text-white/50 hover:text-white">Support</a>
            </div>
          </div>
          <div className="pt-6 border-t border-white/10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-[11px] text-white/35">
            <span>© {new Date().getFullYear()} GrailRip. All rights reserved.</span>
            <span>GrailRip is an independent software provider and is not affiliated with any card publisher or sports league.</span>
          </div>
        </div>
      </footer>
    </div>
  );
};
