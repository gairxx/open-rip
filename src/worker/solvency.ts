import type { CardRarityTier, PokemonCard } from './types.ts';

export interface TierOddsSummary {
  tier: CardRarityTier;
  label: string;
  probability: number;
  eligibleCount: number;
  gatedCount: number;
  avgPriceCents: number;
  maxPriceCents: number;
}

export interface CardOddsEntry {
  productId: number;
  probability: number;
  solvencyLocked: boolean;
}

export interface SetOddsEvaluation {
  eligibleCards: PokemonCard[];
  gatedCards: PokemonCard[];
  cardOdds: Record<number, number>;
  tierOdds: TierOddsSummary[];
  expectedValueCents: number;
  projectedMarginPercent: number;
  calibratedAlpha: number;
  totalPoolCount: number;
}

const TIER_LABELS: Record<CardRarityTier, string> = {
  common: 'Common',
  uncommon: 'Uncommon',
  holo: 'Holo Rare',
  ultra: 'Ultra / Illustration Rare',
  secret: 'Secret / SIR',
  grail: 'Chase Grail',
};

const TIER_ORDER: CardRarityTier[] = ['common', 'uncommon', 'holo', 'ultra', 'secret', 'grail'];

/**
 * Computes normalized per-card pull probabilities for an inverse-market-value curve
 * w_i = 1 / (marketPriceCents + 15)^alpha.
 */
function computeDistributionForAlpha(
  eligibleCards: PokemonCard[],
  alpha: number
): { probs: number[]; evCents: number } {
  const weights = eligibleCards.map((c) => 1 / Math.pow(Math.max(10, c.marketPriceCents) + 15, alpha));
  const weightSum = weights.reduce((s, w) => s + w, 0);

  const probs = weights.map((w) => (weightSum > 0 ? w / weightSum : 0));
  const evCents = probs.reduce(
    (sum, p, idx) => sum + p * eligibleCards[idx].marketPriceCents,
    0
  );

  return { probs, evCents };
}

/**
 * Evaluates exact card-level pull probabilities for a chosen Pokemon set, accounting for:
 *  1) Each card's live TCGplayer market value,
 *  2) Total available card pool in the set, and
 *  3) Set-level + platform-level solvency caps (maxAffordableCardCents & targetMaxEvCents)
 *     so cumulative expected payout never exceeds collected revenue.
 */
export function evaluateSetOddsAndSolvency(
  cards: PokemonCard[],
  maxAffordableCardCents: number,
  targetMaxEvCents: number
): SetOddsEvaluation {
  const eligibleCards = cards.filter(
    (c) => c.inStock && c.marketPriceCents <= maxAffordableCardCents
  );
  const gatedCards = cards.filter(
    (c) => !c.inStock || c.marketPriceCents > maxAffordableCardCents
  );

  const cardOdds: Record<number, number> = {};
  for (const gated of gatedCards) {
    cardOdds[gated.productId] = 0;
  }

  let calibratedAlpha = 1.1;
  let probs: number[] = [];
  let evCents = 0;

  if (eligibleCards.length > 0) {
    const base = computeDistributionForAlpha(eligibleCards, calibratedAlpha);
    probs = base.probs;
    evCents = base.evCents;

    // Binary search alpha in [1.1, 8.0] if raw expected value exceeds targetMaxEvCents
    if (evCents > targetMaxEvCents) {
      let low = 1.1;
      let high = 8.0;
      for (let iter = 0; iter < 24; iter++) {
        const mid = (low + high) / 2;
        const candidate = computeDistributionForAlpha(eligibleCards, mid);
        if (candidate.evCents > targetMaxEvCents) {
          low = mid;
        } else {
          high = mid;
          probs = candidate.probs;
          evCents = candidate.evCents;
          calibratedAlpha = mid;
        }
      }
      if (evCents > targetMaxEvCents) {
        const maxDamped = computeDistributionForAlpha(eligibleCards, high);
        probs = maxDamped.probs;
        evCents = maxDamped.evCents;
        calibratedAlpha = high;
      }
    }

    eligibleCards.forEach((c, idx) => {
      cardOdds[c.productId] = Number(probs[idx].toFixed(6));
    });
  }

  // Aggregate exact tier odds directly from per-card probabilities
  const tierOdds: TierOddsSummary[] = TIER_ORDER.map((tier) => {
    const tierCards = eligibleCards.filter((c) => c.rarityTier === tier);
    const tierGated = gatedCards.filter((c) => c.rarityTier === tier);
    const tierProb = tierCards.reduce((sum, c) => sum + (cardOdds[c.productId] ?? 0), 0);
    const avgPrice =
      tierCards.length > 0
        ? Math.round(tierCards.reduce((s, c) => s + c.marketPriceCents, 0) / tierCards.length)
        : 0;

    return {
      tier,
      label: TIER_LABELS[tier],
      probability: Number(tierProb.toFixed(5)),
      eligibleCount: tierCards.length,
      gatedCount: tierGated.length,
      avgPriceCents: avgPrice,
      maxPriceCents:
        tierCards.length > 0 ? Math.max(...tierCards.map((c) => c.marketPriceCents)) : 0,
    };
  });

  const expectedValueCents = Math.round(evCents);
  const projectedMarginPercent = Number((((100 - expectedValueCents) / 100) * 100).toFixed(1));

  return {
    eligibleCards,
    gatedCards,
    cardOdds,
    tierOdds,
    expectedValueCents,
    projectedMarginPercent,
    calibratedAlpha: Number(calibratedAlpha.toFixed(2)),
    totalPoolCount: cards.length,
  };
}

export function drawFairSolvencyCard(
  cards: PokemonCard[],
  maxAffordableCardCents: number,
  targetMaxEvCents: number
): {
  card: PokemonCard;
  evaluation: SetOddsEvaluation;
  cardProbability: number;
} {
  const evaluation = evaluateSetOddsAndSolvency(cards, maxAffordableCardCents, targetMaxEvCents);
  if (evaluation.eligibleCards.length === 0) {
    throw new Error(
      'Set liquidity is temporarily below the minimum card reserve for this expansion.'
    );
  }

  // CSPRNG draw directly over exact per-card probabilities
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const roll = (bytes[0] >>> 8) / 0x1000000;
  let cumulative = 0;
  let selectedCard = evaluation.eligibleCards[evaluation.eligibleCards.length - 1];

  for (const c of evaluation.eligibleCards) {
    const p = evaluation.cardOdds[c.productId] ?? 0;
    cumulative += p;
    if (roll <= cumulative) {
      selectedCard = c;
      break;
    }
  }

  if (selectedCard.marketPriceCents > maxAffordableCardCents) {
    throw new Error('Solvency guard prevented pulling a card exceeding available reserve.');
  }

  return {
    card: selectedCard,
    evaluation,
    cardProbability: evaluation.cardOdds[selectedCard.productId] ?? 0,
  };
}

/**
 * Free Play showcase odds: a genuine positive-value-weighted distribution over in-stock cards.
 * Unlike paid packs (inverse market-value weights damped to solvency EV targets), Free Play weights
 * each card by (marketPriceCents + 25)^beta so higher-value chase cards are drawn far more often.
 * These are real cards with real TCGplayer market prices and real pull probabilities — no simulated
 * prices, and Free Play odds are never used for paid packs. Claiming a card requires paying its
 * locked market value, so Free Play pulls never draw down store reserves unless paid for.
 */
export const FREE_PLAY_BOOST_EXPONENT = 1.5;

export interface FreePlayOddsEvaluation {
  eligibleCards: PokemonCard[];
  cardOdds: Record<number, number>;
  tierOdds: TierOddsSummary[];
  expectedValueCents: number;
  maxPoolPriceCents: number;
  totalPoolCount: number;
  boostExponent: number;
  exactProbs: number[];
}

function computeFreePlayDistribution(eligibleCards: PokemonCard[]) {
  const weights = eligibleCards.map((c) =>
    Math.pow(Math.max(1, c.marketPriceCents) + 25, FREE_PLAY_BOOST_EXPONENT)
  );
  const weightSum = weights.reduce((s, w) => s + w, 0);
  const probs = weights.map((w) => (weightSum > 0 ? w / weightSum : 0));
  const evCents = probs.reduce(
    (sum, p, idx) => sum + p * eligibleCards[idx].marketPriceCents,
    0
  );
  return { probs, evCents };
}

export function evaluateFreePlayShowcaseOdds(cards: PokemonCard[]): FreePlayOddsEvaluation {
  const eligibleCards = cards.filter((c) => c.inStock && c.marketPriceCents > 0);
  const cardOdds: Record<number, number> = {};
  for (const c of cards) cardOdds[c.productId] = 0;

  const { probs, evCents } = computeFreePlayDistribution(eligibleCards);
  eligibleCards.forEach((c, idx) => {
    cardOdds[c.productId] = Number(probs[idx].toFixed(6));
  });

  const tierOdds: TierOddsSummary[] = TIER_ORDER.map((tier) => {
    const tierCards = eligibleCards.filter((c) => c.rarityTier === tier);
    const tierProb = eligibleCards.reduce(
      (sum, c, idx) => (c.rarityTier === tier ? sum + probs[idx] : sum),
      0
    );
    const avgPrice =
      tierCards.length > 0
        ? Math.round(tierCards.reduce((s, c) => s + c.marketPriceCents, 0) / tierCards.length)
        : 0;

    return {
      tier,
      label: TIER_LABELS[tier],
      probability: Number(tierProb.toFixed(5)),
      eligibleCount: tierCards.length,
      gatedCount: 0,
      avgPriceCents: avgPrice,
      maxPriceCents:
        tierCards.length > 0 ? Math.max(...tierCards.map((c) => c.marketPriceCents)) : 0,
    };
  });

  return {
    eligibleCards,
    cardOdds,
    tierOdds,
    expectedValueCents: Math.round(evCents),
    maxPoolPriceCents: eligibleCards.length > 0 ? Math.max(...eligibleCards.map((c) => c.marketPriceCents)) : 0,
    totalPoolCount: cards.length,
    boostExponent: FREE_PLAY_BOOST_EXPONENT,
    exactProbs: probs,
  };
}

export function drawFreePlayShowcaseCard(cards: PokemonCard[]): {
  card: PokemonCard;
  evaluation: FreePlayOddsEvaluation;
  cardProbability: number;
} {
  const evaluation = evaluateFreePlayShowcaseOdds(cards);
  if (evaluation.eligibleCards.length === 0) {
    throw new Error('FREE_PLAY_POOL_EMPTY');
  }

  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const roll = (bytes[0] >>> 8) / 0x1000000;
  let cumulative = 0;
  let selectedIdx = evaluation.eligibleCards.length - 1;

  for (let i = 0; i < evaluation.eligibleCards.length; i++) {
    cumulative += evaluation.exactProbs[i] ?? 0;
    if (roll <= cumulative) {
      selectedIdx = i;
      break;
    }
  }

  return {
    card: evaluation.eligibleCards[selectedIdx],
    evaluation,
    cardProbability: evaluation.exactProbs[selectedIdx] ?? 0,
  };
}
