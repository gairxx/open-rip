import React, { useRef, useState } from 'react';
import { formatUsd } from '../lib/api';
import type { PokemonCard } from '../types/app';

interface HoloCardProps {
  card: PokemonCard;
  flipped: boolean;
  onFlipToggle?: () => void;
  size?: 'stage' | 'compact';
  interactive?: boolean;
  emergeOnMount?: boolean;
  autoSheen?: boolean;
  backLabel?: string;
}

const CARD_BACK_IMAGE = '/src/assets/images/collector_card_back_1796516514778.jpg';

export const HoloCard: React.FC<HoloCardProps> = ({
  card,
  flipped,
  onFlipToggle,
  size = 'stage',
  interactive = true,
  emergeOnMount = false,
  autoSheen = false,
  backLabel = 'Tap to flip card',
}) => {
  const cardRef = useRef<HTMLDivElement>(null);
  const [interacting, setInteracting] = useState(false);
  const [imgFailed, setImgFailed] = useState(false);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!interactive || !flipped || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, e.clientY - rect.top));

    const px = (x / rect.width) * 100;
    const py = (y / rect.height) * 100;

    const centerX = px - 50;
    const centerY = py - 50;
    const fromCenter = Math.min(1, Math.hypot(centerX, centerY) / 50);

    // Authentic simeydotme/pokemon-cards-css spring-like tilt math
    const rotateX = -(centerX / 3.5);
    const rotateY = centerY / 2.8;
    const bgX = 50 + (px - 50) * 0.36;
    const bgY = 50 + (py - 50) * 0.36;

    const el = cardRef.current;
    el.style.setProperty('--pointer-x', `${px.toFixed(2)}%`);
    el.style.setProperty('--pointer-y', `${py.toFixed(2)}%`);
    el.style.setProperty('--pointer-from-center', `${fromCenter.toFixed(3)}`);
    el.style.setProperty('--pointer-from-top', `${(py / 100).toFixed(3)}`);
    el.style.setProperty('--pointer-from-left', `${(px / 100).toFixed(3)}`);
    el.style.setProperty('--rotate-x', `${rotateX.toFixed(2)}deg`);
    el.style.setProperty('--rotate-y', `${rotateY.toFixed(2)}deg`);
    el.style.setProperty('--background-x', `${bgX.toFixed(2)}%`);
    el.style.setProperty('--background-y', `${bgY.toFixed(2)}%`);
    el.style.setProperty('--card-opacity', '1');
    setInteracting(true);
  };

  const handlePointerLeave = () => {
    setInteracting(false);
    if (!cardRef.current) return;
    const el = cardRef.current;
    el.style.setProperty('--pointer-x', '50%');
    el.style.setProperty('--pointer-y', '50%');
    el.style.setProperty('--pointer-from-center', '0');
    el.style.setProperty('--rotate-x', '0deg');
    el.style.setProperty('--rotate-y', '0deg');
    el.style.setProperty('--background-x', '50%');
    el.style.setProperty('--background-y', '50%');
    el.style.removeProperty('--card-opacity');
  };

  return (
    <div
      ref={cardRef}
      className={`card ${interacting ? 'interacting' : ''} ${flipped ? 'active' : ''} ${
        size === 'compact' ? 'max-w-[200px]' : 'max-w-[310px]'
      } ${emergeOnMount ? 'card-emerge' : ''}`}
      data-rarity={card.holoStyle}
      data-subtypes={card.rarityTier}
      data-supertype="pokémon"
      data-flipped={flipped ? 'true' : 'false'}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      <div className="card__translater">
        <button
          type="button"
          className="card__rotator"
          onClick={onFlipToggle}
          aria-label={flipped ? `${card.name} — ${card.rarityLabel}` : 'Reveal pulled Pokémon card'}
        >
          {/* Card Back */}
          <div className="card__back border border-amber-400/25">
            <img
              src={CARD_BACK_IMAGE}
              alt="GrailRip Collector Card Back"
              className="w-full h-full object-cover"
              referrerPolicy="no-referrer"
            />
            <div className="absolute inset-x-0 bottom-4 flex justify-center">
              <span className="px-3 py-1 bg-slate-950/85 border border-amber-400/30 rounded text-xs font-medium text-amber-200 tracking-wide">
                {backLabel}
              </span>
            </div>
          </div>

          {/* Card Front */}
          <div className="card__front border border-white/15">
            {!imgFailed ? (
              <img
                src={card.imageUrl}
                alt={card.name}
                className="w-full h-full object-contain bg-[#0c1018]"
                referrerPolicy="no-referrer"
                onError={() => setImgFailed(true)}
              />
            ) : (
              <div className="w-full h-full flex flex-col justify-between p-4 bg-gradient-to-br from-slate-800 via-slate-900 to-slate-950">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-mono text-slate-400">#{card.number}</span>
                  <span className="text-xs font-mono text-emerald-400">
                    {formatUsd(card.marketPriceCents)}
                  </span>
                </div>
                <div className="my-auto text-center px-2">
                  <p className="font-display font-bold text-base text-slate-100 leading-snug">
                    {card.name}
                  </p>
                  <p className="text-xs text-slate-400 mt-1">{card.setName}</p>
                </div>
                <div className="pt-2 border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
                  <span>{card.rarityLabel}</span>
                  <span className="font-mono">TCGplayer #{card.productId}</span>
                </div>
              </div>
            )}

            {/* Holographic Foil & Glare Layers */}
            <div className="card__shine" />
            <div className="card__glare" />
            {autoSheen && flipped && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit] z-10">
                <div className="card-auto-sheen w-1/2 h-full" />
              </div>
            )}
          </div>
        </button>
      </div>
    </div>
  );
};
