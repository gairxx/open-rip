import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  CreditCard,
  FlaskConical,
  Package,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatUsd } from '../lib/api';
import {
  playCardEmerge,
  playCardFlip,
  playFoilCrinkle,
  playRevealChime,
  playSeamPop,
} from '../lib/ripAudio';
import type {
  CardRarityTier,
  PokemonSet,
  PullRecord,
  UserProfile,
} from '../types/app';
import { HoloCard } from './HoloCard';

export type PackStagePhase = 'sealed' | 'tearing' | 'spinning' | 'revealed';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  height: number;
  color: string;
  rotation: number;
  vr: number;
  life: number;
  maxLife: number;
  gravity: number;
  shape: 'rect' | 'spark' | 'circle';
}

interface RarityTheme {
  label: string;
  burstColor: string;
  ringColor: string;
  auraShadow: string;
  accentText: string;
  particleColors: string[];
  confettiCount: number;
}

const RARITY_THEMES: Record<CardRarityTier, RarityTheme> = {
  common: {
    label: 'Standard Pull',
    burstColor: 'rgba(148, 163, 184, 0.25)',
    ringColor: 'rgba(203, 213, 225, 0.55)',
    auraShadow: '0 0 36px 4px rgba(148, 163, 184, 0.28)',
    accentText: 'text-slate-200',
    particleColors: ['#e2e8f0', '#94a3b8', '#cbd5e1', '#f8fafc'],
    confettiCount: 28,
  },
  uncommon: {
    label: 'Uncommon Pull',
    burstColor: 'rgba(56, 189, 248, 0.28)',
    ringColor: 'rgba(125, 211, 252, 0.65)',
    auraShadow: '0 0 42px 6px rgba(56, 189, 248, 0.34)',
    accentText: 'text-sky-300',
    particleColors: ['#7dd3fc', '#38bdf8', '#e0f2fe', '#94a3b8'],
    confettiCount: 40,
  },
  holo: {
    label: 'Holo Rare Pull',
    burstColor: 'rgba(34, 211, 238, 0.42)',
    ringColor: 'rgba(103, 232, 249, 0.85)',
    auraShadow: '0 0 56px 10px rgba(34, 211, 238, 0.48)',
    accentText: 'text-cyan-300',
    particleColors: ['#67e8f9', '#38bdf8', '#a5f3fc', '#fde68a', '#f8fafc'],
    confettiCount: 68,
  },
  ultra: {
    label: 'Ultra Rare Hit',
    burstColor: 'rgba(192, 132, 252, 0.48)',
    ringColor: 'rgba(232, 121, 249, 0.88)',
    auraShadow: '0 0 68px 14px rgba(192, 132, 252, 0.56)',
    accentText: 'text-fuchsia-300',
    particleColors: ['#e879f9', '#c084fc', '#67e8f9', '#fb7185', '#fef08a'],
    confettiCount: 92,
  },
  secret: {
    label: 'Secret Rare Hit',
    burstColor: 'rgba(251, 146, 60, 0.54)',
    ringColor: 'rgba(253, 224, 71, 0.92)',
    auraShadow: '0 0 80px 18px rgba(244, 114, 182, 0.62)',
    accentText: 'text-rose-300',
    particleColors: ['#fde047', '#f472b6', '#38bdf8', '#a78bfa', '#34d399', '#ffffff'],
    confettiCount: 118,
  },
  grail: {
    label: 'Grail Chase Hit',
    burstColor: 'rgba(251, 191, 36, 0.66)',
    ringColor: 'rgba(254, 240, 138, 0.98)',
    auraShadow: '0 0 96px 22px rgba(251, 191, 36, 0.72)',
    accentText: 'text-amber-300',
    particleColors: ['#fef08a', '#fbbf24', '#f59e0b', '#ffffff', '#fde68a', '#fb7185'],
    confettiCount: 150,
  },
};

const DEFAULT_BOOSTER_PACK_IMG = '/assets/aistudio/rips_pack_cutout.png';
const CARD_BACK_IMAGE = '/src/assets/images/collector_card_back_1796516514778.jpg';

interface PackRipStageProps {
  currentSet?: PokemonSet;
  user: UserProfile | null;
  activePull: PullRecord | null;
  loadingSet: boolean;
  ripping: boolean;
  resolvingAction: boolean;
  canAffordWalletRip: boolean;
  packPriceCents?: number;
  packArtworkUrl?: string;
  accentColor?: string;
  testCreditsEnabled: boolean;
  mintingCredit: boolean;
  onOpenAuth: (tab?: 'auth' | 'kyc') => void;
  onRipFromWallet: () => Promise<PullRecord | null>;
  onRipWithStripe: () => void;
  onMintTestCredit: () => void;
  onSellPull: (pullId: string) => void;
  onKeepInVault: (pullId: string) => void;
  onShipPull: (pullId: string) => void;
  onResetStage: () => void;
  onCardRevealed: () => void;
  freePlayMode?: boolean;
  onRipFreePlay?: () => Promise<PullRecord | null>;
  onClaimFreePlayWallet?: (pullId: string) => void;
  onClaimFreePlayStripe?: (pull: PullRecord) => void;
}

export const PackRipStage: React.FC<PackRipStageProps> = ({
  currentSet,
  user,
  activePull,
  loadingSet,
  ripping,
  resolvingAction,
  canAffordWalletRip,
  packPriceCents = 100,
  packArtworkUrl,
  accentColor = '#e11d48',
  testCreditsEnabled,
  mintingCredit,
  onOpenAuth,
  onRipFromWallet,
  onRipWithStripe,
  onMintTestCredit,
  onSellPull,
  onKeepInVault,
  onShipPull,
  onResetStage,
  onCardRevealed,
  freePlayMode = false,
  onRipFreePlay,
  onClaimFreePlayWallet,
  onClaimFreePlayStripe,
}) => {
  const [phase, setPhase] = useState<PackStagePhase>('sealed');
  const [stagePull, setStagePull] = useState<PullRecord | null>(null);
  const [isCardFlipped, setIsCardFlipped] = useState(true);
  const [tearProgress, setTearProgress] = useState(0);
  const [isDraggingTear, setIsDraggingTear] = useState(false);
  const [autoSwiping, setAutoSwiping] = useState(false);
  const [muted, setMuted] = useState(false);
  const [burstKey, setBurstKey] = useState(0);
  const [packTilt, setPackTilt] = useState({ rx: 0, ry: 0 });
  const [revealedBurstActive, setRevealedBurstActive] = useState(false);
  const [chargeInFlight, setChargeInFlight] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seamRef = useRef<HTMLDivElement>(null);
  const particlesRef = useRef<Particle[]>([]);
  const rafRef = useRef<number | null>(null);
  const timersRef = useRef<number[]>([]);
  const autoSwipeRafRef = useRef<number | null>(null);
  const lastCrinkleStepRef = useRef(-1);
  const handledPullIdRef = useRef<string | null>(null);
  const swipeTriggeredRef = useRef(false);

  const clearTimers = useCallback(() => {
    for (const id of timersRef.current) {
      window.clearTimeout(id);
    }
    timersRef.current = [];
    if (autoSwipeRafRef.current !== null) {
      cancelAnimationFrame(autoSwipeRafRef.current);
      autoSwipeRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearTimers();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
    };
  }, [clearTimers]);

  const ensureParticleLoop = useCallback(() => {
    if (rafRef.current !== null) return;

    const tick = () => {
      const canvas = canvasRef.current;
      if (!canvas) {
        rafRef.current = null;
        return;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        rafRef.current = null;
        return;
      }

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.width / dpr;
      const h = canvas.height / dpr;
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const alive: Particle[] = [];
      for (const p of particlesRef.current) {
        p.life += 1;
        if (p.life >= p.maxLife) continue;
        p.vy += p.gravity;
        p.vx *= 0.985;
        p.x += p.vx;
        p.y += p.vy;
        p.rotation += p.vr;

        const alpha = Math.max(0, 1 - p.life / p.maxLife);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;

        if (p.shape === 'circle') {
          ctx.beginPath();
          ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
          ctx.fill();
        } else if (p.shape === 'spark') {
          ctx.fillRect(-p.size, -p.height / 2, p.size * 2, p.height);
        } else {
          ctx.fillRect(-p.size / 2, -p.height / 2, p.size, p.height);
        }
        ctx.restore();
        alive.push(p);
      }
      ctx.restore();
      particlesRef.current = alive;

      if (alive.length > 0) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = null;
      }
    };

    rafRef.current = requestAnimationFrame(tick);
  }, []);

  const syncCanvasSize = useCallback(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) return;
    const rect = stage.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  }, []);

  useEffect(() => {
    syncCanvasSize();
    window.addEventListener('resize', syncCanvasSize);
    return () => window.removeEventListener('resize', syncCanvasSize);
  }, [syncCanvasSize]);

  const spawnSeamSparks = useCallback(
    (progressRatio: number) => {
      const stage = stageRef.current;
      const seam = seamRef.current;
      if (!stage || !seam) return;
      syncCanvasSize();
      const stageRect = stage.getBoundingClientRect();
      const seamRect = seam.getBoundingClientRect();
      const originX = seamRect.left - stageRect.left + seamRect.width * progressRatio;
      const originY = seamRect.top - stageRect.top + seamRect.height / 2;

      const colors = ['#fef08a', '#fbbf24', '#ffffff', '#fda4af'];
      for (let i = 0; i < 6; i++) {
        const angle = -Math.PI * 0.85 + Math.random() * Math.PI * 1.1;
        const speed = 1.6 + Math.random() * 4.5;
        particlesRef.current.push({
          x: originX,
          y: originY,
          vx: Math.cos(angle) * speed - 1.2,
          vy: Math.sin(angle) * speed - 1.5,
          size: 2.5 + Math.random() * 4,
          height: 1.5 + Math.random() * 2,
          color: colors[i % colors.length],
          rotation: angle,
          vr: (Math.random() - 0.5) * 0.25,
          life: 0,
          maxLife: 22 + Math.floor(Math.random() * 18),
          gravity: 0.14,
          shape: 'spark',
        });
      }
      ensureParticleLoop();
    },
    [ensureParticleLoop, syncCanvasSize]
  );

  const spawnCelebrationBurst = useCallback(
    (rarityTier: CardRarityTier, originYFraction = 0.42, scaleFactor = 1) => {
      const stage = stageRef.current;
      if (!stage) return;
      syncCanvasSize();
      const rect = stage.getBoundingClientRect();
      const cx = rect.width / 2;
      const cy = rect.height * originYFraction;
      const theme = RARITY_THEMES[rarityTier];
      const count = Math.round(theme.confettiCount * scaleFactor);

      for (let i = 0; i < count; i++) {
        const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.3;
        const speed = (2.8 + Math.random() * 8.4) * (0.75 + 0.35 * scaleFactor);
        const shapeRoll = Math.random();
        const shape: Particle['shape'] =
          shapeRoll < 0.28 ? 'circle' : shapeRoll < 0.65 ? 'spark' : 'rect';
        particlesRef.current.push({
          x: cx + (Math.random() - 0.5) * 24,
          y: cy + (Math.random() - 0.5) * 18,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed - 2.6,
          size: shape === 'circle' ? 3.5 + Math.random() * 3.5 : 4 + Math.random() * 6,
          height: shape === 'spark' ? 2 : 3 + Math.random() * 4,
          color: theme.particleColors[i % theme.particleColors.length],
          rotation: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 0.28,
          life: 0,
          maxLife: 48 + Math.floor(Math.random() * 44),
          gravity: shape === 'spark' ? 0.08 : 0.14,
          shape,
        });
      }
      ensureParticleLoop();
    },
    [ensureParticleLoop, syncCanvasSize]
  );

  const resetToFreshSealed = useCallback(() => {
    clearTimers();
    handledPullIdRef.current = null;
    swipeTriggeredRef.current = false;
    lastCrinkleStepRef.current = -1;
    setStagePull(null);
    setChargeInFlight(false);
    setIsCardFlipped(true);
    setTearProgress(0);
    setIsDraggingTear(false);
    setAutoSwiping(false);
    setRevealedBurstActive(false);
    setPhase('sealed');
  }, [clearTimers]);

  // Launch the spinning reveal once we have a verified pull from the server
  const launchSpinAndReveal = useCallback(
    (pull: PullRecord) => {
      clearTimers();
      handledPullIdRef.current = pull.id;
      setStagePull(pull);
      setChargeInFlight(false);
      setIsCardFlipped(true);
      setPhase('spinning');
      setBurstKey((k) => k + 1);
      playCardEmerge(pull.card.rarityTier, muted);

      // Land flush face-up at end of 1750ms multi-revolution deceleration spin
      const landTimer = window.setTimeout(() => {
        setPhase('revealed');
        setRevealedBurstActive(true);
        setBurstKey((k) => k + 1);
        playRevealChime(pull.card.rarityTier, muted);
        spawnCelebrationBurst(pull.card.rarityTier, 0.42, 1.05);
        onCardRevealed();

        const clearBurstTimer = window.setTimeout(() => setRevealedBurstActive(false), 1150);
        timersRef.current.push(clearBurstTimer);
      }, 1740);

      timersRef.current = [landTimer];
    },
    [clearTimers, muted, onCardRevealed, spawnCelebrationBurst]
  );

  // Immediately fire tear physics + charge (or $0 Free Play rip) on swipe completion
  const executeAutoChargeAndRip = useCallback(async () => {
    if (swipeTriggeredRef.current || ripping || loadingSet) return;

    if (!user) {
      setTearProgress(0);
      setIsDraggingTear(false);
      onOpenAuth('auth');
      return;
    }

    if (!freePlayMode && !canAffordWalletRip) {
      setTearProgress(0);
      setIsDraggingTear(false);
      onRipWithStripe();
      return;
    }

    swipeTriggeredRef.current = true;
    clearTimers();
    setIsDraggingTear(false);
    setAutoSwiping(false);
    setTearProgress(1);
    setPhase('tearing');
    setChargeInFlight(true);
    setBurstKey((k) => k + 1);
    playSeamPop(muted);
    spawnCelebrationBurst('holo', 0.28, 0.52);

    const tearStart = performance.now();
    const pull =
      freePlayMode && onRipFreePlay ? await onRipFreePlay() : await onRipFromWallet();

    if (!pull) {
      // Charge failed (e.g., server error or balance dropped): reset cleanly to fresh sealed pack
      resetToFreshSealed();
      return;
    }

    // Ensure the foil tear burst plays at least 520ms before the multi-spin reveal takes over
    const elapsed = performance.now() - tearStart;
    const waitMs = Math.max(0, 520 - elapsed);
    if (waitMs > 0) {
      const spinTimer = window.setTimeout(() => {
        launchSpinAndReveal(pull);
      }, waitMs);
      timersRef.current = [spinTimer];
    } else {
      launchSpinAndReveal(pull);
    }
  }, [
    canAffordWalletRip,
    clearTimers,
    freePlayMode,
    launchSpinAndReveal,
    loadingSet,
    muted,
    onOpenAuth,
    onRipFreePlay,
    onRipFromWallet,
    onRipWithStripe,
    resetToFreshSealed,
    ripping,
    spawnCelebrationBurst,
    user,
  ]);

  // Smooth auto-swipe across the seal when user taps instead of dragging
  const runQuickSwipe = useCallback(() => {
    if (phase !== 'sealed' || autoSwiping || swipeTriggeredRef.current || loadingSet || ripping) {
      return;
    }
    if (!user) {
      onOpenAuth('auth');
      return;
    }
    if (!freePlayMode && !canAffordWalletRip) {
      onRipWithStripe();
      return;
    }

    setAutoSwiping(true);
    const startProgress = tearProgress;
    const startTime = performance.now();
    const duration = Math.max(200, (1 - startProgress) * 320);

    const step = (now: number) => {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 2.2);
      const next = startProgress + (1 - startProgress) * eased;
      setTearProgress(next);

      const crinkleStep = Math.floor(next * 8);
      if (crinkleStep > lastCrinkleStepRef.current) {
        lastCrinkleStepRef.current = crinkleStep;
        playFoilCrinkle(next, muted);
        spawnSeamSparks(next);
      }

      if (t < 1) {
        autoSwipeRafRef.current = requestAnimationFrame(step);
      } else {
        autoSwipeRafRef.current = null;
        executeAutoChargeAndRip();
      }
    };

    autoSwipeRafRef.current = requestAnimationFrame(step);
  }, [
    autoSwiping,
    canAffordWalletRip,
    executeAutoChargeAndRip,
    freePlayMode,
    loadingSet,
    muted,
    onOpenAuth,
    onRipWithStripe,
    phase,
    ripping,
    spawnSeamSparks,
    tearProgress,
    user,
  ]);

  // Sync external pull updates (e.g., direct Stripe checkout rip OR auto-reset after buyback/vault/ship)
  useEffect(() => {
    if (!activePull) {
      if (handledPullIdRef.current !== null || (!chargeInFlight && phase !== 'sealed')) {
        resetToFreshSealed();
      }
      return;
    }

    // Keep the revealed card's status in sync after an inline claim updates activePull.
    setStagePull((prev) =>
      prev &&
      prev.id === activePull.id &&
      (prev.status !== activePull.status ||
        prev.paymentSource !== activePull.paymentSource ||
        prev.stripePaymentId !== activePull.stripePaymentId)
        ? activePull
        : prev
    );

    // If this pull came from an external Stripe checkout rather than the inline swipe, tear & spin straight into it
    if (activePull.id !== handledPullIdRef.current && !chargeInFlight && !swipeTriggeredRef.current) {
      handledPullIdRef.current = activePull.id;
      swipeTriggeredRef.current = true;
      clearTimers();
      setStagePull(activePull);
      setTearProgress(1);
      setPhase('tearing');
      setBurstKey((k) => k + 1);
      playSeamPop(muted);
      spawnCelebrationBurst(activePull.card.rarityTier, 0.28, 0.6);

      const spinTimer = window.setTimeout(() => {
        launchSpinAndReveal(activePull);
      }, 540);
      timersRef.current = [spinTimer];
    }
  }, [
    activePull,
    chargeInFlight,
    clearTimers,
    launchSpinAndReveal,
    muted,
    phase,
    resetToFreshSealed,
    spawnCelebrationBurst,
  ]);

  // Pointer drag handlers directly on the sealed pack's swiping seam
  const updateTearFromPointer = (clientX: number) => {
    if (!seamRef.current || phase !== 'sealed' || autoSwiping || swipeTriggeredRef.current) return;
    if (!user || !canAffordWalletRip) return;

    const rect = seamRef.current.getBoundingClientRect();
    const raw = (clientX - rect.left) / rect.width;
    const next = Math.max(tearProgress, Math.min(1, raw));
    if (next <= tearProgress) return;

    setTearProgress(next);
    const crinkleStep = Math.floor(next * 10);
    if (crinkleStep > lastCrinkleStepRef.current) {
      lastCrinkleStepRef.current = crinkleStep;
      playFoilCrinkle(next, muted);
      spawnSeamSparks(next);
    }

    if (next >= 0.62) {
      executeAutoChargeAndRip();
    }
  };

  const handleSeamPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phase !== 'sealed' || autoSwiping || swipeTriggeredRef.current || loadingSet || ripping) {
      return;
    }
    if (!user) {
      onOpenAuth('auth');
      return;
    }
    if (!freePlayMode && !canAffordWalletRip) {
      onRipWithStripe();
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsDraggingTear(true);
    updateTearFromPointer(e.clientX);
  };

  const handleSeamPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDraggingTear) return;
    updateTearFromPointer(e.clientX);
  };

  const handleSeamPointerUp = () => {
    setIsDraggingTear(false);
    if (phase === 'sealed' && !swipeTriggeredRef.current && !autoSwiping) {
      // Elastic snap-back if user didn't finish swiping across
      setTearProgress(0);
      lastCrinkleStepRef.current = -1;
    }
  };

  const handleSealedPackMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isDraggingTear) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / rect.width - 0.5;
    const ny = (e.clientY - rect.top) / rect.height - 0.5;
    setPackTilt({ rx: -ny * 12, ry: nx * 16 });
  };

  const handleSealedPackLeave = () => {
    setPackTilt({ rx: 0, ry: 0 });
  };

  const activePackImage = packArtworkUrl || DEFAULT_BOOSTER_PACK_IMG;
  const priceLabel = freePlayMode ? 'FREE' : formatUsd(packPriceCents);
  const claimPriceCents = stagePull
    ? (stagePull.claimPriceCents ?? stagePull.card.marketPriceCents)
    : 0;
  const isUnclaimedFreePlay = Boolean(stagePull && stagePull.status === 'unclaimed');
  const isClaimedFreePlay = Boolean(
    stagePull && stagePull.pullKind === 'free_play' && stagePull.status !== 'unclaimed'
  );
  const packFoilMaskStyle: React.CSSProperties = {
    WebkitMaskImage: `url(${activePackImage})`,
    WebkitMaskSize: '100% 100%',
    WebkitMaskRepeat: 'no-repeat',
    maskImage: `url(${activePackImage})`,
    maskSize: '100% 100%',
    maskRepeat: 'no-repeat',
  };

  const activeTheme = stagePull ? RARITY_THEMES[stagePull.card.rarityTier] : RARITY_THEMES.holo;
  const isSpotlight = phase !== 'sealed';
  const showBurstBackdrop =
    phase === 'tearing' || phase === 'spinning' || (phase === 'revealed' && revealedBurstActive);
  const showIdleSwipeCue = phase === 'sealed' && !isDraggingTear && !autoSwiping && tearProgress === 0;

  return (
    <div
      ref={stageRef}
      className="lg:col-span-6 flex flex-col items-center justify-center bg-[#111622] border border-slate-800/90 rounded-xl p-6 lg:p-8 min-h-[620px] relative overflow-hidden"
    >
      {/* Dramatic Spotlight Vignette */}
      <div
        className={`pointer-events-none absolute inset-0 transition-opacity duration-500 ${
          isSpotlight ? 'opacity-100' : 'opacity-50'
        }`}
        style={{
          background: isSpotlight
            ? `radial-gradient(circle at 50% 42%, ${activeTheme.burstColor} 0%, rgba(9,12,18,0.72) 55%, rgba(6,8,14,0.94) 100%)`
            : 'radial-gradient(circle at 50% 38%, rgba(244,63,94,0.12) 0%, rgba(17,22,34,0) 64%)',
        }}
      />

      {/* Spinning Radial Light Rays + Expanding Shockwave */}
      {showBurstBackdrop && (
        <div
          key={`rays-${burstKey}`}
          className="pointer-events-none absolute inset-0 flex items-center justify-center"
        >
          <div
            className="reveal-rays absolute w-[540px] h-[540px] rounded-full"
            style={{ '--burst-color': activeTheme.burstColor } as React.CSSProperties}
          />
          <div
            className="reveal-shockwave absolute w-48 h-48 rounded-full border-2"
            style={{ borderColor: activeTheme.ringColor }}
          />
        </div>
      )}

      {/* Hardware-Accelerated Particle Canvas */}
      <canvas
        ref={canvasRef}
        className="pointer-events-none absolute inset-0 w-full h-full z-30"
      />

      {/* Quiet Audio Toggle */}
      <button
        type="button"
        onClick={() => setMuted((m) => !m)}
        aria-label={muted ? 'Unmute pack sound effects' : 'Mute pack sound effects'}
        className="absolute top-4 right-4 z-40 p-2 rounded-lg bg-[#090C12]/70 hover:bg-[#090C12] border border-slate-800 text-slate-400 hover:text-slate-100 transition-colors"
      >
        {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </button>

      {/* PHASE 1: Sealed Pack with Live Swiping Motion (Auto-Charges $1.00 on Rip) */}
      {phase === 'sealed' && (
        <div className="relative z-20 w-full max-w-sm flex flex-col items-center text-center space-y-5 pack-drop-in">
          <div
            className="relative select-none"
            style={{ perspective: '950px' }}
            onPointerMove={handleSealedPackMove}
            onPointerLeave={handleSealedPackLeave}
          >
            <div className={isDraggingTear ? '' : 'pack-idle-float'}>
              <div
                className="relative w-[238px] sm:w-[254px] aspect-[560/998] pack-silhouette-shadow transition-transform duration-150 ease-out"
                style={{
                  transform: `rotateX(${packTilt.rx}deg) rotateY(${packTilt.ry}deg)`,
                }}
              >
                {/* Glow Peeking Behind Crimp Seam as You Drag */}
                <div
                  className="pointer-events-none absolute inset-x-2 top-[11%] h-6 rounded-full blur-md transition-opacity duration-75"
                  style={{
                    opacity: Math.max(0.12, tearProgress),
                    background: 'linear-gradient(90deg, #fef08a 0%, #fbbf24 60%, #fb7185 100%)',
                  }}
                />

                {/* Top Crimp Strip (peels up along real foil crease during drag) */}
                <div
                  className="pack-foil-top-jagged absolute inset-0 transition-transform duration-75"
                  style={{
                    transformOrigin: '10% 12.8%',
                    transform: `translate3d(${(tearProgress * 8).toFixed(1)}px, ${(-tearProgress * 18).toFixed(1)}px, 0) rotate(${(tearProgress * 7).toFixed(2)}deg)`,
                  }}
                >
                  <img
                    src={activePackImage}
                    alt=""
                    className="w-full h-full object-contain pointer-events-none select-none"
                    draggable={false}
                  />
                  <div
                    className="pointer-events-none absolute inset-0 overflow-hidden"
                    style={packFoilMaskStyle}
                  >
                    <div className="pack-foil-sheen w-1/2 h-full" />
                  </div>
                </div>

                {/* Lower Sealed Foil Pouch — Pure Transparent Silhouette, No Background/Box */}
                <div
                  className="pack-foil-bottom-jagged absolute inset-0"
                  style={{
                    transform: `translate3d(${Math.sin(tearProgress * 38) * (isDraggingTear ? 2.5 : 0)}px, ${(tearProgress * 4).toFixed(1)}px, 0)`,
                  }}
                >
                  <img
                    src={activePackImage}
                    alt={`Sealed ${currentSet?.name || 'Mystery'} Booster Pack`}
                    className="w-full h-full object-contain pointer-events-none select-none"
                    draggable={false}
                  />
                  <div
                    className="pointer-events-none absolute inset-0 overflow-hidden"
                    style={packFoilMaskStyle}
                  >
                    <div className="pack-foil-sheen w-1/2 h-full" />
                  </div>
                </div>

                {/* Always-Visible Animated Swiping Seal Track Aligned to Crimp Seam */}
                <div
                  ref={seamRef}
                  onPointerDown={handleSeamPointerDown}
                  onPointerMove={handleSeamPointerMove}
                  onPointerUp={handleSeamPointerUp}
                  onPointerCancel={handleSeamPointerUp}
                  role="slider"
                  aria-label={`Swipe right to rip pack and auto-charge ${priceLabel}`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(tearProgress * 100)}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') {
                      e.preventDefault();
                      runQuickSwipe();
                    }
                  }}
                  className="absolute -inset-x-4 top-[calc(12.7%-28px)] h-14 z-30 flex items-center cursor-grab active:cursor-grabbing touch-none focus:outline-none"
                >
                  <div className="relative w-full h-1.5 mx-4 rounded-full bg-slate-950/85 overflow-visible">
                    <div className="absolute inset-0 border-t-2 border-dashed border-amber-200/75" />

                    {/* Animated Swiping Motion Beam (when idle) */}
                    {showIdleSwipeCue && (
                      <div className="pointer-events-none absolute inset-y-[-2px] inset-x-0 rounded-full bg-gradient-to-r from-amber-300/70 via-white to-amber-300 shadow-[0_0_16px_3px_rgba(251,191,36,0.75)] swipe-beam-sweep" />
                    )}

                    {/* Real-Time Cut Beam (while dragging/auto-swiping) */}
                    {!showIdleSwipeCue && (
                      <div
                        className="absolute inset-y-[-2px] left-0 rounded-full bg-gradient-to-r from-amber-300 via-white to-amber-200 shadow-[0_0_20px_4px_rgba(251,191,36,0.9)]"
                        style={{ width: `${Math.max(4, tearProgress * 100)}%` }}
                      />
                    )}

                    {/* Animated Sweeping Handle or Active Drag Thumb */}
                    {showIdleSwipeCue ? (
                      <div className="pointer-events-none absolute inset-0 overflow-visible">
                        <div className="swipe-handle-sweep absolute inset-y-0 left-0 right-9 flex items-center">
                          <div className="w-9 h-9 rounded-full bg-amber-400 text-slate-950 shadow-[0_0_22px_5px_rgba(251,191,36,0.8)] flex items-center justify-center border-2 border-white">
                            <ChevronRight className="w-5 h-5 stroke-[2.75]" />
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-amber-400 text-slate-950 shadow-[0_0_22px_5px_rgba(251,191,36,0.9)] flex items-center justify-center border-2 border-white scale-110"
                        style={{ left: `${Math.min(100, Math.max(4, tearProgress * 100))}%` }}
                      >
                        <ChevronRight className="w-5 h-5 stroke-[2.75]" />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Minimal Action Hint Under Pack */}
          <div className="w-full space-y-2.5">
            {!user ? (
              <button
                type="button"
                onClick={() => onOpenAuth('auth')}
                style={{ backgroundColor: accentColor }}
                className="w-full py-3 px-5 rounded-lg hover:opacity-95 text-white text-sm font-semibold transition-opacity shadow-lg"
              >
                Sign In to Swipe & Rip ({priceLabel})
              </button>
            ) : freePlayMode || canAffordWalletRip ? (
              <button
                type="button"
                disabled={loadingSet || autoSwiping || ripping}
                onClick={runQuickSwipe}
                className={`w-full py-3 px-5 rounded-lg text-sm font-semibold transition-colors flex items-center justify-center gap-2 border ${
                  freePlayMode
                    ? 'bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-400/50 text-emerald-200'
                    : 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-400/50 text-amber-200'
                }`}
              >
                <ChevronRight className="w-4 h-4 shrink-0" />
                {autoSwiping
                  ? 'Ripping...'
                  : freePlayMode
                    ? 'Swipe Seal or Tap to Rip Free ($0.00)'
                    : `Swipe Seal or Tap to Rip (${priceLabel})`}
              </button>
            ) : (
              <div className="flex flex-col sm:flex-row gap-2">
                <button
                  type="button"
                  disabled={loadingSet}
                  onClick={onRipWithStripe}
                  style={{ backgroundColor: accentColor }}
                  className="flex-1 py-3 px-4 rounded-lg hover:opacity-95 text-white text-xs font-semibold transition-opacity flex items-center justify-center gap-2 whitespace-nowrap"
                >
                  <CreditCard className="w-3.5 h-3.5 shrink-0" />
                  Pay {priceLabel} via Stripe
                </button>
                {testCreditsEnabled && (
                  <button
                    type="button"
                    disabled={mintingCredit}
                    onClick={onMintTestCredit}
                    className="flex-1 py-3 px-4 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <FlaskConical className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    {mintingCredit ? 'Adding...' : '+$25 Test Credit'}
                  </button>
                )}
              </div>
            )}

            <p className="text-[11px] text-slate-400">
              {freePlayMode
                ? 'Free Play · Boosted Odds · Rip for $0. Claim pulled cards to your vault at market value. No buyback.'
                : user && canAffordWalletRip
                  ? `Auto-charges ${priceLabel} from balance when ripped · Instant buyback or ship after reveal`
                  : 'Drag right across the seal to rip open a verified card'}
            </p>
          </div>
        </div>
      )}

      {/* PHASE 2: Explosive Foil Tear (While $1.00 Charge Completes) */}
      {phase === 'tearing' && (
        <div className="relative z-20 w-full max-w-sm flex flex-col items-center text-center space-y-6">
          <div className="relative w-[238px] sm:w-[254px] aspect-[560/998] flex items-center justify-center">
            {/* Emerging Spinning Card Back Inside Pack */}
            <div className="relative z-10 w-52 sm:w-56 aspect-[0.718] rounded-[16px] overflow-hidden border border-amber-300/40 shadow-2xl card-spin-waiting">
              <img
                src={CARD_BACK_IMAGE}
                alt="Revealing Trading Card"
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </div>

            <div className="absolute inset-0 z-20 pointer-events-none pack-tearing-shake pack-silhouette-shadow">
              <div className="pack-foil-top-jagged pack-tear-top absolute inset-0">
                <img
                  src={activePackImage}
                  alt=""
                  className="w-full h-full object-contain"
                />
              </div>

              <div className="pack-foil-bottom-jagged pack-tear-bottom absolute inset-0">
                <img
                  src={activePackImage}
                  alt=""
                  className="w-full h-full object-contain"
                />
              </div>

              <div
                className="pack-tear-slash absolute inset-x-[-14%] top-[12.5%] h-2 rounded-full"
                style={{
                  background: `linear-gradient(90deg, transparent, #ffffff, ${activeTheme.ringColor}, transparent)`,
                  boxShadow: `0 0 32px 10px ${activeTheme.ringColor}`,
                }}
              />
            </div>
          </div>

          <p className="font-display font-semibold text-sm text-amber-200">
            {freePlayMode ? 'Ripping Free Play pack ($0.00)...' : `Charging ${priceLabel} & ripping pack...`}
          </p>
        </div>
      )}

      {/* PHASE 3: High-Anticipation Multi-Revolution 3D Card Spin */}
      {stagePull && phase === 'spinning' && (
        <div className="relative z-20 w-full max-w-sm flex flex-col items-center text-center space-y-5">
          <p className={`text-xs font-semibold tracking-wide ${activeTheme.accentText} reveal-callout-pop`}>
            {stagePull.card.rarityTier === 'common' || stagePull.card.rarityTier === 'uncommon'
              ? 'Unsealing your card...'
              : `Incoming ${activeTheme.label}...`}
          </p>

          <div className="card-spin-stage w-64 sm:w-[290px] aspect-[0.718] flex items-center justify-center">
            <div
              key={`spin-${stagePull.id}-${burstKey}`}
              className="relative w-full h-full card-anticipation-spin rounded-[18px]"
              style={{ boxShadow: activeTheme.auraShadow }}
            >
              {/* Front Face (lands forward at 0deg) */}
              <div className="card-spin-face-front absolute inset-0 rounded-[18px] overflow-hidden bg-[#0c1018] border border-white/20">
                <img
                  src={stagePull.card.imageUrl}
                  alt={stagePull.card.name}
                  className="w-full h-full object-contain"
                  referrerPolicy="no-referrer"
                />
              </div>
              {/* Back Face (flashes during fast rotations) */}
              <div className="card-spin-face-back absolute inset-0 rounded-[18px] overflow-hidden border border-amber-400/35">
                <img
                  src={CARD_BACK_IMAGE}
                  alt=""
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
            </div>
          </div>

          <p className="text-xs text-slate-400">{stagePull.setName}</p>
        </div>
      )}

      {/* PHASE 4: Revealed Card + Instant Actions (Auto-Resets to Next Sealed Pack) */}
      {stagePull && phase === 'revealed' && (
        <div className="relative z-20 w-full flex flex-col items-center space-y-4">
          <div className="flex items-center justify-between w-full max-w-md text-xs reveal-callout-pop">
            <span className={`font-display font-bold ${activeTheme.accentText}`}>
              {activeTheme.label}
            </span>
            <span className="font-mono text-slate-300">
              #{stagePull.card.number} · {stagePull.card.rarityLabel}
            </span>
          </div>

          <div
            className="rounded-[18px] transition-shadow duration-700"
            style={{
              boxShadow: isCardFlipped ? activeTheme.auraShadow : undefined,
            }}
          >
            <HoloCard
              card={stagePull.card}
              flipped={isCardFlipped}
              autoSheen={true}
              onFlipToggle={() => {
                playCardFlip(muted);
                setIsCardFlipped((f) => !f);
              }}
            />
          </div>

          <div className="w-full max-w-md space-y-3">
            <div className="flex items-center justify-between px-4 py-3 bg-[#090C12]/90 border border-slate-800 rounded-lg">
              <div className="min-w-0 pr-3">
                <p className="font-display font-semibold text-sm text-slate-100 truncate">
                  {stagePull.card.name}
                </p>
                <p className="text-xs text-slate-400 truncate">
                  {stagePull.setName} · {stagePull.card.availableListings} listings
                </p>
              </div>
              <p className="font-mono font-bold text-lg text-emerald-400 shrink-0">
                {formatUsd(stagePull.card.marketPriceCents)}
              </p>
            </div>

            {isUnclaimedFreePlay ? (
              <div className="space-y-2.5 p-3.5 rounded-lg bg-amber-500/10 border border-amber-400/30 text-left">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-amber-200">
                    Free Play Pull · Yours if Claimed
                  </span>
                  <span className="text-[11px] font-mono text-slate-300">
                    Balance: {formatUsd(user?.balanceCents ?? 0)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-300 leading-relaxed">
                  Rip cost was $0.00 with boosted showcase odds. Pay the locked market value of{' '}
                  <strong className="text-emerald-300">{formatUsd(claimPriceCents)}</strong> to claim
                  this real card to your Vault and ship it home. Free Play cards are not eligible for
                  buyback.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <button
                    type="button"
                    disabled={
                      resolvingAction ||
                      (user?.balanceCents ?? 0) < claimPriceCents ||
                      !onClaimFreePlayWallet
                    }
                    onClick={() => onClaimFreePlayWallet?.(stagePull.id)}
                    className="py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                  >
                    Claim w/ Wallet ({formatUsd(claimPriceCents)})
                  </button>
                  <button
                    type="button"
                    disabled={
                      resolvingAction || claimPriceCents < 50 || !onClaimFreePlayStripe
                    }
                    onClick={() => onClaimFreePlayStripe?.(stagePull)}
                    className="py-2.5 px-3 rounded-lg bg-slate-100 hover:bg-white disabled:opacity-45 text-slate-950 text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    {claimPriceCents < 50
                      ? 'Stripe Min $0.50'
                      : `Claim w/ Stripe (${formatUsd(claimPriceCents)})`}
                  </button>
                </div>
                {(user?.balanceCents ?? 0) < claimPriceCents && (
                  <p className="text-[11px] text-amber-300/90">
                    Wallet balance is below {formatUsd(claimPriceCents)} — pay with Stripe or top up
                    your wallet from My Vault.
                  </p>
                )}
              </div>
            ) : isClaimedFreePlay ? (
              <div className="space-y-2.5">
                <div className="py-2 px-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-center text-xs font-medium text-emerald-300">
                  Claimed to your Vault · Paid {formatUsd(claimPriceCents)} · Ready to ship
                </div>
                <div className="grid grid-cols-1 gap-2.5">
                  <button
                    type="button"
                    disabled={resolvingAction}
                    onClick={() => onShipPull(stagePull.id)}
                    className="py-2.5 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Package className="w-3.5 h-3.5" />
                    Redeem & Ship ({formatUsd(claimPriceCents)} card)
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  disabled={resolvingAction}
                  onClick={() => onSellPull(stagePull.id)}
                  className="py-2.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  Buyback ({formatUsd(stagePull.card.marketPriceCents)})
                </button>
                <button
                  type="button"
                  disabled={resolvingAction}
                  onClick={() => onKeepInVault(stagePull.id)}
                  className="py-2.5 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold transition-colors whitespace-nowrap"
                >
                  Keep in Vault
                </button>
                <button
                  type="button"
                  disabled={resolvingAction}
                  onClick={() => onShipPull(stagePull.id)}
                  className="py-2.5 px-3 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Package className="w-3.5 h-3.5" />
                  Redeem & Ship
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={onResetStage}
              className="w-full py-2.5 px-4 rounded-lg border border-slate-800 hover:border-amber-400/50 text-xs font-medium text-slate-200 hover:text-amber-200 transition-colors flex items-center justify-center gap-1.5"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              {freePlayMode ? 'Next Free Pack ($0.00)' : `Next Sealed Pack (${priceLabel})`}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
