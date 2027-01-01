import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Search, Sparkles, Vault, Zap } from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type { PokemonCard, PokemonSet, PullRecord, UserProfile } from '../types/app';
import { HoloCard } from './HoloCard';

interface Props {
  user: UserProfile | null;
  onOneClickSignIn: () => Promise<void>;
  onOpenAuth: () => void;
  onBanner: (type: 'error' | 'info', message: string) => void;
  onUserUpdate: (user: UserProfile) => void;
}

const DEMO_SET_ID = 23237; // Scarlet & Violet 151 - good variety

function pickWeighted(cards: PokemonCard[], odds: Record<number, number>): PokemonCard {
  const roll = Math.random();
  let cum = 0;
  for (const c of cards) {
    cum += odds[c.productId] || 0;
    if (roll <= cum) return c;
  }
  return cards[cards.length - 1];
}

export const HomeDemo: React.FC<Props> = ({ user, onOneClickSignIn, onOpenAuth, onBanner, onUserUpdate }) => {
  const [sets, setSets] = useState<PokemonSet[]>([]);
  const [selectedSetId, setSelectedSetId] = useState<number>(DEMO_SET_ID);
  const [cards, setCards] = useState<PokemonCard[]>([]);
  const [cardOdds, setCardOdds] = useState<Record<number, number>>({});
  const [loading, setLoading] = useState(true);
  const [ripping, setRipping] = useState(false);
  const [buying, setBuying] = useState(false);
  const [pulledCard, setPulledCard] = useState<PokemonCard | null>(null);
  const [pulledRecord, setPulledRecord] = useState<PullRecord | null>(null);
  const [flipped, setFlipped] = useState(false);
  const [showList, setShowList] = useState(false);
  const [searchTopic, setSearchTopic] = useState('pokemon 151 chase cards');
  const [topicInput, setTopicInput] = useState('pokemon 151 chase cards');
  const [signingIn, setSigningIn] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const res = await apiRequest<{ sets: PokemonSet[] }>('/api/sets');
        setSets(res.sets.slice(0, 12));
        const hasDemo = res.sets.some((s) => s.groupId === DEMO_SET_ID);
        if (!hasDemo && res.sets[0]) setSelectedSetId(res.sets[0].groupId);
      } catch (err) {
        onBanner('error', `Could not load sets: ${(err as Error).message}`);
      }
    })();
  }, [onBanner]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const res = await apiRequest<{ cards: PokemonCard[]; cardOdds: Record<number, number> }>(
          `/api/sets/${selectedSetId}/cards`
        );
        if (cancelled) return;
        setCards(res.cards);
        setCardOdds(res.cardOdds || {});
      } catch (err) {
        if (!cancelled) onBanner('error', (err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [selectedSetId, onBanner]);

  const filteredCards = useMemo(() => {
    const q = searchTopic.toLowerCase();
    const tokens = q.split(/[^a-z0-9]+/).filter(Boolean);
    if (tokens.length === 0) return cards;
    const scored = cards.map((c) => {
      const hay = `${c.name} ${c.rarityLabel} ${c.setName} ${c.number}`.toLowerCase();
      const score = tokens.reduce((n, t) => n + (hay.includes(t) ? 1 : 0), 0);
      return { c, score };
    });
    scored.sort((a, b) => b.score - a.score || b.c.marketPriceCents - a.c.marketPriceCents);
    return scored.map((s) => s.c);
  }, [cards, searchTopic]);

  const topTopicCards = filteredCards.slice(0, 8);
  const displayCards = showList ? filteredCards.slice(0, 24) : filteredCards.slice(0, 8);

  const activeSet = sets.find((s) => s.groupId === selectedSetId);
  const claimPrice = pulledRecord
    ? (pulledRecord.claimPriceCents ?? Math.round(pulledRecord.card.marketPriceCents * 1.25))
    : pulledCard
      ? Math.round(pulledCard.marketPriceCents * 1.25)
      : 0;
  const fee = pulledRecord ? Math.max(0, claimPrice - pulledRecord.card.marketPriceCents) : pulledCard ? Math.max(0, claimPrice - pulledCard.marketPriceCents) : 0;

  const handleRip = async () => {
    if (!cards.length) return;
    setRipping(true);
    setPulledRecord(null);
    setFlipped(false);
    try {
      // Local free-play demo reveal (no cost). We still create a real unclaimed pull server-side when signed in.
      const localPick = pickWeighted(cards, cardOdds);
      setPulledCard(localPick);
      if (user) {
        const res = await apiRequest<{ pull: PullRecord; user: UserProfile }>('/api/rip', {
          method: 'POST',
          body: JSON.stringify({ groupId: selectedSetId, paymentSource: 'free_play' }),
        });
        setPulledRecord(res.pull);
        setPulledCard(res.pull.card);
        onUserUpdate(res.user);
      }
      window.setTimeout(() => setFlipped(true), 350);
    } catch (err) {
      // fallback to local-only demo if server rip fails (e.g. not signed in)
      if (!pulledCard && cards.length) {
        const localPick = pickWeighted(cards, cardOdds);
        setPulledCard(localPick);
        setFlipped(true);
      } else {
        onBanner('error', (err as Error).message);
      }
    } finally {
      setRipping(false);
    }
  };

  const handleBuyToVault = async () => {
    if (!user) {
      onBanner('info', 'One-click sign in first so we can add this card to your vault.');
      return;
    }
    if (!pulledRecord) {
      onBanner('info', 'Rip a demo card while signed in to create a claimable vault pull.');
      return;
    }
    setBuying(true);
    try {
      const res = await apiRequest<{ pull: PullRecord; user?: UserProfile }>(`/api/pulls/${pulledRecord.id}/vault`, {
        method: 'POST',
        body: JSON.stringify({ paymentSource: 'wallet' }),
      });
      if (res.user) onUserUpdate(res.user);
      setPulledRecord(res.pull);
      onBanner('info', `Added ${res.pull.card.name} to your vault for ${formatUsd(res.pull.claimPriceCents ?? claimPrice)} (includes 25% fee).`);
    } catch (err) {
      onBanner('error', (err as Error).message);
    } finally {
      setBuying(false);
    }
  };

  const applyTopic = (e?: React.FormEvent) => {
    e?.preventDefault();
    const t = topicInput.trim() || 'pokemon cards';
    setSearchTopic(t);
    // dynamic SEO: update title/meta/canonical for topic
    const title = `${t.replace(/\b\w/g, (m) => m.toUpperCase())} | GrailRip Free Demo Rip`;
    document.title = title;
    const desc = `Free demo card rip for ${t}. Open a pack, reveal real TCG market-value cards, and buy to vault with transparent 25% fee.`;
    const meta = document.querySelector('meta[name="description"]') || (() => { const m = document.createElement('meta'); m.setAttribute('name','description'); document.head.appendChild(m); return m; })();
    meta.setAttribute('content', desc);
    let canonical = document.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
    if (!canonical) { canonical = document.createElement('link'); canonical.rel='canonical'; document.head.appendChild(canonical); }
    const url = new URL(window.location.href);
    url.searchParams.set('topic', t);
    canonical.href = url.toString();
    window.history.replaceState({}, '', `${url.pathname}?${url.searchParams.toString()}`);
  };

  useEffect(() => {
    // initialize topic from URL
    const t = new URL(window.location.href).searchParams.get('topic');
    if (t) { setTopicInput(t); setSearchTopic(t); }
  }, []);
  useEffect(() => { applyTopic(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [searchTopic]);

  return (
    <section className="max-w-7xl mx-auto px-4 sm:px-6 py-10 sm:py-14" id="demo-rip">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <div className="lg:col-span-5 space-y-5">
          <p className="text-xs font-semibold uppercase tracking-[0.22em] text-violet-400">Free demo rip</p>
          <h2 className="font-display font-extrabold uppercase tracking-tight text-white leading-[1.08]" style={{ fontSize: 'clamp(1.6rem, 3.4vw, 2.8rem)' }}>
            OPEN A PACK.
            <br /><span className="wl-violet-text">REVEAL A REAL CARD.</span>
          </h2>
          <p className="text-sm sm:text-base text-white/65 leading-relaxed max-w-xl">
            Free play only. Every reveal uses real in-stock cards and real market values. Like it? Buy it into your vault for the market value <span className="text-white font-semibold">+ 25% fee</span>.
          </p>

          <div className="flex flex-wrap gap-2">
            <select value={selectedSetId} onChange={(e) => setSelectedSetId(Number(e.target.value))} className="px-3 py-2 rounded-lg bg-white/5 border border-white/10 text-sm text-white">
              {sets.map((s) => <option key={s.groupId} value={s.groupId}>{s.gameLabel} · {s.name}</option>)}
            </select>
            <button type="button" onClick={handleRip} disabled={ripping || loading || cards.length === 0} className="px-5 py-2.5 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-white font-semibold text-sm inline-flex items-center gap-2">
              <Zap className="w-4 h-4" /> {ripping ? 'Ripping...' : 'Free demo rip'}
            </button>
            {!user ? (
              <button type="button" onClick={async()=>{ setSigningIn(true); try{ await onOneClickSignIn(); onBanner('info','Signed in as demo collector. Your next rip can be claimed to vault.'); } finally { setSigningIn(false);} }} disabled={signingIn} className="px-4 py-2.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 text-white text-sm font-semibold">
                {signingIn ? 'Signing in...' : 'One-click demo sign in'}
              </button>
            ) : (
              <span className="px-3 py-2 rounded-lg border border-emerald-400/30 bg-emerald-500/10 text-emerald-200 text-xs font-semibold self-center">Signed in as {user.displayName}</span>
            )}
          </div>

          {pulledCard && (
            <div className="wl-surface rounded-2xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-[11px] uppercase tracking-[0.16em] text-white/45">Revealed pull</p>
                  <p className="font-display font-bold text-white mt-1">{pulledCard.name}</p>
                  <p className="text-xs text-white/55 mt-1">{pulledCard.rarityLabel} · {pulledCard.setName} · #{pulledCard.number}</p>
                </div>
                <div className="text-right">
                  <p className="text-[11px] text-white/45 uppercase">Market</p>
                  <p className="font-mono text-white font-semibold">{formatUsd(pulledCard.marketPriceCents)}</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="rounded-xl border border-violet-400/30 bg-violet-500/10 p-3">
                  <p className="text-[10px] uppercase tracking-[0.14em] text-violet-200 font-bold">Buy to Vault</p>
                  <p className="text-sm text-white font-semibold mt-1">{formatUsd(claimPrice)}</p>
                  <p className="text-[11px] text-white/55 mt-1">Includes 25% fee ({formatUsd(fee)}) on top of {formatUsd(pulledCard.marketPriceCents)} market value.</p>
                  <button type="button" onClick={handleBuyToVault} disabled={buying || !pulledRecord} className="mt-3 w-full px-3 py-2 rounded-lg bg-violet-500 hover:bg-violet-400 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center justify-center gap-2">
                    <Vault className="w-3.5 h-3.5" /> {buying ? 'Adding...' : pulledRecord ? 'Buy to add to vault' : 'Sign in + rip to buy'}
                  </button>
                </div>
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <p className="text-[10px] uppercase tracking-[0.14em] text-white/50 font-bold">Free Play rules</p>
                  <ul className="mt-2 space-y-1 text-[11px] text-white/60">
                    <li>• $0 to rip demo packs</li>
                    <li>• Real card pool & real market values</li>
                    <li>• Buy to Vault = market + 25% fee</li>
                    <li>• No instant buyback on free-play pulls</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="lg:col-span-7 space-y-4">
          <div className="flex items-center justify-center">
            {pulledCard ? (
              <div className="max-w-[320px] w-full">
                <HoloCard card={pulledCard} flipped={flipped} onFlipToggle={() => setFlipped((v) => !v)} />
                <p className="text-center text-[11px] text-white/45 mt-3">Interactive 3D card (pokemon-cards-css style). Drag/hover to tilt.</p>
              </div>
            ) : (
              <div className="wl-surface rounded-2xl p-8 text-center max-w-[420px] w-full">
                <div className="mx-auto w-40 h-56 rounded-xl border border-white/15 flex items-center justify-center" style={{ background: 'linear-gradient(145deg,#1a102a,#5b21b6 45%,#d8b4fe 55%,#1a102a)' }}>
                  <Sparkles className="w-10 h-10 text-white/80" />
                </div>
                <p className="mt-4 font-display font-bold text-white">Rip a free demo pack</p>
                <p className="text-sm text-white/55 mt-1">Reveal a real card, then choose Buy to Vault (+25%).</p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Dynamic search topic + SEO sections */}
      <div className="mt-12 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.22em] text-violet-400">Dynamic search topics</p>
            <h3 className="font-display font-bold text-white text-2xl mt-2">Find cards by topic. Generate a landing section instantly.</h3>
          </div>
          <form onSubmit={applyTopic} className="flex gap-2 w-full sm:w-auto">
            <div className="relative flex-1 sm:w-80">
              <Search className="w-4 h-4 text-white/35 absolute left-3 top-1/2 -translate-y-1/2" />
              <input value={topicInput} onChange={(e)=>setTopicInput(e.target.value)} placeholder="e.g. charizard grail, pikachu illustration rare" className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-white/5 border border-white/10 text-sm text-white outline-none focus:border-violet-400/60" />
            </div>
            <button type="submit" className="px-4 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 border border-white/10 text-sm font-semibold text-white">Generate</button>
          </form>
        </div>

        <div className="wl-surface rounded-2xl p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-[11px] uppercase tracking-[0.16em] text-white/45">Topic landing section</p>
              <h4 className="font-display font-bold text-white text-lg mt-1">{searchTopic}</h4>
              <p className="text-sm text-white/55 mt-1">Showing real available cards matched to this topic from {activeSet?.name || 'the selected set'}. Use this for SEO-focused collector discovery.</p>
            </div>
            <span className="text-[11px] text-white/45 font-mono">{filteredCards.length} matches</span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-4 gap-3">
            {topTopicCards.map((card) => (
              <button key={card.productId} type="button" onClick={() => { setPulledCard(card); setPulledRecord(null); setFlipped(true); window.document.getElementById('demo-rip')?.scrollIntoView({behavior:'smooth', block:'start'}); }} className="text-left bg-black/20 border border-white/10 hover:border-violet-400/40 rounded-xl p-2.5 transition-colors">
                <div className="mb-2 [&_.card]:max-w-none">
                  <HoloCard card={card} flipped={true} interactive={true} size="compact" />
                </div>
                <p className="text-[11px] font-semibold text-white line-clamp-2">{card.name}</p>
                <div className="flex items-center justify-between mt-1 text-[10px]">
                  <span className="text-white/45 truncate">{card.rarityLabel}</span>
                  <span className="font-mono text-emerald-300">{formatUsd(card.marketPriceCents)}</span>
                </div>
              </button>
            ))}
          </div>
        </div>

        <div className="wl-surface rounded-2xl overflow-hidden">
          <button type="button" onClick={()=>setShowList(v=>!v)} className="w-full px-5 py-4 flex items-center justify-between gap-4 text-left">
            <div>
              <p className="font-display font-bold text-white">Available cards in this demo pool</p>
              <p className="text-xs text-white/50 mt-1">Expandable list · real market prices · pokemon-cards-css interactive style on reveal.</p>
            </div>
            <ChevronDown className={`w-4 h-4 text-violet-300 transition-transform ${showList ? 'rotate-180' : ''}`} />
          </button>
          {showList && (
            <div className="px-5 pb-5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 border-t border-white/10 pt-4">
              {displayCards.map((card) => (
                <div key={card.productId} className="bg-black/20 border border-white/10 rounded-lg p-2">
                  <div className="aspect-[3/4] rounded overflow-hidden bg-[#090C12] mb-1.5">
                    <img src={card.imageUrl} alt={card.name} className="w-full h-full object-contain" loading="lazy" referrerPolicy="no-referrer" />
                  </div>
                  <p className="text-[10px] text-white line-clamp-2 font-medium">{card.name}</p>
                  <p className="text-[10px] font-mono text-emerald-300 mt-0.5">{formatUsd(card.marketPriceCents)}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
