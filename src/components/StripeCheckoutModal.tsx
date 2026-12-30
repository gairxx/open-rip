import React, { useEffect, useRef, useState } from 'react';
import { CreditCard, Lock, ShieldCheck, X } from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type { UserProfile } from '../types/app';

interface StripeCheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  purpose: 'deposit' | 'single_rip' | 'free_play_claim';
  groupId?: number;
  setName?: string;
  storeSlug?: string;
  packPriceCents?: number;
  pullId?: string;
  claimAmountCents?: number;
  claimCardName?: string;
  onSuccessDeposit?: (user: UserProfile) => void;
  onCompleteStripeRip?: (stripeSessionId: string) => Promise<void>;
  onCompleteStripeClaim?: (stripeSessionId: string) => Promise<void>;
  testCreditsEnabled?: boolean;
  onMintTestCredit?: (amountCents: number) => Promise<void>;
}

const DEPOSIT_PRESETS = [1000, 2500, 5000, 10000];

export const StripeCheckoutModal: React.FC<StripeCheckoutModalProps> = ({
  isOpen,
  onClose,
  purpose,
  groupId,
  setName,
  storeSlug,
  packPriceCents = 100,
  pullId,
  claimAmountCents = 0,
  claimCardName,
  onSuccessDeposit,
  onCompleteStripeRip,
  onCompleteStripeClaim,
  testCreditsEnabled,
  onMintTestCredit,
}) => {
  const [selectedCents, setSelectedCents] = useState(2500);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewSession, setPreviewSession] = useState<{
    sessionId: string;
    amountCents: number;
  } | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setPreviewSession(null);
    setError(null);
    setLoading(false);
  }, [isOpen, pullId, purpose]);

  useEffect(() => {
    if (!isOpen) return;
    closeButtonRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const amountCents =
    purpose === 'single_rip'
      ? packPriceCents
      : purpose === 'free_play_claim'
        ? claimAmountCents
        : selectedCents;

  const handleCreateCheckout = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{
        mode: 'live_stripe' | 'preview_checkout';
        sessionId: string;
        checkoutUrl?: string;
        amountCents: number;
      }>('/api/stripe/checkout', {
        method: 'POST',
        body: JSON.stringify({
          purpose,
          amountCents,
          groupId,
          storeSlug,
          pullId: purpose === 'free_play_claim' ? pullId : undefined,
        }),
      });

      if (res.mode === 'live_stripe' && res.checkoutUrl) {
        try {
          sessionStorage.setItem(
            'gr_pending_checkout',
            JSON.stringify({
              purpose,
              groupId,
              storeSlug,
              sessionId: res.sessionId,
              pullId: purpose === 'free_play_claim' ? pullId : undefined,
            })
          );
        } catch {
          // Non-critical: return handling falls back to server session metadata.
        }
        window.location.assign(res.checkoutUrl);
        return;
      }

      setPreviewSession({
        sessionId: res.sessionId,
        amountCents: res.amountCents,
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmPreview = async () => {
    if (!previewSession) return;
    setLoading(true);
    setError(null);
    try {
      if (purpose === 'single_rip' && onCompleteStripeRip) {
        await onCompleteStripeRip(previewSession.sessionId);
        setPreviewSession(null);
        onClose();
      } else if (purpose === 'free_play_claim' && onCompleteStripeClaim) {
        await onCompleteStripeClaim(previewSession.sessionId);
        setPreviewSession(null);
        onClose();
      } else {
        const res = await apiRequest<{ user: UserProfile }>('/api/stripe/confirm-deposit', {
          method: 'POST',
          body: JSON.stringify({ sessionId: previewSession.sessionId }),
        });
        onSuccessDeposit?.(res.user);
        setPreviewSession(null);
        onClose();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="w-full max-w-md bg-[#111622] border border-slate-800 rounded-xl shadow-2xl overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="stripe-modal-title"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-800">
          <div className="flex items-center gap-2.5">
            <CreditCard className="w-4 h-4 text-rose-400" />
            <h3 id="stripe-modal-title" className="font-display font-semibold text-base text-slate-100">
              {purpose === 'single_rip'
                ? `Pay ${formatUsd(packPriceCents)} via Stripe`
                : purpose === 'free_play_claim'
                  ? `Claim ${claimCardName || 'Free Play Card'}`
                  : 'Deposit Funds via Stripe'}
            </h3>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            onClick={() => {
              setPreviewSession(null);
              onClose();
            }}
            className="p-1.5 text-slate-400 hover:text-slate-100 rounded-lg transition-colors"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {!previewSession ? (
            <>
              {purpose === 'single_rip' ? (
                <div className="p-4 bg-[#0B0E14] border border-slate-800 rounded-lg space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-400">Set Selection</span>
                    <span className="font-medium text-slate-100">{setName || 'TCGplayer Set'}</span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-400">Pack Rip Charge</span>
                    <span className="font-mono font-semibold text-slate-100">
                      {formatUsd(packPriceCents)} USD
                    </span>
                  </div>
                </div>
              ) : purpose === 'free_play_claim' ? (
                <div className="p-4 bg-[#0B0E14] border border-amber-500/30 rounded-lg space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-400">Free Play Pull</span>
                    <span className="font-medium text-slate-100 truncate max-w-[220px]">
                      {claimCardName || 'Trading Card'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-slate-400">Locked Claim Price (Market Value)</span>
                    <span className="font-mono font-semibold text-emerald-400">
                      {formatUsd(claimAmountCents)} USD
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400 pt-1 border-t border-slate-800/80">
                    Pays market value to move this real card into your Vault for physical shipping.
                    Free Play cards are not eligible for buyback.
                  </p>
                </div>
              ) : (
                <div className="space-y-3">
                  <label className="block text-sm font-medium text-slate-300">
                    Select Deposit Amount (Minimum withdrawal $5.00)
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {DEPOSIT_PRESETS.map((cents) => (
                      <button
                        key={cents}
                        type="button"
                        onClick={() => setSelectedCents(cents)}
                        className={`py-2.5 px-3 rounded-lg text-sm font-mono font-medium border transition-colors ${
                          selectedCents === cents
                            ? 'bg-rose-600/20 border-rose-500 text-rose-200'
                            : 'bg-[#0B0E14] border-slate-800 text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        {formatUsd(cents)}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-start gap-2.5 text-xs text-slate-400 leading-relaxed">
                <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <span>
                  {purpose === 'free_play_claim'
                    ? 'Verified server-side via Stripe Checkout. Once paid, your card is claimed to your Vault and ready to ship.'
                    : 'Transactions are verified server-side via Stripe Checkout. Funds are held in your segregated collector balance.'}
                </span>
              </div>

              {error && (
                <div role="alert" className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <button
                type="button"
                disabled={loading}
                onClick={handleCreateCheckout}
                className="w-full py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-medium transition-colors flex items-center justify-center gap-2"
              >
                <Lock className="w-3.5 h-3.5" />
                {loading
                  ? 'Connecting to Stripe...'
                  : `Continue to Stripe (${formatUsd(amountCents)})`}
              </button>

              {testCreditsEnabled && purpose === 'deposit' && onMintTestCredit && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={async () => {
                    setLoading(true);
                    setError(null);
                    try {
                      await onMintTestCredit(selectedCents);
                      onClose();
                    } catch (err) {
                      setError((err as Error).message);
                    } finally {
                      setLoading(false);
                    }
                  }}
                  className="w-full py-2 px-4 rounded-lg border border-amber-700/70 bg-amber-950/30 hover:bg-amber-950/50 text-amber-200 text-xs font-medium transition-colors"
                >
                  Add {formatUsd(selectedCents)} Preview Test Credit
                </button>
              )}
            </>
          ) : (
            <div className="space-y-4">
              <div className="p-4 bg-[#0B0E14] border border-slate-800 rounded-lg space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Stripe Checkout Session</span>
                  <span className="font-mono text-slate-300">
                    {previewSession.sessionId.slice(0, 18)}...
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-slate-300">Authorized Charge</span>
                  <span className="font-mono font-semibold text-emerald-400">
                    {formatUsd(previewSession.amountCents)}
                  </span>
                </div>
                <p className="text-xs text-slate-400 pt-1 border-t border-slate-800/80">
                  Stripe Preview Mode active (add <code className="font-mono">STRIPE_SECRET_KEY</code>{' '}
                  in Secrets for live card processing).
                </p>
              </div>

              {error && (
                <div role="alert" className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => setPreviewSession(null)}
                  className="flex-1 py-2.5 px-4 rounded-lg border border-slate-700 text-slate-300 hover:text-white text-sm font-medium transition-colors"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleConfirmPreview}
                  className="flex-1 py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors"
                >
                  {loading ? 'Processing...' : `Confirm ${formatUsd(previewSession.amountCents)}`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
