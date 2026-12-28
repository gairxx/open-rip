import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  DollarSign,
  Lock,
  Printer,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Truck,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type { AdminOverview, MonthlyMetric, ShipmentOrder } from '../types/app';

interface AdminDashboardProps {
  adminAuthenticated: boolean;
  onAdminAuthenticated: () => void;
  onAdminLogout: () => void;
  onInspectLabel: (shipment: ShipmentOrder) => void;
  onSolvencyChanged: () => void;
  testCreditsEnabled?: boolean;
}

export const AdminDashboard: React.FC<AdminDashboardProps> = ({
  adminAuthenticated,
  onAdminAuthenticated,
  onAdminLogout,
  onInspectLabel,
  onSolvencyChanged,
  testCreditsEnabled,
}) => {
  const [adminConfigured, setAdminConfigured] = useState<boolean | null>(null);
  const [envOverride, setEnvOverride] = useState(false);
  const [claimEnabled, setClaimEnabled] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [activeTab, setActiveTab] = useState<'analytics' | 'logistics' | 'kyc' | 'liquidity'>(
    'analytics'
  );
  const [hoveredMonth, setHoveredMonth] = useState<MonthlyMetric | null>(null);

  const [liquidityAmountDollars, setLiquidityAmountDollars] = useState('500');
  const [liquidityError, setLiquidityError] = useState<string | null>(null);
  const [updatingLiquidity, setUpdatingLiquidity] = useState(false);

  useEffect(() => {
    if (adminAuthenticated) return;
    apiRequest<{ configured: boolean; envOverride: boolean; claimEnabled: boolean }>(
      '/api/auth/admin-status'
    )
      .then((res) => {
        setAdminConfigured(res.configured);
        setEnvOverride(res.envOverride);
        setClaimEnabled(res.claimEnabled);
      })
      .catch(() => setAdminConfigured(true));
  }, [adminAuthenticated]);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await apiRequest<AdminOverview>('/api/admin/overview');
      setOverview(data);
    } catch (err) {
      setAuthError((err as Error).message);
      onAdminLogout();
    } finally {
      setLoadingOverview(false);
    }
  }, [onAdminLogout]);

  useEffect(() => {
    if (adminAuthenticated) {
      loadOverview();
    }
  }, [adminAuthenticated, loadOverview]);

  const isClaim = adminConfigured === false && claimEnabled;

  const handleAdminAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthLoading(true);
    setAuthError(null);
    try {
      const endpoint = isClaim ? '/api/auth/admin-claim' : '/api/auth/admin-login';
      await apiRequest(endpoint, {
        method: 'POST',
        body: JSON.stringify({ password: passwordInput }),
      });
      setPasswordInput('');
      onAdminAuthenticated();
    } catch (err) {
      setAuthError((err as Error).message);
    } finally {
      setAuthLoading(false);
    }
  };

  const handleLiquidityMutation = async (action: 'deposit' | 'withdraw') => {
    if (!adminAuthenticated) return;
    setLiquidityError(null);
    const amountCents = Math.round(Number(liquidityAmountDollars) * 100);
    if (!Number.isFinite(amountCents) || amountCents <= 0) {
      setLiquidityError('Enter a valid positive USD amount.');
      return;
    }
    setUpdatingLiquidity(true);
    try {
      await apiRequest('/api/admin/liquidity', {
        method: 'POST',
        body: JSON.stringify({ action, amountCents }),
      });
      await loadOverview();
      onSolvencyChanged();
    } catch (err) {
      setLiquidityError((err as Error).message);
    } finally {
      setUpdatingLiquidity(false);
    }
  };

  const handleKycDecision = async (userId: string, decision: 'verified' | 'rejected') => {
    if (!adminAuthenticated) return;
    await apiRequest(`/api/admin/kyc/${userId}`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
    await loadOverview();
  };

  const handleGrantTestCredit = async (userId: string, amountCents = 2500) => {
    if (!adminAuthenticated || !testCreditsEnabled) return;
    await apiRequest(`/api/admin/test-credit/${userId}`, {
      method: 'POST',
      body: JSON.stringify({ amountCents }),
    });
    await loadOverview();
    onSolvencyChanged();
  };

  const handleShipmentStatus = async (
    shipmentId: string,
    status: ShipmentOrder['status']
  ) => {
    if (!adminAuthenticated) return;
    await apiRequest(`/api/admin/shipments/${shipmentId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await loadOverview();
  };

  if (!adminAuthenticated) {
    return (
      <div className="max-w-md mx-auto my-8 bg-[#111622] border border-slate-800 rounded-xl p-6 sm:p-8 space-y-5">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-lg bg-slate-800 border border-slate-700">
            <Lock className="w-5 h-5 text-rose-400" />
          </div>
          <div>
            <h2 className="font-display font-bold text-lg text-slate-100">
              {isClaim ? 'Claim Operator Admin Access' : 'Admin Console Sign In'}
            </h2>
            <p className="text-xs text-slate-400">
              {isClaim
                ? 'First-run DEV setup: create the administrator passcode for this vault.'
                : envOverride
                  ? 'Protected by server ADMIN_PASSCODE secret.'
                  : adminConfigured === false
                    ? 'Admin access is not configured. Set the ADMIN_PASSCODE server secret.'
                    : 'Enter your administrator passcode to manage logistics and solvency.'}
            </p>
          </div>
        </div>

        <form onSubmit={handleAdminAuth} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-300 mb-1.5">
              {isClaim ? 'Choose Admin Passcode (min 8 chars)' : 'Admin Passcode'}
            </label>
            <input
              type="password"
              required
              minLength={isClaim ? 8 : 1}
              value={passwordInput}
              onChange={(e) => setPasswordInput(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-3.5 py-2.5 bg-[#090C12] border border-slate-800 focus:border-rose-500 rounded-lg text-sm text-slate-100 outline-none"
            />
          </div>

          {authError && (
            <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
              {authError}
            </div>
          )}

          <button
            type="submit"
            disabled={authLoading}
            className="w-full py-2.5 px-4 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-sm font-medium transition-colors"
          >
            {authLoading
              ? 'Verifying...'
              : isClaim
                ? 'Initialize Admin Access'
                : 'Unlock Admin Dashboard'}
          </button>
        </form>
      </div>
    );
  }

  if (loadingOverview && !overview) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-28 bg-[#111622] border border-slate-800 rounded-xl animate-pulse" />
          ))}
        </div>
        <div className="h-80 bg-[#111622] border border-slate-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  if (!overview) return null;

  const { solvency, kpis, monthlyHistory } = overview;
  const maxMonthGross = Math.max(100, ...monthlyHistory.map((m) => m.grossSalesCents));
  const grail30kUnlocked = solvency.maxAffordableCardCents >= 3_000_000;

  return (
    <div className="space-y-8">
      {/* Header & Section Tabs */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-slate-800 pb-5">
        <div>
          <h1 className="font-display font-bold text-2xl text-slate-50">
            Operations, Solvency & Logistics Console
          </h1>
          <p className="text-xs text-slate-400 mt-1">
            Real-time treasury solvency governance, monthly revenue analytics, TCGplayer order
            fulfillment, and KYC compliance.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#111622] border border-slate-800 rounded-lg">
            {(
              [
                ['analytics', 'Revenue & Trends'],
                ['liquidity', 'Liquidity & Solvency'],
                ['logistics', `Logistics (${overview.shipments.length})`],
                ['kyc', `Verifications (${kpis.pendingKycCount})`],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setActiveTab(key)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  activeTab === key
                    ? 'bg-slate-800 text-white'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onAdminLogout}
            className="px-3 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-300 whitespace-nowrap"
          >
            Lock Console
          </button>
        </div>
      </div>

      {/* Top 4 KPI Cards */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Gross Pack Revenue</span>
            <DollarSign className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="font-mono font-bold text-2xl text-slate-50">
            {formatUsd(kpis.totalGrossSalesCents)}
          </p>
          <p className="text-xs text-slate-400 font-mono">
            {kpis.totalRips.toLocaleString()} rips @ $1.00
          </p>
        </div>

        <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Net Operating Profit</span>
            <TrendingUp className="w-4 h-4 text-emerald-400" />
          </div>
          <p className="font-mono font-bold text-2xl text-emerald-400">
            {formatUsd(kpis.totalNetProfitCents)}
          </p>
          <p className="text-xs text-slate-400 font-mono">
            {((kpis.totalNetProfitCents / Math.max(1, kpis.totalGrossSalesCents)) * 100).toFixed(1)}
            % margin
          </p>
        </div>

        <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Max Pullable Card Cap</span>
            {grail30kUnlocked ? (
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
            ) : (
              <ShieldAlert className="w-4 h-4 text-amber-400" />
            )}
          </div>
          <p className="font-mono font-bold text-2xl text-slate-50">
            {formatUsd(solvency.maxAffordableCardCents)}
          </p>
          <p className={`text-xs font-medium ${grail30kUnlocked ? 'text-emerald-400' : 'text-amber-400'}`}>
            $30,000 Grail: {grail30kUnlocked ? 'Solvent & Unlocked' : 'Blocked by Solvency Guard'}
          </p>
        </div>

        <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-400">
            <span>Fulfillment & KYC Queue</span>
            <Truck className="w-4 h-4 text-rose-400" />
          </div>
          <p className="font-mono font-bold text-2xl text-slate-50">
            {kpis.activeShipments} / {kpis.pendingKycCount}
          </p>
          <p className="text-xs text-slate-400">
            Active shipments · Pending KYC reviews
          </p>
        </div>
      </section>

      {/* TAB 1: Unified 4-Visualization Operations & Analytics View */}
      {activeTab === 'analytics' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Visualization 1: Monthly Revenue Trends & Net Profit */}
            <div className="lg:col-span-8 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="font-display font-semibold text-lg text-slate-100">
                    Monthly Revenue Trends & Net Profit
                  </h2>
                  <p className="text-xs text-slate-400">
                    Gross $1 pack revenue vs. buyback/fulfillment outflows and net margin across
                    trailing months.
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-300">
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-slate-500 inline-block" />
                    Gross Sales
                  </span>
                  <span className="flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500 inline-block" />
                    Net Profit
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3 bg-[#090C12] border border-slate-800 rounded-lg text-xs">
                {(() => {
                  const m = hoveredMonth ?? monthlyHistory[monthlyHistory.length - 1];
                  return (
                    <>
                      <div>
                        <span className="text-slate-400">Period</span>
                        <p className="font-mono font-semibold text-slate-100">{m.month}</p>
                      </div>
                      <div>
                        <span className="text-slate-400">Gross Revenue</span>
                        <p className="font-mono font-semibold text-slate-100">
                          {formatUsd(m.grossSalesCents)}
                        </p>
                      </div>
                      <div>
                        <span className="text-slate-400">Payouts & Fulfillment</span>
                        <p className="font-mono font-semibold text-amber-400">
                          {formatUsd(m.buybackAndFulfillmentCents)}
                        </p>
                      </div>
                      <div>
                        <span className="text-slate-400">Net Profit</span>
                        <p className="font-mono font-semibold text-emerald-400">
                          {formatUsd(m.netProfitCents)}
                        </p>
                      </div>
                    </>
                  );
                })()}
              </div>

              <div className="w-full overflow-x-auto">
                <svg viewBox="0 0 640 230" className="w-full min-w-[480px] h-56">
                  {[0, 0.25, 0.5, 0.75, 1].map((pct) => {
                    const y = 195 - pct * 165;
                    return (
                      <g key={pct}>
                        <line
                          x1={48}
                          y1={y}
                          x2={620}
                          y2={y}
                          stroke="rgba(148,163,184,0.12)"
                          strokeDasharray="3 3"
                        />
                        <text
                          x={40}
                          y={y + 4}
                          textAnchor="end"
                          fill="#64748b"
                          fontSize="10"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          ${Math.round((maxMonthGross * pct) / 100)}
                        </text>
                      </g>
                    );
                  })}

                  {monthlyHistory.map((m, idx) => {
                    const groupWidth = (620 - 60) / monthlyHistory.length;
                    const xBase = 64 + idx * groupWidth;
                    const grossH = Math.max(4, (m.grossSalesCents / maxMonthGross) * 165);
                    const profitH = Math.max(4, (m.netProfitCents / maxMonthGross) * 165);
                    const isHovered = hoveredMonth?.month === m.month;

                    return (
                      <g
                        key={m.month}
                        onMouseEnter={() => setHoveredMonth(m)}
                        onMouseLeave={() => setHoveredMonth(null)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={xBase}
                          y={20}
                          width={groupWidth - 10}
                          height={185}
                          fill={isHovered ? 'rgba(255,255,255,0.03)' : 'transparent'}
                          rx={6}
                        />
                        <rect
                          x={xBase + 10}
                          y={195 - grossH}
                          width={22}
                          height={grossH}
                          rx={4}
                          fill={isHovered ? '#94a3b8' : '#475569'}
                        />
                        <rect
                          x={xBase + 36}
                          y={195 - profitH}
                          width={22}
                          height={profitH}
                          rx={4}
                          fill={isHovered ? '#34d399' : '#10b981'}
                        />
                        <text
                          x={xBase + 33}
                          y={216}
                          textAnchor="middle"
                          fill={isHovered ? '#f8fafc' : '#94a3b8'}
                          fontSize="11"
                          fontFamily="Manrope, sans-serif"
                        >
                          {m.label}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>

            {/* Visualization 2: User Verification Statuses (KYC Donut Chart) */}
            <div className="lg:col-span-4 bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col justify-between space-y-5">
              <div>
                <h3 className="font-display font-semibold text-base text-slate-100">
                  User Verification Statuses
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  Account KYC distribution governing $5+ payouts and physical shipping.
                </p>
              </div>

              {(() => {
                const counts = {
                  verified: overview.users.filter((u) => u.kycStatus === 'verified').length,
                  pending: overview.users.filter((u) => u.kycStatus === 'pending').length,
                  unverified: overview.users.filter((u) => u.kycStatus === 'unverified').length,
                  rejected: overview.users.filter((u) => u.kycStatus === 'rejected').length,
                };
                const total = Math.max(1, overview.users.length);
                const radius = 52;
                const circumference = 2 * Math.PI * radius;
                const segments = [
                  { key: 'verified', label: 'Verified', count: counts.verified, color: '#10b981' },
                  { key: 'pending', label: 'Pending Review', count: counts.pending, color: '#f59e0b' },
                  { key: 'unverified', label: 'Unverified', count: counts.unverified, color: '#64748b' },
                  { key: 'rejected', label: 'Rejected', count: counts.rejected, color: '#e11d48' },
                ];
                let offsetAcc = 0;

                return (
                  <div className="space-y-5">
                    <div className="flex items-center justify-center">
                      <svg viewBox="0 0 140 140" className="w-36 h-36">
                        <circle
                          cx={70}
                          cy={70}
                          r={radius}
                          fill="transparent"
                          stroke="#1e293b"
                          strokeWidth={16}
                        />
                        {segments.map((seg) => {
                          if (seg.count === 0) return null;
                          const dash = (seg.count / total) * circumference;
                          const dashOffset = -offsetAcc;
                          offsetAcc += dash;
                          return (
                            <circle
                              key={seg.key}
                              cx={70}
                              cy={70}
                              r={radius}
                              fill="transparent"
                              stroke={seg.color}
                              strokeWidth={16}
                              strokeDasharray={`${dash} ${circumference - dash}`}
                              strokeDashoffset={dashOffset}
                              transform="rotate(-90 70 70)"
                            />
                          );
                        })}
                        <text
                          x={70}
                          y={67}
                          textAnchor="middle"
                          fill="#f8fafc"
                          fontSize="18"
                          fontWeight="700"
                          fontFamily="JetBrains Mono, monospace"
                        >
                          {overview.users.length}
                        </text>
                        <text
                          x={70}
                          y={83}
                          textAnchor="middle"
                          fill="#94a3b8"
                          fontSize="10"
                          fontFamily="Manrope, sans-serif"
                        >
                          Accounts
                        </text>
                      </svg>
                    </div>

                    <div className="space-y-2 text-xs">
                      {segments.map((seg) => (
                        <div key={seg.key} className="flex items-center justify-between">
                          <span className="flex items-center gap-2 text-slate-300">
                            <span
                              className="w-2.5 h-2.5 rounded-sm inline-block"
                              style={{ backgroundColor: seg.color }}
                            />
                            {seg.label}
                          </span>
                          <span className="font-mono font-semibold text-slate-100">
                            {seg.count} ({Math.round((seg.count / total) * 100)}%)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })()}

              <button
                type="button"
                onClick={() => setActiveTab('kyc')}
                className="w-full py-2 px-3 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 transition-colors"
              >
                Review Pending Verifications
              </button>
            </div>
          </div>

          {/* Second Row: Visualization 3 (Active Shipping Labels) & Visualization 4 (Real-Time Liquidity Monitor) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Visualization 3: Active Shipping Labels & Fulfillment Pipeline */}
            <div className="lg:col-span-6 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display font-semibold text-base text-slate-100">
                    Active Shipping Labels & Logistics Pipeline
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Real-time partner carrier labels and TCGplayer procurement status.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('logistics')}
                  className="text-xs font-medium text-rose-400 hover:underline whitespace-nowrap"
                >
                  Manage Queue
                </button>
              </div>

              {(() => {
                const stages = [
                  { key: 'label_generated', label: 'Label Generated', color: 'bg-amber-500' },
                  { key: 'tcgp_ordered', label: 'TCGplayer Sourced', color: 'bg-sky-500' },
                  { key: 'in_transit', label: 'In Transit', color: 'bg-indigo-500' },
                  { key: 'delivered', label: 'Delivered', color: 'bg-emerald-500' },
                ] as const;
                const maxCount = Math.max(
                  1,
                  ...stages.map((st) => overview.shipments.filter((s) => s.status === st.key).length)
                );

                return (
                  <div className="space-y-3">
                    {stages.map((st) => {
                      const count = overview.shipments.filter((s) => s.status === st.key).length;
                      const pct = Math.round((count / maxCount) * 100);
                      return (
                        <div key={st.key} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span className="text-slate-300">{st.label}</span>
                            <span className="font-mono font-semibold text-slate-100">{count}</span>
                          </div>
                          <div className="w-full h-2 bg-[#090C12] rounded-full overflow-hidden">
                            <div
                              className={`h-full ${st.color} rounded-full transition-all`}
                              style={{ width: `${Math.max(4, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              <div className="border-t border-slate-800 pt-3 space-y-2">
                <p className="text-xs font-medium text-slate-300">Latest Generated Labels</p>
                {overview.shipments.slice(0, 3).map((s) => (
                  <div
                    key={s.id}
                    className="flex items-center justify-between text-xs py-1.5 border-b border-slate-800/60 last:border-0"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-slate-200">{s.labelId}</span>
                      <span className="text-slate-400 ml-2 truncate">{s.card.name}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => onInspectLabel(s)}
                      className="text-rose-400 hover:underline font-medium shrink-0 ml-2"
                    >
                      View Label
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Visualization 4: Real-Time Liquidity & Solvency Monitor */}
            <div className="lg:col-span-6 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="font-display font-semibold text-base text-slate-100">
                    Real-Time Liquidity & Solvency Monitor
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Coverage ratio:{' '}
                    <strong className="font-mono text-emerald-400">
                      {solvency.solvencyRatio}x
                    </strong>{' '}
                    reserves vs. active user & fulfillment liabilities.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('liquidity')}
                  className="text-xs font-medium text-rose-400 hover:underline whitespace-nowrap"
                >
                  Adjust Capital
                </button>
              </div>

              {/* Stacked Liquidity Allocation Bar */}
              {(() => {
                const total = Math.max(1, solvency.treasuryReserveCents);
                const liabPct = Math.min(100, (solvency.totalLiabilitiesCents / total) * 100);
                const bufPct = Math.min(
                  100 - liabPct,
                  (solvency.safetyBufferCents / total) * 100
                );
                const availPct = Math.max(0, 100 - liabPct - bufPct);

                return (
                  <div className="space-y-2">
                    <div className="w-full h-4 bg-[#090C12] rounded-lg overflow-hidden flex border border-slate-800">
                      <div
                        className="bg-amber-500 h-full"
                        style={{ width: `${liabPct}%` }}
                        title="Active Liabilities"
                      />
                      <div
                        className="bg-rose-500 h-full"
                        style={{ width: `${bufPct}%` }}
                        title="Safety Buffer"
                      />
                      <div
                        className="bg-emerald-500 h-full"
                        style={{ width: `${availPct}%` }}
                        title="Available Solvency Headroom"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span className="text-amber-400 font-mono">
                        Liabilities: {formatUsd(solvency.totalLiabilitiesCents)}
                      </span>
                      <span className="text-rose-400 font-mono">
                        Buffer: {formatUsd(solvency.safetyBufferCents)}
                      </span>
                      <span className="text-emerald-400 font-mono">
                        Max Pull Cap: {formatUsd(solvency.maxAffordableCardCents)}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* Per-Set Revenue vs Payout Solvency Table */}
              <div className="border-t border-slate-800 pt-3">
                <p className="text-xs font-medium text-slate-300 mb-2">
                  Per-Set Revenue & Underwriting Caps
                </p>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {(overview.setFinancials || []).map((sf) => (
                    <div
                      key={sf.groupId}
                      className="flex items-center justify-between text-xs py-1.5 border-b border-slate-800/60 last:border-0"
                    >
                      <span className="text-slate-200 truncate max-w-[180px]">
                        {sf.name || `Set #${sf.groupId}`}
                      </span>
                      <div className="flex items-center gap-3 font-mono">
                        <span className="text-slate-400">
                          Rev {formatUsd(sf.collectedRevenueCents)}
                        </span>
                        <span className="text-emerald-400 font-semibold">
                          Cap {formatUsd(sf.effectiveMaxPayoutCents)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Liquidity & Solvency Management */}
      {activeTab === 'liquidity' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
          <div className="lg:col-span-7 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
            <div>
              <h2 className="font-display font-semibold text-lg text-slate-100">
                Platform Solvency & $30,000 Liability Guard
              </h2>
              <p className="text-xs text-slate-400 mt-1">
                Every pack rip dynamically caps the pullable card pool at{' '}
                <code className="font-mono text-slate-200">
                  Treasury Reserve - Liabilities - Safety Buffer
                </code>
                . Cards exceeding that cap cannot be drawn until reserves cover them.
              </p>
            </div>

            <div className="space-y-3 text-xs">
              {[
                ['Platform Treasury Cash Reserve', solvency.treasuryReserveCents, 'text-slate-100'],
                ['Active User Wallet Balances', -solvency.totalUserWalletsCents, 'text-amber-400'],
                [
                  'Unredeemed Vault Card Liability',
                  -solvency.unredeemedVaultLiabilityCents,
                  'text-amber-400',
                ],
                ['Pending Fulfillment Costs', -solvency.pendingFulfillmentCents, 'text-amber-400'],
                ['Mandatory Operating Safety Buffer', -solvency.safetyBufferCents, 'text-rose-400'],
              ].map(([label, val, colorClass]) => (
                <div
                  key={String(label)}
                  className="flex items-center justify-between py-2 border-b border-slate-800/80"
                >
                  <span className="text-slate-300">{label}</span>
                  <span className={`font-mono font-semibold ${colorClass}`}>
                    {formatUsd(Number(val))}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between pt-2 text-sm">
                <span className="font-semibold text-slate-100">Net Max Pullable Card Value</span>
                <span className="font-mono font-bold text-emerald-400">
                  {formatUsd(solvency.maxAffordableCardCents)}
                </span>
              </div>
            </div>
          </div>

          <div className="lg:col-span-5 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
            <div>
              <h3 className="font-display font-semibold text-base text-slate-100">
                Manage Treasury Capital
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                Inject operating capital to unlock higher-tier chase cards or withdraw surplus
                profit safely above active liabilities.
              </p>
            </div>

            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-300">Amount (USD)</label>
              <input
                type="number"
                step="10"
                min="1"
                value={liquidityAmountDollars}
                onChange={(e) => setLiquidityAmountDollars(e.target.value)}
                className="w-full px-3.5 py-2.5 bg-[#090C12] border border-slate-800 focus:border-rose-500 rounded-lg text-sm font-mono text-slate-100 outline-none"
              />

              {liquidityError && (
                <div className="p-3 rounded-lg bg-rose-950/60 border border-rose-800/70 text-xs text-rose-200">
                  {liquidityError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3 pt-1">
                <button
                  type="button"
                  disabled={updatingLiquidity}
                  onClick={() => handleLiquidityMutation('deposit')}
                  className="py-2.5 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors"
                >
                  Inject Capital
                </button>
                <button
                  type="button"
                  disabled={updatingLiquidity}
                  onClick={() => handleLiquidityMutation('withdraw')}
                  className="py-2.5 px-4 rounded-lg border border-slate-700 hover:border-slate-500 text-slate-200 text-xs font-semibold transition-colors"
                >
                  Withdraw Surplus
                </button>
              </div>
            </div>

            <div className="p-4 bg-[#090C12] border border-slate-800 rounded-lg text-xs space-y-1">
              <p className="font-semibold text-slate-200">
                $30,000 Charizard Solvency Simulation
              </p>
              <p className="text-slate-400">
                {grail30kUnlocked
                  ? 'Treasury covers $30,000+ payout obligations. Base Set 1st Ed Charizard is unlocked.'
                  : `Blocked cleanly: requires ${formatUsd(3_000_000 - solvency.maxAffordableCardCents)} more treasury reserve before a $30,000 pull is permitted.`}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Logistics & TCGplayer Procurement Queue */}
      {activeTab === 'logistics' && (
        <section className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
            <h2 className="font-display font-semibold text-base text-slate-100">
              Partner Logistics & TCGplayer Fulfillment Orders
            </h2>
            <span className="text-xs text-slate-400">
              Automatic stock verification & label generation
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800 bg-[#0D111A]">
                  <th className="text-left px-6 py-3 font-medium">Card & Recipient</th>
                  <th className="text-left px-4 py-3 font-medium">TCGplayer Order</th>
                  <th className="text-left px-4 py-3 font-medium">Carrier & Tracking</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-6 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {overview.shipments.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-900/40">
                    <td className="px-6 py-3.5">
                      <p className="font-semibold text-slate-100">{s.card.name}</p>
                      <p className="text-slate-400">
                        {s.shippingAddress.fullName} · {s.shippingAddress.city},{' '}
                        {s.shippingAddress.state}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-slate-300">
                      <p>{s.tcgpOrderId}</p>
                      <p className="text-emerald-400 text-[11px]">
                        Cost: {formatUsd(s.tcgpWholesaleCostCents)}
                      </p>
                    </td>
                    <td className="px-4 py-3.5 font-mono text-slate-300">
                      <p>{s.carrier}</p>
                      <p className="text-slate-400 text-[11px]">{s.trackingNumber}</p>
                    </td>
                    <td className="px-4 py-3.5">
                      <select
                        value={s.status}
                        onChange={(e) =>
                          handleShipmentStatus(s.id, e.target.value as ShipmentOrder['status'])
                        }
                        className="px-2.5 py-1.5 bg-[#090C12] border border-slate-700 rounded-md text-xs text-slate-100 outline-none"
                      >
                        <option value="label_generated">Label Generated</option>
                        <option value="tcgp_ordered">TCGplayer Sourced</option>
                        <option value="in_transit">In Transit</option>
                        <option value="delivered">Delivered</option>
                      </select>
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => onInspectLabel(s)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 hover:border-slate-500 text-slate-200 font-medium"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        Label
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* TAB 4: User Account Verifications (KYC) */}
      {activeTab === 'kyc' && (
        <section className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-400" />
              <h2 className="font-display font-semibold text-base text-slate-100">
                User Account Verifications
              </h2>
            </div>
            <span className="text-xs text-slate-400">
              {overview.users.length} registered collectors
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-slate-400 border-b border-slate-800 bg-[#0D111A]">
                  <th className="text-left px-6 py-3 font-medium">Collector</th>
                  <th className="text-left px-4 py-3 font-medium">ID Document</th>
                  <th className="text-left px-4 py-3 font-medium">Shipping Address</th>
                  <th className="text-right px-4 py-3 font-medium">Balance</th>
                  <th className="text-left px-4 py-3 font-medium">Status</th>
                  <th className="text-right px-6 py-3 font-medium">Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {overview.users.map((u) => (
                  <tr key={u.id} className="hover:bg-slate-900/40">
                    <td className="px-6 py-3.5">
                      <p className="font-semibold text-slate-100">{u.displayName}</p>
                      <p className="text-slate-400 font-mono">{u.email}</p>
                    </td>
                    <td className="px-4 py-3.5 text-slate-300">
                      {u.kycDocumentType ? (
                        <span>
                          {u.kycDocumentType} · •••• {u.kycDocumentLast4}
                        </span>
                      ) : (
                        <span className="text-slate-500">Not submitted</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-slate-300">
                      {u.shippingAddress ? (
                        <span>
                          {u.shippingAddress.line1}, {u.shippingAddress.city},{' '}
                          {u.shippingAddress.state}
                        </span>
                      ) : (
                        <span className="text-slate-500">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-100">
                      {formatUsd(u.balanceCents)}
                    </td>
                    <td className="px-4 py-3.5">
                      <span
                        className={`font-medium ${
                          u.kycStatus === 'verified'
                            ? 'text-emerald-400'
                            : u.kycStatus === 'pending'
                              ? 'text-amber-400'
                              : u.kycStatus === 'rejected'
                                ? 'text-rose-400'
                                : 'text-slate-400'
                        }`}
                      >
                        {u.kycStatus}
                      </span>
                    </td>
                    <td className="px-6 py-3.5 text-right">
                      <div className="inline-flex items-center gap-2">
                        {testCreditsEnabled && (
                          <button
                            type="button"
                            onClick={() => handleGrantTestCredit(u.id, 2500)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-600/20 hover:bg-amber-600/30 border border-amber-700/60 text-amber-300 font-mono font-medium"
                          >
                            +$25 Test
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleKycDecision(u.id, 'verified')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-700/60 text-emerald-300 font-medium"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleKycDecision(u.id, 'rejected')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-rose-600/20 hover:bg-rose-600/30 border border-rose-700/60 text-rose-300 font-medium"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
};
