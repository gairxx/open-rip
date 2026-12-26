import type { CardRarityTier } from '../types/app';

let sharedCtx: AudioContext | null = null;
let noiseBuffer: AudioBuffer | null = null;

function getAudioContext(): AudioContext | null {
  try {
    if (typeof window === 'undefined') return null;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedCtx) {
      sharedCtx = new AudioCtx();
    }
    if (sharedCtx.state === 'suspended') {
      sharedCtx.resume().catch(() => {});
    }
    return sharedCtx;
  } catch {
    return null;
  }
}

function getNoiseBuffer(ctx: AudioContext): AudioBuffer {
  if (noiseBuffer && noiseBuffer.sampleRate === ctx.sampleRate) {
    return noiseBuffer;
  }
  const length = Math.floor(ctx.sampleRate * 0.6);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = Math.random() * 2 - 1;
  }
  noiseBuffer = buffer;
  return buffer;
}

/** Soft low thud + metallic shimmer when a purchased pack drops onto the spotlight stage */
export function playPackReady(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(145, now);
    osc.frequency.exponentialRampToValueAtTime(62, now + 0.16);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.19);

    const ping = ctx.createOscillator();
    const pingGain = ctx.createGain();
    ping.type = 'sine';
    ping.frequency.setValueAtTime(1180, now + 0.04);
    ping.frequency.exponentialRampToValueAtTime(1560, now + 0.22);
    pingGain.gain.setValueAtTime(0.025, now + 0.04);
    pingGain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    ping.connect(pingGain);
    pingGain.connect(ctx.destination);
    ping.start(now + 0.04);
    ping.stop(now + 0.26);
  } catch {
    // Ignore audio errors
  }
}

/** Realistic crisp foil crinkle pulse proportional to swipe tear progress (0..1) */
export function playFoilCrinkle(progress: number, muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2200 + progress * 2400, now);
    filter.Q.setValueAtTime(2.6, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.075, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, Math.random() * 0.25, 0.07);
  } catch {
    // Ignore audio errors
  }
}

/** Dramatic tearing zip + crimp pop when seam reaches 100% */
export function playSeamPop(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    // Sharp rip noise burst
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);
    const highpass = ctx.createBiquadFilter();
    highpass.type = 'bandpass';
    highpass.frequency.setValueAtTime(1600, now);
    highpass.frequency.exponentialRampToValueAtTime(6200, now + 0.26);
    highpass.Q.setValueAtTime(1.4, now);

    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.16, now);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);

    src.connect(highpass);
    highpass.connect(nGain);
    nGain.connect(ctx.destination);
    src.start(now, 0, 0.31);

    // Subtle sub punch
    const sub = ctx.createOscillator();
    const sGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(180, now);
    sub.frequency.exponentialRampToValueAtTime(48, now + 0.24);
    sGain.gain.setValueAtTime(0.18, now);
    sGain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    sub.connect(sGain);
    sGain.connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.28);
  } catch {
    // Ignore audio errors
  }
}

/** Soft rising tension shimmer while the face-down card emerges with its rarity aura */
export function playCardEmerge(rarityTier: CardRarityTier, muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const isHit = rarityTier === 'holo' || rarityTier === 'ultra' || rarityTier === 'secret' || rarityTier === 'grail';
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = isHit ? 'triangle' : 'sine';
    const startFreq = isHit ? 293.66 : 220;
    const endFreq = rarityTier === 'grail' ? 880 : rarityTier === 'secret' ? 659.25 : isHit ? 523.25 : 329.63;

    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + 0.48);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(isHit ? 0.065 : 0.035, now + 0.2);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.56);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.58);
  } catch {
    // Ignore audio errors
  }
}

/** Celebratory rarity-matched chord chime when the card flips face-up */
export function playRevealChime(rarityTier: CardRarityTier, muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const chords: Record<CardRarityTier, number[]> = {
    common: [392.0, 493.88],
    uncommon: [440.0, 554.37],
    holo: [523.25, 659.25, 783.99],
    ultra: [523.25, 659.25, 783.99, 1046.5],
    secret: [587.33, 739.99, 880.0, 1174.66, 1479.98],
    grail: [523.25, 659.25, 783.99, 987.77, 1318.51, 1567.98],
  };

  const notes = chords[rarityTier] || chords.common;
  try {
    const now = ctx.currentTime;
    const isMajor = rarityTier === 'secret' || rarityTier === 'grail' || rarityTier === 'ultra';
    notes.forEach((freq, idx) => {
      const start = now + idx * (isMajor ? 0.055 : 0.045);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isMajor ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(isMajor ? 0.075 : 0.05, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + (rarityTier === 'grail' ? 0.95 : 0.52));
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + (rarityTier === 'grail' ? 0.98 : 0.56));
    });
  } catch {
    // Ignore audio errors
  }
}

/** Tactile flick when manually flipping a card */
export function playCardFlip(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.setValueAtTime(1400, now);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now, 0.1, 0.08);
  } catch {
    // Ignore audio errors
  }
}
