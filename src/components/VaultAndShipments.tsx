import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  CheckCircle2,
  CreditCard,
  MapPin,
  Package,
  Printer,
  ShieldAlert,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type {
  PullRecord,
  ShipmentOrder,
  ShippingAddress,
  UserProfile,
  WithdrawalRequest,
} from '../types/app';
import { HoloCard } from './HoloCard';

interface VaultAndShipmentsProps {
  activeSection: 'vault' | 'shipments';
  user: UserProfile | null;
  pulls: PullRecord[];
  shipments: ShipmentOrder[];
  withdrawals: WithdrawalRequest[];
  resolvingAction: boolean;
  onOpenAuth: (tab?: 'auth' | 'kyc') => void;
  onOpenDeposit: () => void;
  onWithdraw: (
    amountCents: number,
    destinationLabel: string
  ) => Promise<{ withdrawal: WithdrawalRequest; pending?: boolean } | void>;
  onRefreshProfile?: () => Promise<void>;
  onSellPull: (pullId: string) => void;
  onShipPull: (pullId: string) => void;
  onClaimFreePlayWallet: (pullId: string) => void;
  onClaimFreePlayStripe: (pull: PullRecord) => void;
  onSaveAddress: (address: ShippingAddress) => Promise<void>;
  onInspectLabel: (shipment: ShipmentOrder) => void;
  testCreditsEnabled?: boolean;
  onMintTestCredit?: (amountCents: number) => Promise<void>;
}

const FULFILLMENT_KIT_IMG = '/src/assets/images/fulfillment_toploader_kit_1796516514825.jpg';

const SHIPMENT_STATUS_LABELS: Record<ShipmentOrder['status'], string> = {
  label_generated: 'Label Generated',
  tcgp_ordered: 'TCGplayer Sourced',
  in_transit: 'In Transit',
  delivered: 'Delivered',
};

export const VaultAndShipments: React.FC<VaultAndShipmentsProps> = ({
  activeSection,
  user,
  pulls,
  shipments,
  withdrawals,
  resolvingAction,
  onOpenAuth,
  onOpenDeposit,
  onWithdraw,
  onRefreshProfile,
  onSellPull,
  onShipPull,
  onClaimFreePlayWallet,
  onClaimFreePlayStripe,
  onSaveAddress,
  onInspectLabel,
  testCreditsEnabled,
  onMintTestCredit,
}) => {
  const [vaultFilter, setVaultFilter] = useState<'active' | 'sold' | 'all'>('active');
  const [withdrawAmountDollars, setWithdrawAmountDollars] = useState('5.00');
  const [destinationLabel, setDestinationLabel] = useState('Stripe Connect Payout Account');
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [withdrawSuccess, setWithdrawSuccess] = useState<string | null>(null);
  const [withdrawing, setWithdrawing] = useState(false);
  const [connectLoading, setConnectLoading] = useState(false);
  const [connectNotice, setConnectNotice] = useState<string | null>(null);

  const [editingAddress, setEditingAddress] = useState(false);
  const [addressDraft, setAddressDraft] = useState<ShippingAddress>(
    user?.shippingAddress || {
      fullName: user?.displayName || '',
      line1: '',
      line2: '',
      city: '',
      state: '',
      postalCode: '',
      country: 'US',
    }
  );
  const [savingAddress, setSavingAddress] = useState(false);

  const filteredPulls = useMemo(() => {
    return pulls.filter((p) => {
      if (vaultFilter === 'active')
        return p.status === 'pulled' || p.status === 'vaulted' || p.status === 'unclaimed';
      if (vaultFilter === 'sold') return p.status === 'sold_back';
      return true;
    });
  }, [pulls, vaultFilter]);

  if (!user) {
    return (
      <div className="bg-[#111622] border border-slate-800 rounded-xl p-10 text-center space-y-4 max-w-lg mx-auto my-8">
        <Wallet className="w-8 h-8 text-rose-400 mx-auto" />
        <h2 className="font-display font-bold text-xl text-slate-100">
          Sign In to Access Your Vault
        </h2>
        <p className="text-sm text-slate-400">
          Track your real-time balance, manage pulled cards, request $5.00+ Stripe withdrawals,
          and inspect automated shipping labels.
        </p>
        <button
          type="button"
          onClick={() => onOpenAuth('auth')}
          className="py-2.5 px-6 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-sm font-medium transition-colors"
        >
          Sign In or Create Account
        </button>
      </div>
    );
  }

  const handleWithdrawSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setWithdrawError(null);
    setWithdrawSuccess(null);

    const parsed = Number(withdrawAmountDollars);
    const amountCents = Math.round(parsed * 100);

    if (!Number.isFinite(amountCents) || amountCents < 500) {
      setWithdrawError('Minimum withdrawal limit is $5.00 USD.');
      return;
    }
    if (amountCents > user.balanceCents) {
      setWithdrawError('Amount exceeds your available wallet balance.');
      return;
    }
    if (user.kycStatus !== 'verified') {
      setWithdrawError('Complete identity verification (KYC) before withdrawing funds.');
      return;
    }
    if ((user.clawbackDebtCents || 0) > 0) {
      setWithdrawError(
        `You have an outstanding refund/dispute balance of ${formatUsd(user.clawbackDebtCents || 0)}. Future deposits repay this balance automatically.`
      );
      return;
    }

    setWithdrawing(true);
    try {
      const result = await onWithdraw(amountCents, destinationLabel);
      if (result && (result.pending || result.withdrawal.status === 'processing')) {
        setWithdrawSuccess(
          `Withdrawal of ${formatUsd(amountCents)} is processing. Your wallet has been debited and Stripe transfer confirmation is pending — status updates automatically.`
        );
      } else {
        setWithdrawSuccess(
          `Stripe transfer of ${formatUsd(amountCents)} sent to your Connect recipient balance.`
        );
      }
      await onRefreshProfile?.();
    } catch (err) {
      setWithdrawError((err as Error).message);
    } finally {
      setWithdrawing(false);
    }
  };

  const handleConnectOnboarding = async () => {
    setConnectLoading(true);
    setConnectNotice(null);
    setWithdrawError(null);
    try {
      const res = await apiRequest<{
        accountId: string;
        onboardingUrl: string | null;
        payoutsEnabled: boolean;
      }>('/api/stripe/connect', {
        method: 'POST',
        body: JSON.stringify({ returnView: 'vault', preferRole: 'collector' }),
      });
      if (res.onboardingUrl) {
        window.location.assign(res.onboardingUrl);
        return;
      }
      await onRefreshProfile?.();
      setConnectNotice(
        res.payoutsEnabled
          ? 'Stripe Connect recipient transfers are active.'
          : 'Stripe Connect account linked. Finish Stripe-hosted onboarding to activate transfers.'
      );
    } catch (err) {
      setWithdrawError((err as Error).message);
    } finally {
      setConnectLoading(false);
    }
  };

  const handleAddressSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAddress(true);
    try {
      await onSaveAddress(addressDraft);
      setEditingAddress(false);
    } finally {
      setSavingAddress(false);
    }
  };

  if (activeSection === 'shipments') {
    return (
      <div className="space-y-8">
        {/* Shipping Overview & Address Header */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="font-display font-bold text-2xl text-slate-100">
                  Physical Asset Fulfillment
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Every physical request automatically verifies live TCGplayer stock, places a
                  procurement order, and generates a partner carrier shipping label.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingAddress(!editingAddress)}
                className="px-3.5 py-2 rounded-lg border border-slate-700 hover:border-slate-600 text-xs font-medium text-slate-200 whitespace-nowrap"
              >
                {editingAddress ? 'Cancel' : 'Edit Address'}
              </button>
            </div>

            {!editingAddress ? (
              <div className="p-4 bg-[#090C12] border border-slate-800 rounded-lg flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <MapPin className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  {user.shippingAddress ? (
                    <div className="text-xs text-slate-300 space-y-0.5">
                      <p className="font-semibold text-slate-100">
                        {user.shippingAddress.fullName}
                      </p>
                      <p>{user.shippingAddress.line1}</p>
                      {user.shippingAddress.line2 && <p>{user.shippingAddress.line2}</p>}
                      <p>
                        {user.shippingAddress.city}, {user.shippingAddress.state}{' '}
                        {user.shippingAddress.postalCode} · {user.shippingAddress.country}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-400">
                      No shipping address saved yet. Add an address or verify your account.
                    </p>
                  )}
                </div>

                <span
                  className={`text-xs font-medium whitespace-nowrap ${
                    user.kycStatus === 'verified'
                      ? 'text-emerald-400'
                      : user.kycStatus === 'pending'
                        ? 'text-amber-400'
                        : 'text-rose-400'
                  }`}
                >
                  KYC: {user.kycStatus}
                </span>
              </div>
            ) : (
              <form onSubmit={handleAddressSave} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={addressDraft.fullName}
                    onChange={(e) => setAddressDraft({ ...addressDraft, fullName: e.target.value })}
                    placeholder="Full Name"
                    className="px-3 py-2 bg-[#090C12] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={addressDraft.line1}
                    onChange={(e) => setAddressDraft({ ...addressDraft, line1: e.target.value })}
                    placeholder="Street Address"
                    className="px-3 py-2 bg-[#090C12] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    value={addressDraft.city}
                    onChange={(e) => setAddressDraft({ ...addressDraft, city: e.target.value })}
                    placeholder="City"
                    className="px-3 py-2 bg-[#090C12] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={addressDraft.state}
                    onChange={(e) => setAddressDraft({ ...addressDraft, state: e.target.value })}
                    placeholder="State"
                    className="px-3 py-2 bg-[#090C12] border border-slate-800 rounded-lg text-xs text-slate-100 outline-none"
                  />
                  <input
                    type="text"
                    required
                    value={addressDraft.postalCode}
                    onChange={(e) =>
                      setAddressDraft({ ...addressDraft, postalCode: e.target.value })
                    }
                    placeholder="ZIP"
                    className="px-3 py-2 bg-[#090C12] border border-slate-800 rounded-lg text-xs font-mono text-slate-100 outline-none"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingAddress}
                  className="py-2 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium"
                >
                  {savingAddress ? 'Saving...' : 'Save Shipping Address'}
                </button>
              </form>
            )}
          </div>

          <div className="lg:col-span-5 bg-[#111622] border border-slate-800 rounded-xl overflow-hidden flex flex-col">
            <img
              src={FULFILLMENT_KIT_IMG}
              alt="Rigid toploader and protective mailer fulfillment"
              className="w-full h-44 object-cover"
              referrerPolicy="no-referrer"
            />
            <div className="p-4 flex items-center justify-between text-xs text-slate-400">
              <span>Rigid Toploader + Archival Seal</span>
              <span className="font-mono text-slate-200">USPS / UPS Insured</span>
            </div>
          </div>
        </section>

        {/* Shipments Table */}
        <section className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
            <h3 className="font-display font-semibold text-base text-slate-100">
              Your Shipment Orders ({shipments.length})
            </h3>
            <span className="text-xs text-slate-400">Live Carrier & TCGplayer Sync</span>
          </div>

          {shipments.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-400">
              No physical shipments requested yet. Rip a pack and click Ship Card to generate your
              first label.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-slate-400 border-b border-slate-800 bg-[#0D111A]">
                    <th className="text-left px-6 py-3 font-medium">Card Asset</th>
                    <th className="text-left px-4 py-3 font-medium">TCGplayer Order</th>
                    <th className="text-left px-4 py-3 font-medium">Carrier & Tracking</th>
                    <th className="text-left px-4 py-3 font-medium">Status</th>
                    <th className="text-right px-6 py-3 font-medium">Label</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {shipments.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-900/40">
                      <td className="px-6 py-3.5">
                        <p className="font-medium text-slate-100">{s.card.name}</p>
                        <p className="text-slate-400">
                          {s.card.setName} · {formatUsd(s.card.marketPriceCents)}
                        </p>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-slate-300">
                        <p>{s.tcgpOrderId}</p>
                        <p className="text-emerald-400 text-[11px]">Stock Verified</p>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-slate-300">
                        <p>{s.carrier}</p>
                        <p className="text-slate-400 text-[11px]">{s.trackingNumber}</p>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className="text-emerald-400 font-medium">
                          {SHIPMENT_STATUS_LABELS[s.status]}
                        </span>
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <button
                          type="button"
                          onClick={() => onInspectLabel(s)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 text-slate-200 font-medium transition-colors"
                        >
                          <Printer className="w-3.5 h-3.5" />
                          Inspect Label
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  return (
    <div className="space-y-10">
      {/* Real-Time Balance, KYC & $5 Min Withdrawal Grid */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Wallet Balance & KYC Status */}
        <div className="lg:col-span-5 bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-6">
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Real-Time Wallet Balance</span>
              <span className="font-mono">{user.email}</span>
            </div>
            <p className="font-mono font-bold text-4xl text-slate-50">
              {formatUsd(user.balanceCents)}
            </p>
            <p className="text-xs text-slate-400">
              Minimum withdrawal limit: <span className="font-mono text-slate-200">$5.00</span> ·
              Instant buybacks credit 100% of TCGplayer market value.
            </p>
          </div>

          {(user.clawbackDebtCents || 0) > 0 && (
            <div className="p-3.5 rounded-lg bg-rose-950/50 border border-rose-700/60 text-xs text-rose-200 leading-relaxed space-y-1">
              <p className="font-semibold">Outstanding refund/dispute balance: {formatUsd(user.clawbackDebtCents || 0)}</p>
              <p>
                Wallet rips and cash withdrawals are paused until this balance is repaid. New wallet deposits automatically repay it first.
              </p>
            </div>
          )}

          <div className="p-4 bg-[#090C12] border border-slate-800 rounded-lg space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-slate-100">Stripe Connect Payouts</p>
                <p className="text-[11px] text-slate-400">
                  {user.connectPayoutsEnabled
                    ? 'Recipient transfers active — verified by Stripe.'
                    : user.stripeConnectAccountId
                      ? 'Onboarding incomplete — finish Stripe-hosted verification to receive transfers.'
                      : 'Connect a Stripe recipient account to withdraw cash buybacks.'}
                </p>
              </div>
              <span
                className={`text-[11px] font-mono px-2 py-0.5 rounded ${
                  user.connectPayoutsEnabled
                    ? 'bg-emerald-950/60 text-emerald-300'
                    : 'bg-amber-950/60 text-amber-300'
                }`}
              >
                {user.connectPayoutsEnabled ? 'ACTIVE' : 'SETUP NEEDED'}
              </span>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={connectLoading}
                onClick={handleConnectOnboarding}
                className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-medium disabled:opacity-50"
              >
                {connectLoading
                  ? 'Opening Stripe...'
                  : user.connectPayoutsEnabled
                    ? 'Manage / Re-check Stripe'
                    : 'Set up Stripe Payouts'}
              </button>
              {onRefreshProfile && (
                <button
                  type="button"
                  onClick={() => onRefreshProfile()}
                  className="px-3 py-1.5 rounded-lg border border-slate-800 text-slate-400 hover:text-slate-200 text-xs"
                >
                  Refresh status
                </button>
              )}
            </div>
            {connectNotice && <p className="text-[11px] text-emerald-300">{connectNotice}</p>}
          </div>

          <div className="p-4 bg-[#090C12] border border-slate-800 rounded-lg flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              {user.kycStatus === 'verified' ? (
                <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0" />
              ) : (
                <ShieldAlert className="w-5 h-5 text-amber-400 shrink-0" />
              )}
              <div>
                <p className="text-xs font-semibold text-slate-100">
                  Verification Status:{' '}
                  <span
                    className={
                      user.kycStatus === 'verified' ? 'text-emerald-400' : 'text-amber-400'
                    }
                  >
                    {user.kycStatus.toUpperCase()}
                  </span>
                </p>
                <p className="text-[11px] text-slate-400">
                  {user.kycStatus === 'verified'
                    ? 'Unlocked for $5+ Stripe withdrawals and physical shipping.'
                    : user.kycStatus === 'pending'
                      ? 'Verification submitted and currently under compliance review.'
                      : 'Required before withdrawing or shipping physical cards.'}
                </p>
              </div>
            </div>

            {user.kycStatus !== 'verified' && user.kycStatus !== 'pending' && (
              <button
                type="button"
                onClick={() => onOpenAuth('kyc')}
                className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-semibold whitespace-nowrap"
              >
                Verify Now
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              onClick={onOpenDeposit}
              className="w-full py-2.5 px-4 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-sm font-medium transition-colors flex items-center justify-center gap-2"
            >
              <CreditCard className="w-4 h-4 text-rose-400" />
              Deposit Funds via Stripe
            </button>

            {testCreditsEnabled && onMintTestCredit && (
              <div className="grid grid-cols-3 gap-2">
                {[500, 2500, 10000].map((amt) => (
                  <button
                    key={amt}
                    type="button"
                    onClick={() => onMintTestCredit(amt)}
                    className="py-2 px-2 rounded-lg border border-amber-700/60 bg-amber-950/25 hover:bg-amber-950/50 text-amber-200 text-xs font-mono font-medium transition-colors whitespace-nowrap"
                  >
                    +{formatUsd(amt)} Test
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* $5 Minimum Withdrawal Form & History */}
        <div className="lg:col-span-7 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="font-display font-semibold text-lg text-slate-100">
                Withdraw Funds via Stripe
              </h3>
              <p className="text-xs text-slate-400">
                $5.00 minimum per payout, paid via Stripe Connect transfer to your recipient balance (requires verified KYC and active Stripe onboarding).
              </p>
            </div>
            <ArrowDownLeft className="w-5 h-5 text-emerald-400" />
          </div>

          <form onSubmit={handleWithdrawSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-4">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Amount (USD, min $5.00)
              </label>
              <input
                type="number"
                step="0.01"
                min="5"
                value={withdrawAmountDollars}
                onChange={(e) => setWithdrawAmountDollars(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#090C12] border border-slate-800 focus:border-emerald-500 rounded-lg text-sm font-mono text-slate-100 outline-none"
              />
            </div>
            <div className="sm:col-span-5">
              <label className="block text-xs font-medium text-slate-300 mb-1">
                Payout Destination
              </label>
              <input
                type="text"
                required
                value={destinationLabel}
                onChange={(e) => setDestinationLabel(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#090C12] border border-slate-800 focus:border-emerald-500 rounded-lg text-sm text-slate-100 outline-none"
              />
            </div>
            <div className="sm:col-span-3 flex items-end">
              <button
                type="submit"
                disabled={withdrawing}
                className="w-full py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                {withdrawing ? 'Sending...' : 'Withdraw'}
              </button>
            </div>
          </form>

          {withdrawError && (
            <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
              {withdrawError}
            </div>
          )}
          {withdrawSuccess && (
            <div className="p-3 rounded-lg bg-emerald-950/50 border border-emerald-800/70 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              {withdrawSuccess}
            </div>
          )}

          <div className="border-t border-slate-800 pt-4">
            <p className="text-xs font-medium text-slate-300 mb-2">Recent Stripe Payouts</p>
            {withdrawals.length === 0 ? (
              <p className="text-xs text-slate-500">No withdrawals initiated yet.</p>
            ) : (
              <div className="space-y-2 max-h-40 overflow-y-auto">
                {withdrawals.map((w) => (
                  <div
                    key={w.id}
                    className="text-xs py-1.5 border-b border-slate-800/60 last:border-0 space-y-0.5"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <span className="font-medium text-slate-200">{w.destinationLabel}</span>
                        {w.stripeTransferId && (
                          <span className="text-slate-500 font-mono ml-2">{w.stripeTransferId}</span>
                        )}
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={
                            w.status === 'completed'
                              ? 'text-emerald-400'
                              : w.status === 'failed'
                                ? 'text-rose-400'
                                : 'text-amber-300'
                          }
                        >
                          {w.status}
                        </span>
                        <span className="font-mono font-semibold text-slate-100">
                          {formatUsd(w.amountCents)}
                        </span>
                      </div>
                    </div>
                    {w.status === 'failed' && w.failureReason && (
                      <p className="text-[11px] text-rose-300/90">Refunded to wallet: {w.failureReason}</p>
                    )}
                    {w.status === 'processing' && (
                      <p className="text-[11px] text-amber-300/80">Awaiting Stripe transfer confirmation.</p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Vaulted Cards Grid */}
      <section className="space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-4">
          <div>
            <h2 className="font-display font-bold text-xl text-slate-100">
              Your Collected Vault ({pulls.length} Rips)
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Tilt any card to inspect its holographic foil, sell for instant market value, or
              ship physically.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#111622] border border-slate-800 rounded-lg">
            {(['active', 'sold', 'all'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                onClick={() => setVaultFilter(tab)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  vaultFilter === tab
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tab === 'active' ? 'In Vault' : tab === 'sold' ? 'Sold Back' : 'All History'}
              </button>
            ))}
          </div>
        </div>

        {filteredPulls.length === 0 ? (
          <div className="py-12 text-center bg-[#111622] border border-slate-800 rounded-xl text-sm text-slate-400">
            No cards in this view yet. Head to the Rip Arena to open a $1.00 pack.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
            {filteredPulls.map((pull) => {
              const isFreePlayPull =
                pull.pullKind === 'free_play' || pull.paymentSource === 'free_play';
              const claimCents = pull.claimPriceCents ?? pull.card.marketPriceCents;
              const claimable = isFreePlayPull && pull.status === 'unclaimed';
              const owned = pull.status === 'pulled' || pull.status === 'vaulted';
              return (
                <div
                  key={pull.id}
                  className={`bg-[#111622] border rounded-xl p-4 flex flex-col items-center space-y-4 ${
                    claimable ? 'border-amber-500/40' : 'border-slate-800'
                  }`}
                >
                  <div className="relative w-full flex justify-center">
                    <HoloCard card={pull.card} flipped={true} size="compact" />
                    {isFreePlayPull && (
                      <span className="absolute top-0 left-0 px-2 py-0.5 rounded-md bg-emerald-600/90 text-white text-[10px] font-semibold tracking-wide">
                        Free Play
                      </span>
                    )}
                  </div>

                  <div className="w-full space-y-2">
                    <div>
                      <p className="font-semibold text-sm text-slate-100 truncate">
                        {pull.card.name}
                      </p>
                      <p className="text-xs text-slate-400 truncate">
                        {pull.setName} · {pull.card.rarityLabel}
                      </p>
                    </div>

                    <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-800/80">
                      <span className="text-slate-400">
                        {claimable ? 'Claim Price (Market)' : 'Market Value'}
                      </span>
                      <span className="font-mono font-semibold text-emerald-400">
                        {formatUsd(claimable ? claimCents : pull.card.marketPriceCents)}
                      </span>
                    </div>

                    {claimable ? (
                      <div className="space-y-1.5 pt-1">
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            disabled={
                              resolvingAction || user.balanceCents < claimCents
                            }
                            onClick={() => onClaimFreePlayWallet(pull.id)}
                            className="py-2 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-[11px] font-semibold transition-colors whitespace-nowrap"
                          >
                            Wallet {formatUsd(claimCents)}
                          </button>
                          <button
                            type="button"
                            disabled={resolvingAction || claimCents < 50}
                            onClick={() => onClaimFreePlayStripe(pull)}
                            className="py-2 px-2 rounded-lg bg-slate-100 hover:bg-white disabled:opacity-40 text-slate-950 text-[11px] font-semibold transition-colors whitespace-nowrap"
                          >
                            {claimCents < 50 ? 'Min $0.50' : 'Stripe'}
                          </button>
                        </div>
                        <p className="text-[10px] text-center text-amber-300/90">
                          Unclaimed Free Play · Not owned until claimed
                        </p>
                      </div>
                    ) : owned ? (
                      isFreePlayPull ? (
                        <div className="space-y-1.5 pt-1">
                          <button
                            type="button"
                            disabled={resolvingAction}
                            onClick={() => onShipPull(pull.id)}
                            className="w-full py-2 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <Package className="w-3.5 h-3.5" />
                            Ship Claimed Card
                          </button>
                          <p className="text-[10px] text-center text-slate-500">
                            Claimed Free Play · No buyback
                          </p>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <button
                            type="button"
                            disabled={resolvingAction}
                            onClick={() => onSellPull(pull.id)}
                            className="py-2 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            Sell {formatUsd(pull.card.marketPriceCents)}
                          </button>
                          <button
                            type="button"
                            disabled={resolvingAction}
                            onClick={() => onShipPull(pull.id)}
                            className="py-2 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-medium transition-colors flex items-center justify-center gap-1 whitespace-nowrap"
                          >
                            <Package className="w-3.5 h-3.5" />
                            Ship
                          </button>
                        </div>
                      )
                    ) : (
                      <div className="text-center py-1.5 text-xs font-medium text-slate-400 bg-[#090C12] rounded-lg border border-slate-800">
                        {pull.status === 'sold_back'
                          ? 'Credited to Balance'
                          : pull.status === 'shipping_requested'
                            ? 'Label Generated'
                            : pull.status === 'shipped'
                              ? 'In Transit'
                              : pull.status === 'revoked'
                                ? 'Revoked (Refunded / Disputed)'
                                : 'Delivered'}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
