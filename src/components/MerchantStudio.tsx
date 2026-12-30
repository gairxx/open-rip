import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  Check,
  Copy,
  CreditCard,
  LogOut,
  Package,
  Palette,
  Plus,
  ShieldCheck,
  Store,
} from 'lucide-react';
import { apiRequest, formatUsd } from '../lib/api';
import type {
  AccentPreset,
  MerchantStore,
  MerchantStoreOverview,
  PackArtworkPreset,
  PlanTier,
  PokemonSet,
  SaaSPlanConfig,
  TcgGameId,
  UserProfile,
} from '../types/app';
import { ExternalLink } from 'lucide-react';
import { CreateStoreModal } from './CreateStoreModal';

type StudioTab = 'overview' | 'builder' | 'liquidity' | 'orders' | 'billing';

interface MerchantStudioProps {
  user: UserProfile;
  plans: SaaSPlanConfig[];
  accentPresets: AccentPreset[];
  packArtworkPresets: PackArtworkPreset[];
  allSets: PokemonSet[];
  autoOpenCreatePlan?: PlanTier | null;
  onClearAutoCreate: () => void;
  onOpenStorefront: (slug: string) => void;
  onBackToPlatform: () => void;
  onSignOut: () => void;
  onStoresChanged: () => void;
}

const SHIPMENT_LABELS: Record<string, string> = {
  label_generated: 'Label Generated',
  tcgp_ordered: 'TCGplayer Ordered',
  in_transit: 'In Transit',
  delivered: 'Delivered',
};

export const MerchantStudio: React.FC<MerchantStudioProps> = ({
  user,
  plans,
  accentPresets,
  packArtworkPresets,
  allSets,
  autoOpenCreatePlan,
  onClearAutoCreate,
  onOpenStorefront,
  onBackToPlatform,
  onSignOut,
  onStoresChanged,
}) => {
  const [stores, setStores] = useState<MerchantStore[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>('');
  const [overview, setOverview] = useState<MerchantStoreOverview | null>(null);
  const [activeTab, setActiveTab] = useState<StudioTab>('overview');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [copiedSlug, setCopiedSlug] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [createPlanTier, setCreatePlanTier] = useState<PlanTier>('growth');

  // Builder form state
  const [formName, setFormName] = useState('');
  const [formSlug, setFormSlug] = useState('');
  const [formTagline, setFormTagline] = useState('');
  const [formAccent, setFormAccent] = useState('#e11d48');
  const [formArtwork, setFormArtwork] = useState(packArtworkPresets[0]?.url || '');
  const [formPriceDollars, setFormPriceDollars] = useState('1.00');
  const [formEvPct, setFormEvPct] = useState('78');
  const [formDomain, setFormDomain] = useState('');
  const [formSets, setFormSets] = useState<number[]>([]);
  const [builderGameFilter, setBuilderGameFilter] = useState<'all' | TcgGameId>('all');
  const [formStatus, setFormStatus] = useState<'live' | 'paused'>('live');
  const [formHeroBadge, setFormHeroBadge] = useState('');
  const [formSupportEmail, setFormSupportEmail] = useState('');
  const [formSeoTitle, setFormSeoTitle] = useState('');
  const [formSeoDescription, setFormSeoDescription] = useState('');
  const [formGaId, setFormGaId] = useState('');
  const [formMetaPixelId, setFormMetaPixelId] = useState('');
  const [formTiktokPixelId, setFormTiktokPixelId] = useState('');
  const [formPages, setFormPages] = useState<Array<{id?: string; slug: string; title: string; body: string; enabled: boolean; sortOrder: number}>>([]);
  const [formPromoCodes, setFormPromoCodes] = useState<Array<{id?: string; code: string; label: string; discountCents: number; percentOff: number; maxRedemptions: number; active: boolean}>>([]);

  // Liquidity form state
  const [liqAction, setLiqAction] = useState<'deposit' | 'withdraw'>('deposit');
  const [liqAmountDollars, setLiqAmountDollars] = useState('500');

  // Plan switch confirmation
  const [pendingPlanSwitch, setPendingPlanSwitch] = useState<{
    sessionId: string;
    plan: SaaSPlanConfig;
  } | null>(null);

  const loadStoresList = useCallback(
    async (preferStoreId?: string) => {
      try {
        const res = await apiRequest<{ stores: MerchantStore[] }>(
          '/api/merchant/stores',
          {},
        );
        setStores(res.stores);
        const targetId =
          preferStoreId ||
          (res.stores.some((s) => s.id === selectedStoreId) ? selectedStoreId : res.stores[0]?.id) ||
          '';
        setSelectedStoreId(targetId);
        return targetId;
      } catch (err) {
        setMessage({ type: 'error', text: (err as Error).message });
        return '';
      }
    },
    [selectedStoreId]
  );

  const loadOverview = useCallback(
    async (storeId: string) => {
      if (!storeId) {
        setOverview(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const res = await apiRequest<MerchantStoreOverview>(
          `/api/merchant/stores/${storeId}/overview`,
          {},
        );
        setOverview(res);
        setFormName(res.store.name);
        setFormSlug(res.store.slug);
        setFormTagline(res.store.tagline);
        setFormAccent(res.store.accentColor);
        setFormArtwork(res.store.packArtworkUrl);
        setFormPriceDollars((res.store.packPriceCents / 100).toFixed(2));
        setFormEvPct(
          String(
            Math.round(
              ((res.solvency.targetMaxEvCents || 78) / Math.max(100, res.store.packPriceCents)) *
                100
            )
          )
        );
        setFormDomain(res.store.customDomain || '');
        setFormSets(res.store.enabledSetIds);
        setFormStatus(res.store.status);
        setFormHeroBadge(res.store.heroBadge || '');
        setFormSupportEmail(res.store.supportEmail || '');
        setFormSeoTitle(res.store.seoTitle || '');
        setFormSeoDescription(res.store.seoDescription || '');
        setFormGaId(res.store.trackingGaId || '');
        setFormMetaPixelId(res.store.trackingMetaPixelId || '');
        setFormTiktokPixelId(res.store.trackingTiktokPixelId || '');
        setFormPages((res.store.pages || []).map((p: any) => ({ id: p.id, slug: p.slug, title: p.title, body: p.body, enabled: p.enabled !== false, sortOrder: p.sortOrder ?? 0 })));
        setFormPromoCodes((res.store.promoCodes || []).map((p: any) => ({ id: p.id, code: p.code, label: p.label || '', discountCents: p.discountCents || 0, percentOff: p.percentOff || 0, maxRedemptions: p.maxRedemptions || 0, active: p.active !== false })));
      } catch (err) {
        setMessage({ type: 'error', text: (err as Error).message });
      } finally {
        setLoading(false);
      }
    }, []);

  useEffect(() => {
    loadStoresList().then((id) => {
      if (id) loadOverview(id);
      else setLoading(false);
    });
  }, []);

  useEffect(() => {
    if (autoOpenCreatePlan) {
      setCreatePlanTier(autoOpenCreatePlan);
      setCreateOpen(true);
      onClearAutoCreate();
    }
  }, [autoOpenCreatePlan, onClearAutoCreate]);

  const handleSelectStore = (id: string) => {
    setSelectedStoreId(id);
    setMessage(null);
    loadOverview(id);
  };

  const handleCopyLink = async () => {
    if (!overview) return;
    const url = `${window.location.origin}/s/${overview.store.slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSlug(true);
      window.setTimeout(() => setCopiedSlug(false), 1800);
    } catch {
      setMessage({ type: 'info', text: `Storefront link: ${url}` });
    }
  };

  const handleSaveBuilder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overview) return;
    setSaving(true);
    setMessage(null);
    try {
      const isAffiliate = overview.plan.id === 'free';
      const packPriceCents = isAffiliate
        ? overview.store.packPriceCents
        : Math.max(100, Math.min(5000, Math.round(Number(formPriceDollars || 1) * 100)));
      await apiRequest(
        `/api/merchant/stores/${overview.store.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            name: formName,
            slug: formSlug,
            tagline: formTagline,
            accentColor: formAccent,
            packArtworkUrl: formArtwork,
            packPriceCents,
            targetMaxEvPct: isAffiliate ? undefined : Number(formEvPct || 78),
            customDomain: isAffiliate ? undefined : formDomain,
            enabledSetIds: formSets,
            status: formStatus,
            heroBadge: formHeroBadge,
            supportEmail: formSupportEmail,
            seoTitle: formSeoTitle,
            seoDescription: formSeoDescription,
            trackingGaId: formGaId,
            trackingMetaPixelId: formMetaPixelId,
            trackingTiktokPixelId: formTiktokPixelId,
            pages: formPages,
            promoCodes: formPromoCodes,
          }),
        }
      );
      await loadStoresList(overview.store.id);
      await loadOverview(overview.store.id);
      onStoresChanged();
      setMessage({ type: 'info', text: 'Storefront settings saved and published.' });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleLiquiditySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!overview) return;
    setSaving(true);
    setMessage(null);
    try {
      const amountCents = Math.round(Number(liqAmountDollars || 0) * 100);
      if (liqAction === 'deposit') {
        // Merchant reserve top-ups go through verified Stripe Checkout (purpose: store_reserve).
        const checkout = await apiRequest<{
          mode: 'live_stripe' | 'preview_checkout';
          sessionId: string;
          checkoutUrl?: string;
        }>('/api/stripe/checkout', {
          method: 'POST',
          body: JSON.stringify({
            purpose: 'store_reserve',
            amountCents,
            storeSlug: overview.store.slug,
            preferRole: 'merchant',
          }),
        });
        if (checkout.mode === 'live_stripe' && checkout.checkoutUrl) {
          try {
            sessionStorage.setItem(
              'gr_pending_checkout',
              JSON.stringify({
                purpose: 'store_reserve',
                storeSlug: overview.store.slug,
                storeId: overview.store.id,
                sessionId: checkout.sessionId,
              })
            );
          } catch {
            // Non-critical: return handling also reads URL query params.
          }
          window.location.assign(checkout.checkoutUrl);
          return;
        }
        await apiRequest(`/api/merchant/stores/${overview.store.id}/liquidity`, {
          method: 'POST',
          body: JSON.stringify({ action: 'deposit', amountCents, sessionId: checkout.sessionId }),
        });
        await loadOverview(overview.store.id);
        setMessage({
          type: 'info',
          text: `Preview reserve funded with ${formatUsd(amountCents)}.`,
        });
        return;
      }

      const res = await apiRequest<{
        payout: { id: string; status: string; amountCents: number };
      }>(`/api/merchant/stores/${overview.store.id}/liquidity`, {
        method: 'POST',
        body: JSON.stringify({ action: 'withdraw', amountCents }),
      });
      await loadOverview(overview.store.id);
      setMessage({
        type: 'info',
        text:
          res.payout.status === 'completed'
            ? `Surplus payout of ${formatUsd(res.payout.amountCents)} sent via Stripe Connect transfer.`
            : `Surplus payout of ${formatUsd(res.payout.amountCents)} queued (${res.payout.status}). Complete Stripe Connect onboarding to receive transfers.`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleConnectOnboarding = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiRequest<{
        accountId: string;
        onboardingUrl: string | null;
        payoutsEnabled: boolean;
      }>('/api/stripe/connect', {
        method: 'POST',
        body: JSON.stringify({ returnView: 'studio', preferRole: 'merchant' }),
      });
      if (res.onboardingUrl) {
        window.location.assign(res.onboardingUrl);
        return;
      }
      if (overview) await loadOverview(overview.store.id);
      await loadStoresList(overview?.store.id);
      setMessage({
        type: 'info',
        text: res.payoutsEnabled
          ? 'Stripe Connect recipient transfers are active. Queued payouts will be sent automatically.'
          : 'Stripe Connect account linked. Finish Stripe-hosted onboarding to activate transfers.',
      });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleFlushPayouts = async () => {
    if (!overview) return;
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ attempted: number; completed: number; pending: number }>(
        '/api/merchant/payouts/flush',
        {
          method: 'POST',
          body: JSON.stringify({ storeId: overview.store.id }),
        }
      );
      await loadOverview(overview.store.id);
      setMessage({
        type: 'info',
        text:
          res.pending === 0
            ? 'All merchant surplus payouts are settled.'
            : `Sent ${res.completed} payout(s); ${res.pending} still queued for Stripe Connect recipient activation.`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleOpenBillingPortal = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ url: string }>('/api/merchant/billing-portal', {
        method: 'POST',
      });
      window.location.assign(res.url);
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleAdvanceShipment = async (shipmentId: string, status: string) => {
    if (!overview) return;
    try {
      await apiRequest(
        `/api/merchant/stores/${overview.store.id}/shipments/${shipmentId}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status }),
        }
      );
      await loadOverview(overview.store.id);
      setMessage({ type: 'info', text: `Shipment marked ${SHIPMENT_LABELS[status] || status}.` });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    }
  };

  const handleKycDecision = async (userId: string, decision: 'verified' | 'rejected') => {
    if (!overview) return;
    try {
      await apiRequest(
        `/api/merchant/stores/${overview.store.id}/kyc/${userId}`,
        {
          method: 'POST',
          body: JSON.stringify({ decision }),
        }
      );
      await loadOverview(overview.store.id);
      setMessage({ type: 'info', text: `Customer verification updated to ${decision}.` });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    }
  };

  const handleBeginPlanChange = async (plan: SaaSPlanConfig) => {
    if (!overview) return;
    // Clicking the current plan when cancel-at-period-end is scheduled means "keep it" (resume).
    if (
      plan.id === overview.store.planTier &&
      (overview.store.cancelAtPeriodEnd || overview.store.subscriptionStatus === 'canceled')
    ) {
      await handleToggleSubscription('resume');
      return;
    }
    setSaving(true);
    setMessage(null);
    const store = overview.store;
    try {
      // Paid -> paid updates the existing Stripe subscription item price in place (prorated).
      if (
        plan.monthlyPriceCents > 0 &&
        store.planTier !== 'free' &&
        store.subscriptionStatus !== 'canceled'
      ) {
        await apiRequest(`/api/merchant/stores/${store.id}/plan`, {
          method: 'POST',
          body: JSON.stringify({ action: 'change', planTier: plan.id }),
        });
        setPendingPlanSwitch(null);
        await loadStoresList(store.id);
        await loadOverview(store.id);
        onStoresChanged();
        setMessage({
          type: 'info',
          text: `Switched to ${plan.name} (${formatUsd(plan.monthlyPriceCents)}/mo). Prorated changes are applied to your existing subscription — no new subscription created.`,
        });
        return;
      }

      // Paid -> free schedules cancellation at period end with automatic downgrade to hosted free.
      if (plan.id === 'free' && store.planTier !== 'free') {
        const res = await apiRequest<{ scheduledPlanTier?: string }>(
          `/api/merchant/stores/${store.id}/plan`,
          {
            method: 'POST',
            body: JSON.stringify({ planTier: 'free' }),
          }
        );
        await loadStoresList(store.id);
        await loadOverview(store.id);
        onStoresChanged();
        setMessage({
          type: 'info',
          text: res.scheduledPlanTier === 'free'
            ? 'Downgrade to Free scheduled for period end. Your storefront stays live on your current plan until then.'
            : `Switched to Free ($0/mo · ${plan.platformFeePct}% platform fee per rip).`,
        });
        return;
      }

      // Free -> paid or canceled reactivation requires a new Checkout subscription session.
      const res = await apiRequest<{
        mode: 'live_stripe' | 'preview_checkout' | 'free_plan';
        sessionId: string;
        checkoutUrl?: string;
        plan: SaaSPlanConfig;
      }>(
        '/api/merchant/subscription-checkout',
        {
          method: 'POST',
          body: JSON.stringify({
            planTier: plan.id,
            storeId: store.id,
            storeName: store.name,
          }),
        }
      );
      if (res.mode === 'free_plan') {
        await apiRequest(
          `/api/merchant/stores/${store.id}/plan`,
          {
            method: 'POST',
            body: JSON.stringify({
              planTier: res.plan.id,
              subscriptionSessionId: res.sessionId,
            }),
          }
        );
        setPendingPlanSwitch(null);
        await loadStoresList(store.id);
        await loadOverview(store.id);
        onStoresChanged();
        setMessage({
          type: 'info',
          text: `Switched to ${res.plan.name} ($0/mo · ${res.plan.platformFeePct}% platform fee per rip).`,
        });
        return;
      }
      if (res.mode === 'live_stripe' && res.checkoutUrl) {
        try {
          sessionStorage.setItem(
            'gr_pending_subscription',
            JSON.stringify({
              intent: 'change_plan',
              storeId: store.id,
              planTier: plan.id,
              sessionId: res.sessionId,
            })
          );
        } catch {
          // Non-critical: verification uses the Stripe session ID.
        }
        window.location.assign(res.checkoutUrl);
        return;
      }
      setPendingPlanSwitch({ sessionId: res.sessionId, plan: res.plan });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmPlanChange = async () => {
    if (!overview || !pendingPlanSwitch) return;
    setSaving(true);
    setMessage(null);
    try {
      await apiRequest(
        `/api/merchant/stores/${overview.store.id}/plan`,
        {
          method: 'POST',
          body: JSON.stringify({
            planTier: pendingPlanSwitch.plan.id,
            subscriptionSessionId: pendingPlanSwitch.sessionId,
          }),
        }
      );
      setPendingPlanSwitch(null);
      await loadStoresList(overview.store.id);
      await loadOverview(overview.store.id);
      onStoresChanged();
      setMessage({
        type: 'info',
        text: `Plan updated to ${pendingPlanSwitch.plan.name} (${formatUsd(pendingPlanSwitch.plan.monthlyPriceCents)}/mo).`,
      });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const handleToggleSubscription = async (action: 'cancel' | 'resume') => {
    if (!overview) return;
    setSaving(true);
    setMessage(null);
    try {
      await apiRequest(
        `/api/merchant/stores/${overview.store.id}/plan`,
        {
          method: 'POST',
          body: JSON.stringify({ action }),
        }
      );
      await loadStoresList(overview.store.id);
      await loadOverview(overview.store.id);
      onStoresChanged();
      setMessage({
        type: 'info',
        text:
          action === 'cancel'
            ? 'Cancellation scheduled at period end. Your storefront stays live until the current billing period ends.'
            : 'Subscription resumed — automatic renewal restored.',
      });
    } catch (err) {
      setMessage({ type: 'error', text: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const toggleBuilderSet = (groupId: number) => {
    if (!overview) return;
    setFormSets((prev) => {
      if (prev.includes(groupId)) {
        return prev.length > 1 ? prev.filter((id) => id !== groupId) : prev;
      }
      if (prev.length >= overview.plan.maxSetsPerStore) return prev;
      return [...prev, groupId];
    });
  };

  const maxChartRevenue = overview
    ? Math.max(1000, ...overview.monthlyHistory.map((m) => m.grossSalesCents))
    : 1000;

  return (
    <div className="min-h-screen bg-[#090C12] text-slate-100 flex flex-col lg:flex-row">
      {/* Sidebar */}
      <aside className="w-full lg:w-60 bg-[#0D111A] border-b lg:border-b-0 lg:border-r border-slate-800 flex flex-col shrink-0">
        <div className="px-5 h-16 flex items-center justify-between border-b border-slate-800">
          <button
            type="button"
            onClick={onBackToPlatform}
            className="font-display font-bold text-lg tracking-tight text-slate-50 whitespace-nowrap"
          >
            GrailRip
          </button>
          <span className="text-[11px] text-slate-500">Studio</span>
        </div>

        <div className="p-4 space-y-4 flex-1">
          <div className="space-y-1.5">
            <label className="text-[11px] font-medium text-slate-500 px-1">Active Store</label>
            <div className="space-y-1">
              {stores.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => handleSelectStore(s.id)}
                  className={`w-full text-left px-3 py-2 rounded-lg text-xs font-medium flex items-center justify-between transition-colors ${
                    s.id === selectedStoreId
                      ? 'bg-slate-800 text-slate-50'
                      : 'text-slate-400 hover:text-slate-100 hover:bg-slate-900'
                  }`}
                >
                  <span className="truncate pr-2">{s.name}</span>
                  <span className="font-mono text-[10px] text-slate-500 shrink-0">
                    {s.planTier}
                  </span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                setCreatePlanTier('growth');
                setCreateOpen(true);
              }}
              className="w-full px-3 py-2 rounded-lg border border-dashed border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-300 hover:text-white flex items-center justify-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              New Storefront
            </button>
          </div>

          <nav className="pt-3 border-t border-slate-800 space-y-1">
            {(
              [
                ['overview', 'Overview', BarChart3],
                ['builder', 'Storefront Builder', Palette],
                ['liquidity', 'Liquidity & Reserve', ShieldCheck],
                ['orders', 'Orders & KYC', Package],
                ['billing', 'Billing & Plan', CreditCard],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-xs font-medium transition-colors whitespace-nowrap ${
                  activeTab === id
                    ? 'bg-rose-600/15 text-rose-300'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="p-4 border-t border-slate-800 space-y-2 text-xs">
          <p className="text-slate-300 font-medium truncate">{user.displayName}</p>
          <p className="text-slate-500 truncate">{user.email}</p>
          <button
            type="button"
            onClick={onSignOut}
            className="mt-2 w-full flex items-center gap-2 px-3 py-2 rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-900 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 px-6 border-b border-slate-800 flex items-center justify-between gap-4 bg-[#090C12]">
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="text-slate-500">Studio</span>
            <span className="text-slate-700">/</span>
            <span className="font-display font-semibold text-slate-100 truncate">
              {overview?.store.name || 'Create your first storefront'}
            </span>
          </div>

          {overview && (
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-3.5 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 flex items-center gap-1.5 whitespace-nowrap"
              >
                {copiedSlug ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedSlug ? 'Copied' : 'Copy Link'}
              </button>
              <button
                type="button"
                onClick={() => onOpenStorefront(overview.store.slug)}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-semibold text-white flex items-center gap-1.5 whitespace-nowrap"
              >
                Open Live Store
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </header>

        <main className="flex-1 p-6 max-w-6xl w-full mx-auto space-y-6">
          {message && (
            <div
              className={`flex items-center justify-between gap-4 px-4 py-3 rounded-lg border text-xs ${
                message.type === 'error'
                  ? 'bg-rose-950/60 border-rose-800/80 text-rose-200'
                  : 'bg-emerald-950/50 border-emerald-800/70 text-emerald-200'
              }`}
            >
              <span>{message.text}</span>
              <button
                type="button"
                onClick={() => setMessage(null)}
                className="text-slate-400 hover:text-white font-medium shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
              {[0, 1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-24 rounded-xl bg-[#111622] border border-slate-800 animate-pulse"
                />
              ))}
            </div>
          ) : !overview ? (
            <div className="bg-[#111622] border border-slate-800 rounded-xl p-12 text-center space-y-4">
              <Store className="w-8 h-8 text-rose-400 mx-auto" />
              <h2 className="font-display font-bold text-xl text-slate-100">
                Launch your first rip storefront
              </h2>
              <p className="text-sm text-slate-400 max-w-md mx-auto">
                Pick a monthly plan, name your brand, choose pack pricing, and publish a live
                collector-facing storefront in minutes.
              </p>
              <button
                type="button"
                onClick={() => {
                  setCreatePlanTier('growth');
                  setCreateOpen(true);
                }}
                className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-sm font-semibold text-white"
              >
                Create Storefront
              </button>
            </div>
          ) : (
            <>
              {overview.plan.id === 'free' && (
                <div className="bg-[#141A29] border border-amber-500/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1">
                    <p className="text-xs font-semibold text-amber-300 uppercase tracking-wide">
                      Hosted Affiliate Storefront · Free Plan
                    </p>
                    <p className="text-xs text-slate-300 leading-relaxed">
                      GrailRip sets the $1.00 pack price, odds, and funded reserves. You earn 10%
                      of every rip ($0.10 per pack) and keep full branding of your storefront.
                      Upgrade to a paid plan to control pack pricing, margins, and liquidity.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('billing')}
                    className="px-4 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-xs font-semibold text-slate-950 whitespace-nowrap"
                  >
                    Upgrade for control
                  </button>
                </div>
              )}

              {/* OVERVIEW TAB */}
              {activeTab === 'overview' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1">
                      <p className="text-xs text-slate-400">Gross Sales</p>
                      <p className="font-mono font-bold text-2xl text-slate-50 tabular-nums">
                        {formatUsd(overview.kpis.totalGrossSalesCents)}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1">
                      <p className="text-xs text-slate-400">Net Profit</p>
                      <p className="font-mono font-bold text-2xl text-emerald-400 tabular-nums">
                        {formatUsd(overview.kpis.totalNetProfitCents)}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1">
                      <p className="text-xs text-slate-400">Total Pack Rips</p>
                      <p className="font-mono font-bold text-2xl text-slate-50 tabular-nums">
                        {overview.kpis.totalRips.toLocaleString()}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5 space-y-1">
                      <p className="text-xs text-slate-400">Max Funded Pull</p>
                      <p className="font-mono font-bold text-2xl text-amber-300 tabular-nums">
                        {formatUsd(overview.solvency.maxAffordableCardCents)}
                      </p>
                    </div>
                  </div>

                  {/* Monthly Revenue Chart */}
                  <div className="bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="font-display font-semibold text-base text-slate-100">
                          Monthly Revenue & Profit
                        </h3>
                        <p className="text-xs text-slate-400">
                          Scoped to {overview.store.name} · {formatUsd(overview.store.packPriceCents)} per rip
                        </p>
                      </div>
                      <span className="text-xs text-slate-400">
                        Gross sales (slate) · Net profit (emerald)
                      </span>
                    </div>

                    <div className="grid grid-cols-6 gap-3 h-48 items-end pt-4 border-t border-slate-800/80">
                      {overview.monthlyHistory.map((m) => {
                        const grossPct = Math.max(4, Math.round((m.grossSalesCents / maxChartRevenue) * 100));
                        const profitPct = Math.max(
                          2,
                          Math.round((Math.max(0, m.netProfitCents) / maxChartRevenue) * 100)
                        );
                        return (
                          <div key={m.month} className="flex flex-col items-center gap-2 h-full justify-end">
                            <div className="w-full max-w-[48px] flex items-end justify-center gap-1 h-36">
                              <div
                                className="w-4 rounded-t bg-slate-600/80"
                                style={{ height: `${grossPct}%` }}
                                title={`${m.label} Gross: ${formatUsd(m.grossSalesCents)}`}
                              />
                              <div
                                className="w-4 rounded-t bg-emerald-500/85"
                                style={{ height: `${profitPct}%` }}
                                title={`${m.label} Profit: ${formatUsd(m.netProfitCents)}`}
                              />
                            </div>
                            <span className="font-mono text-xs text-slate-400">{m.label}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Recent Pulls Table */}
                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Recent Storefront Pulls
                      </h3>
                      <span className="text-xs text-slate-500">
                        {overview.recentPulls.length} recorded
                      </span>
                    </div>
                    {overview.recentPulls.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-400">
                        No rips recorded yet for this storefront. Share{' '}
                        <span className="font-mono text-slate-200">
                          /s/{overview.store.slug}
                        </span>{' '}
                        to get started.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="text-left text-slate-500 border-b border-slate-800">
                            <tr>
                              <th className="py-3 px-6 font-medium">Card</th>
                              <th className="py-3 px-4 font-medium">Set</th>
                              <th className="py-3 px-4 font-medium">Customer</th>
                              <th className="py-3 px-4 font-medium">Status</th>
                              <th className="py-3 px-6 font-medium text-right">Market Value</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {overview.recentPulls.slice(0, 10).map((p) => (
                              <tr key={p.id} className="hover:bg-slate-900/50">
                                <td className="py-3 px-6 font-medium text-slate-100">
                                  {p.card.name}
                                </td>
                                <td className="py-3 px-4 text-slate-400">{p.setName}</td>
                                <td className="py-3 px-4 text-slate-400 font-mono">
                                  {p.userEmail}
                                </td>
                                <td className="py-3 px-4 text-slate-300 capitalize">
                                  {p.status.replace('_', ' ')}
                                </td>
                                <td className="py-3 px-6 text-right font-mono text-emerald-400 tabular-nums">
                                  {formatUsd(p.card.marketPriceCents)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* STOREFRONT BUILDER TAB */}
              {activeTab === 'builder' && (
                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                  <form
                    onSubmit={handleSaveBuilder}
                    className="lg:col-span-7 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-5"
                  >
                    <div>
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Storefront Branding & Pricing
                      </h3>
                      <p className="text-xs text-slate-400">
                        Updates publish immediately to{' '}
                        <span className="font-mono text-slate-300">
                          /s/{overview.store.slug}
                        </span>
                      </p>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">
                          Store Name
                        </label>
                        <input
                          type="text"
                          required
                          value={formName}
                          onChange={(e) => setFormName(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">
                          URL Slug
                        </label>
                        <input
                          type="text"
                          required
                          value={formSlug}
                          onChange={(e) => setFormSlug(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm font-mono text-slate-100 outline-none"
                        />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">Tagline</label>
                      <input
                        type="text"
                        value={formTagline}
                        onChange={(e) => setFormTagline(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 text-sm text-slate-100 outline-none"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">
                          Pack Price ($){' '}
                          {overview.plan.id === 'free' && (
                            <span className="text-slate-500 font-normal">(platform-set)</span>
                          )}
                        </label>
                        <input
                          type="number"
                          min="1"
                          max="50"
                          step="0.50"
                          disabled={overview.plan.id === 'free'}
                          value={formPriceDollars}
                          onChange={(e) => setFormPriceDollars(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 disabled:opacity-50 text-sm font-mono text-slate-100 outline-none tabular-nums"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">
                          Max EV Target (%){' '}
                          {overview.plan.id === 'free' && (
                            <span className="text-slate-500 font-normal">(platform-set)</span>
                          )}
                        </label>
                        <input
                          type="number"
                          min="40"
                          max="92"
                          disabled={overview.plan.id === 'free'}
                          value={formEvPct}
                          onChange={(e) => setFormEvPct(e.target.value)}
                          className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 focus:border-rose-500 disabled:opacity-50 text-sm font-mono text-slate-100 outline-none tabular-nums"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">Status</label>
                        <select
                          value={formStatus}
                          onChange={(e) => setFormStatus(e.target.value as 'live' | 'paused')}
                          className="w-full px-3 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100 outline-none"
                        >
                          <option value="live">Live</option>
                          <option value="paused">Paused</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-slate-300">
                        Store Accent Color
                      </label>
                      <div className="flex flex-wrap items-center gap-2.5">
                        {accentPresets.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => setFormAccent(preset.hex)}
                            className={`px-3 py-2 rounded-lg border text-xs flex items-center gap-2 transition-colors ${
                              formAccent === preset.hex
                                ? 'border-slate-200 bg-slate-800 text-white'
                                : 'border-slate-800 bg-[#090C12] text-slate-400'
                            }`}
                          >
                            <span
                              className="w-3.5 h-3.5 rounded-sm shrink-0"
                              style={{ backgroundColor: preset.hex }}
                            />
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-slate-300">
                        Pack Artwork
                      </label>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {packArtworkPresets.map((art) => (
                          <button
                            key={art.id}
                            type="button"
                            onClick={() => setFormArtwork(art.url)}
                            className={`flex items-center gap-3 p-3 rounded-lg border text-left text-xs transition-colors ${
                              formArtwork === art.url
                                ? 'border-rose-500 bg-rose-950/25 text-slate-50'
                                : 'border-slate-800 bg-[#090C12] text-slate-400 hover:border-slate-700'
                            }`}
                          >
                            <img
                              src={art.url}
                              alt={art.label}
                              className="w-8 h-12 object-contain shrink-0"
                              referrerPolicy="no-referrer"
                            />
                            <span className="truncate">{art.label}</span>
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="block text-xs font-medium text-slate-300">
                        Custom Domain{' '}
                        {!overview.plan.customDomainEnabled && (
                          <span className="text-slate-500 font-normal">
                            (Requires Growth or Scale plan)
                          </span>
                        )}
                      </label>
                      <input
                        type="text"
                        disabled={!overview.plan.customDomainEnabled}
                        value={formDomain}
                        onChange={(e) => setFormDomain(e.target.value)}
                        placeholder="shop.yourbrand.com"
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 disabled:opacity-50 text-sm font-mono text-slate-100 outline-none"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-300">Enabled TCGplayer Sets</span>
                        <span className="text-slate-500 tabular-nums">
                          {formSets.length} / {overview.plan.maxSetsPerStore}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(
                          [
                            ['all', 'All Games'],
                            ['pokemon', 'Pokémon'],
                            ['one-piece', 'One Piece'],
                            ['magic', 'Magic'],
                            ['yugioh', 'Yu-Gi-Oh!'],
                            ['lorcana', 'Lorcana'],
                          ] as const
                        ).map(([gid, label]) => (
                          <button
                            key={gid}
                            type="button"
                            onClick={() => setBuilderGameFilter(gid)}
                            className={`px-2.5 py-1 rounded-md border text-[11px] font-medium transition-colors whitespace-nowrap ${
                              builderGameFilter === gid
                                ? 'bg-slate-200 border-slate-200 text-slate-950'
                                : 'bg-[#090C12] border-slate-800 text-slate-400 hover:text-slate-200'
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-48 overflow-y-auto pr-1">
                        {overview.allSets
                          .filter(
                            (s) => builderGameFilter === 'all' || s.game === builderGameFilter
                          )
                          .map((s) => {
                            const active = formSets.includes(s.groupId);
                            return (
                              <button
                                key={s.groupId}
                                type="button"
                                onClick={() => toggleBuilderSet(s.groupId)}
                                className={`px-3 py-2 rounded-lg border text-left transition-colors ${
                                  active
                                    ? 'border-emerald-500/70 bg-emerald-950/30 text-emerald-100'
                                    : 'border-slate-800 bg-[#090C12] text-slate-400 hover:border-slate-700'
                                }`}
                              >
                                <p className="text-xs truncate">{s.name}</p>
                                <p className="text-[10px] text-slate-500 truncate mt-0.5">
                                  {s.gameLabel} · {s.abbreviation}
                                </p>
                              </button>
                            );
                          })}
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-5 space-y-4">
                      <h4 className="font-display font-semibold text-sm text-slate-100">Landing Page & SEO</h4>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">Hero Badge</label>
                          <input value={formHeroBadge} onChange={(e)=>setFormHeroBadge(e.target.value)} placeholder="Verified Packs · Live Market Pricing" className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100 outline-none" />
                        </div>
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">Support Email</label>
                          <input type="email" value={formSupportEmail} onChange={(e)=>setFormSupportEmail(e.target.value)} placeholder="support@yourbrand.com" className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100 outline-none" />
                        </div>
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">SEO Title</label>
                        <input value={formSeoTitle} onChange={(e)=>setFormSeoTitle(e.target.value)} placeholder={`${formName || 'Your store'} — Live TCG Pack Rips`} className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100 outline-none" />
                      </div>
                      <div className="space-y-1.5">
                        <label className="block text-xs font-medium text-slate-300">SEO Description</label>
                        <textarea value={formSeoDescription} onChange={(e)=>setFormSeoDescription(e.target.value)} rows={2} className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100 outline-none resize-y" />
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-5 space-y-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <h4 className="font-display font-semibold text-sm text-slate-100">Custom Pages</h4>
                          <p className="text-xs text-slate-400">Shown as footer links on your branded storefront (About, FAQ, Shipping, etc.).</p>
                        </div>
                        <button type="button" onClick={()=>setFormPages((p)=>[...p,{slug:'new-page',title:'New Page',body:'',enabled:true,sortOrder:p.length}])} className="px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:border-slate-500">Add Page</button>
                      </div>
                      <div className="space-y-3">
                        {formPages.map((pg, idx) => (
                          <div key={pg.id || idx} className="p-3 rounded-lg border border-slate-800 bg-[#090C12] space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                              <input value={pg.title} onChange={(e)=>setFormPages((arr)=>arr.map((x,i)=>i===idx?{...x,title:e.target.value}:x))} placeholder="Title" className="px-3 py-2 rounded bg-[#111622] border border-slate-800 text-xs text-slate-100" />
                              <input value={pg.slug} onChange={(e)=>setFormPages((arr)=>arr.map((x,i)=>i===idx?{...x,slug:e.target.value}:x))} placeholder="slug" className="px-3 py-2 rounded bg-[#111622] border border-slate-800 text-xs font-mono text-slate-100" />
                              <div className="flex items-center gap-2 justify-between">
                                <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={pg.enabled} onChange={(e)=>setFormPages((arr)=>arr.map((x,i)=>i===idx?{...x,enabled:e.target.checked}:x))} /> Enabled</label>
                                <button type="button" onClick={()=>setFormPages((arr)=>arr.filter((_,i)=>i!==idx))} className="text-xs text-rose-400 hover:text-rose-300">Remove</button>
                              </div>
                            </div>
                            <textarea value={pg.body} onChange={(e)=>setFormPages((arr)=>arr.map((x,i)=>i===idx?{...x,body:e.target.value}:x))} rows={3} placeholder="Page content (plain text)" className="w-full px-3 py-2 rounded bg-[#111622] border border-slate-800 text-xs text-slate-100 resize-y" />
                          </div>
                        ))}
                        {formPages.length === 0 && <p className="text-xs text-slate-500">No custom pages yet.</p>}
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-5 space-y-4">
                      <div className="flex items-center justify-between gap-3">
                        <div>
                          <h4 className="font-display font-semibold text-sm text-slate-100">Promo Codes</h4>
                          <p className="text-xs text-slate-400">Create codes for discounts/credits (tracked per store). Applied at checkout when enabled.</p>
                        </div>
                        <button type="button" onClick={()=>setFormPromoCodes((p)=>[...p,{code:'NEWCODE',label:'',discountCents:0,percentOff:10,maxRedemptions:0,active:true}])} className="px-3 py-2 rounded-lg border border-slate-700 text-xs font-medium text-slate-200 hover:border-slate-500">Add Promo</button>
                      </div>
                      <div className="space-y-2">
                        {formPromoCodes.map((pc, idx) => (
                          <div key={pc.id || idx} className="grid grid-cols-2 sm:grid-cols-6 gap-2 p-3 rounded-lg border border-slate-800 bg-[#090C12]">
                            <input value={pc.code} onChange={(e)=>setFormPromoCodes((arr)=>arr.map((x,i)=>i===idx?{...x,code:e.target.value.toUpperCase()}:x))} placeholder="CODE" className="px-2.5 py-2 rounded bg-[#111622] border border-slate-800 text-xs font-mono text-slate-100" />
                            <input value={pc.label} onChange={(e)=>setFormPromoCodes((arr)=>arr.map((x,i)=>i===idx?{...x,label:e.target.value}:x))} placeholder="Label" className="px-2.5 py-2 rounded bg-[#111622] border border-slate-800 text-xs text-slate-100 sm:col-span-2" />
                            <input type="number" min="0" max="100" value={pc.percentOff} onChange={(e)=>setFormPromoCodes((arr)=>arr.map((x,i)=>i===idx?{...x,percentOff:Number(e.target.value||0)}:x))} placeholder="% off" className="px-2.5 py-2 rounded bg-[#111622] border border-slate-800 text-xs font-mono text-slate-100" />
                            <input type="number" min="0" value={pc.maxRedemptions} onChange={(e)=>setFormPromoCodes((arr)=>arr.map((x,i)=>i===idx?{...x,maxRedemptions:Number(e.target.value||0)}:x))} placeholder="Max uses (0=∞)" className="px-2.5 py-2 rounded bg-[#111622] border border-slate-800 text-xs font-mono text-slate-100" />
                            <div className="flex items-center justify-between gap-2">
                              <label className="flex items-center gap-2 text-xs text-slate-300"><input type="checkbox" checked={pc.active} onChange={(e)=>setFormPromoCodes((arr)=>arr.map((x,i)=>i===idx?{...x,active:e.target.checked}:x))} /> On</label>
                              <button type="button" onClick={()=>setFormPromoCodes((arr)=>arr.filter((_,i)=>i!==idx))} className="text-xs text-rose-400 hover:text-rose-300">Remove</button>
                            </div>
                          </div>
                        ))}
                        {formPromoCodes.length === 0 && <p className="text-xs text-slate-500">No promo codes yet.</p>}
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-5 space-y-4">
                      <div>
                        <h4 className="font-display font-semibold text-sm text-slate-100">Tracking & Pixels</h4>
                        <p className="text-xs text-slate-400">Add IDs to load analytics on your storefront landing page.</p>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">Google Analytics (GA4) ID</label>
                          <input value={formGaId} onChange={(e)=>setFormGaId(e.target.value)} placeholder="G-XXXXXXX" className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm font-mono text-slate-100 outline-none" />
                        </div>
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">Meta Pixel ID</label>
                          <input value={formMetaPixelId} onChange={(e)=>setFormMetaPixelId(e.target.value)} placeholder="1234567890" className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm font-mono text-slate-100 outline-none" />
                        </div>
                        <div className="space-y-1.5">
                          <label className="block text-xs font-medium text-slate-300">TikTok Pixel ID</label>
                          <input value={formTiktokPixelId} onChange={(e)=>setFormTiktokPixelId(e.target.value)} placeholder="CXXXXXXXX" className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm font-mono text-slate-100 outline-none" />
                        </div>
                      </div>
                    </div>

                    <div className="border-t border-slate-800 pt-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div>
                          <h4 className="font-display font-semibold text-sm text-slate-100">GrailRip Platform Payments & Payouts</h4>
                          <p className="text-xs text-slate-400 max-w-xl leading-relaxed">
                            All pack rips are charged securely through GrailRip-managed Stripe Checkout — you never paste or store API keys here. Your net share ({(100 - overview.plan.platformFeePct).toFixed(2)}%) is queued above buyback/fulfillment liabilities and paid automatically to your Stripe Connect recipient balance.
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab('liquidity')}
                          className="px-3.5 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200"
                        >
                          Manage Payouts & Reserves
                        </button>
                      </div>
                    </div>

                    <div className="pt-2 flex justify-end">
                      <button
                        type="submit"
                        disabled={saving}
                        className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-sm font-semibold text-white"
                      >
                        {saving ? 'Saving...' : 'Save & Publish Changes'}
                      </button>
                    </div>
                  </form>

                  {/* Live Storefront Preview Card */}
                  <div className="lg:col-span-5 bg-[#111622] border border-slate-800 rounded-xl p-6 space-y-4">
                    <p className="text-xs font-medium text-slate-400">Live Storefront Preview</p>
                    <div className="bg-[#090C12] border border-slate-800 rounded-xl overflow-hidden">
                      <div className="px-4 h-12 border-b border-slate-800 flex items-center justify-between">
                        <span className="font-display font-bold text-sm text-slate-50 truncate">
                          {formName || 'Your Store'}
                        </span>
                        <span
                          className="px-2.5 py-1 rounded text-[11px] font-semibold text-white whitespace-nowrap"
                          style={{ backgroundColor: formAccent }}
                        >
                          Sign In
                        </span>
                      </div>
                      <div className="p-6 flex flex-col items-center text-center space-y-4">
                        <div className="w-36 aspect-[560/998] pack-silhouette-shadow flex items-center justify-center">
                          <img
                            src={formArtwork}
                            alt="Storefront pack preview"
                            className="w-full h-full object-contain"
                            referrerPolicy="no-referrer"
                          />
                        </div>
                        <div className="space-y-1">
                          <p className="text-xs text-slate-400 line-clamp-2">
                            {formTagline || 'Your custom tagline appears here.'}
                          </p>
                          <p className="font-mono text-sm font-bold text-slate-100 tabular-nums">
                            {formatUsd(Math.max(100, Math.round(Number(formPriceDollars || 1) * 100)))} / pack
                          </p>
                        </div>
                        <div
                          className="w-full py-2.5 rounded-lg text-xs font-semibold text-white"
                          style={{ backgroundColor: formAccent }}
                        >
                          Swipe Seal to Rip
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* LIQUIDITY & RESERVE TAB */}
              {activeTab === 'liquidity' && (
                <div className="space-y-6">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5">
                      <p className="text-xs text-slate-400">Cash Reserve</p>
                      <p className="font-mono font-bold text-2xl text-slate-50 tabular-nums mt-1">
                        {formatUsd(overview.solvency.treasuryReserveCents)}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5">
                      <p className="text-xs text-slate-400">Surplus Payout Capacity</p>
                      <p className="font-mono font-bold text-2xl text-emerald-400 tabular-nums mt-1">
                        {formatUsd(overview.solvency.merchantPayoutCapacityCents ?? 0)}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5">
                      <p className="text-xs text-slate-400">Buyback & Fulfillment Reserve</p>
                      <p className="font-mono font-bold text-2xl text-amber-300 tabular-nums mt-1">
                        {formatUsd(overview.solvency.totalLiabilitiesCents)}
                      </p>
                    </div>
                    <div className="bg-[#111622] border border-slate-800 rounded-xl p-5">
                      <p className="text-xs text-slate-400">Queued / In-flight Payouts</p>
                      <p className="font-mono font-bold text-2xl text-slate-200 tabular-nums mt-1">
                        {formatUsd(overview.solvency.pendingMerchantPayoutsCents ?? 0)}
                      </p>
                    </div>
                  </div>

                  {/* Stripe Connect Payout Account */}
                  <div className="bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <h4 className="font-display font-semibold text-sm text-slate-100">
                          Stripe Connect Recipient Account
                        </h4>
                        <span
                          className={`text-[10px] font-mono px-2 py-0.5 rounded ${
                            overview.payoutAccount?.payoutsEnabled
                              ? 'bg-emerald-950/60 text-emerald-300 border border-emerald-700/50'
                              : 'bg-amber-950/60 text-amber-300 border border-amber-700/50'
                          }`}
                        >
                          {overview.payoutAccount?.payoutsEnabled ? 'TRANSFERS ACTIVE' : 'ONBOARDING REQUIRED'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
                        {overview.payoutAccount?.payoutsEnabled
                          ? 'Surplus reserves above buyback/fulfillment liabilities are transferred automatically to your Stripe recipient balance.'
                          : 'Complete Stripe-hosted onboarding and verification so merchant surplus payouts and manual reserve withdrawals can be transferred to your recipient balance.'}
                      </p>
                      {overview.payoutAccount?.connectAccountId && (
                        <p className="text-[11px] font-mono text-slate-500">
                          {overview.payoutAccount.connectAccountId}
                        </p>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleConnectOnboarding}
                        className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-100 disabled:opacity-50 inline-flex items-center gap-1.5"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        {overview.payoutAccount?.payoutsEnabled ? 'Re-check Stripe' : 'Set up Stripe Payouts'}
                      </button>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={handleFlushPayouts}
                        className="px-3.5 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 disabled:opacity-50"
                      >
                        Send Queued Payouts
                      </button>
                    </div>
                  </div>

                  <form
                    onSubmit={handleLiquiditySubmit}
                    className="bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-end gap-4"
                  >
                    <div className="space-y-1.5 flex-1">
                      <label className="block text-xs font-medium text-slate-300">Action</label>
                      <select
                        value={liqAction}
                        onChange={(e) => setLiqAction(e.target.value as 'deposit' | 'withdraw')}
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm text-slate-100"
                      >
                        <option value="deposit">Top Up Reserve via Stripe Checkout</option>
                        <option value="withdraw">Pay Out Surplus to Stripe Connect</option>
                      </select>
                    </div>
                    <div className="space-y-1.5 flex-1">
                      <label className="block text-xs font-medium text-slate-300">Amount (USD)</label>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={liqAmountDollars}
                        onChange={(e) => setLiqAmountDollars(e.target.value)}
                        className="w-full px-3.5 py-2.5 rounded-lg bg-[#090C12] border border-slate-800 text-sm font-mono text-slate-100 tabular-nums"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={saving}
                      className="px-5 py-2.5 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-sm font-semibold text-white whitespace-nowrap"
                    >
                      {liqAction === 'deposit' ? 'Continue to Stripe Checkout' : 'Queue Payout'}
                    </button>
                  </form>

                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Merchant Surplus Payouts
                      </h3>
                      <span className="text-xs text-slate-500">
                        {(overview.merchantPayouts || []).length} queued / paid
                      </span>
                    </div>
                    {(overview.merchantPayouts || []).length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400">
                        No surplus payouts yet. Paid rips automatically queue payouts above your buyback and fulfillment liabilities.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="text-left text-slate-500 border-b border-slate-800">
                            <tr>
                              <th className="py-3 px-6 font-medium">Reference</th>
                              <th className="py-3 px-4 font-medium">Status</th>
                              <th className="py-3 px-4 font-medium">Stripe Transfer</th>
                              <th className="py-3 px-6 font-medium text-right">Amount</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {(overview.merchantPayouts || []).slice(0, 15).map((mp) => (
                              <tr key={mp.id}>
                                <td className="py-3 px-6 text-slate-300">
                                  <p className="font-mono">{mp.referenceId || mp.id}</p>
                                  {mp.failureReason && (
                                    <p className="text-[11px] text-amber-300/90 mt-0.5">{mp.failureReason}</p>
                                  )}
                                </td>
                                <td className="py-3 px-4 capitalize">
                                  <span
                                    className={
                                      mp.status === 'completed'
                                        ? 'text-emerald-400'
                                        : mp.status === 'failed'
                                          ? 'text-rose-400'
                                          : 'text-amber-300'
                                    }
                                  >
                                    {mp.status}
                                  </span>
                                </td>
                                <td className="py-3 px-4 font-mono text-slate-400">
                                  {mp.stripeTransferId || '—'}
                                </td>
                                <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-100">
                                  {formatUsd(mp.amountCents)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Per-Set Payout Ceilings
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="text-left text-slate-500 border-b border-slate-800">
                          <tr>
                            <th className="py-3 px-6 font-medium">Set</th>
                            <th className="py-3 px-4 font-medium text-right">Collected</th>
                            <th className="py-3 px-4 font-medium text-right">Paid Out</th>
                            <th className="py-3 px-4 font-medium text-right">Vault Liability</th>
                            <th className="py-3 px-6 font-medium text-right">Max Pull Ceiling</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {overview.setFinancials.map((s) => (
                            <tr key={s.groupId}>
                              <td className="py-3 px-6 font-medium text-slate-100">{s.name}</td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-300">
                                {formatUsd(s.collectedRevenueCents)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-400">
                                {formatUsd(s.paidOutCents)}
                              </td>
                              <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-300">
                                {formatUsd(s.unredeemedVaultCents)}
                              </td>
                              <td className="py-3 px-6 text-right font-mono tabular-nums text-emerald-400">
                                {formatUsd(s.effectiveMaxPayoutCents)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* ORDERS & KYC TAB */}
              {activeTab === 'orders' && (
                <div className="space-y-6">
                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800 flex items-center justify-between">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Active Shipping Labels
                      </h3>
                      <span className="text-xs text-slate-500">
                        {overview.shipments.length} orders
                      </span>
                    </div>
                    {overview.shipments.length === 0 ? (
                      <div className="p-8 text-center text-xs text-slate-400">
                        No physical card shipments requested yet for this store.
                      </div>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead className="text-left text-slate-500 border-b border-slate-800">
                            <tr>
                              <th className="py-3 px-6 font-medium">Card</th>
                              <th className="py-3 px-4 font-medium">Carrier & Label</th>
                              <th className="py-3 px-4 font-medium">TCGplayer Order</th>
                              <th className="py-3 px-6 font-medium text-right">Status</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/70">
                            {overview.shipments.map((sh) => (
                              <tr key={sh.id}>
                                <td className="py-3 px-6 font-medium text-slate-100">
                                  {sh.card.name}
                                </td>
                                <td className="py-3 px-4 text-slate-400 font-mono">
                                  {sh.carrier} · {sh.labelId}
                                </td>
                                <td className="py-3 px-4 text-slate-400 font-mono">
                                  {sh.tcgpOrderId}
                                </td>
                                <td className="py-3 px-6 text-right">
                                  <select
                                    value={sh.status}
                                    onChange={(e) => handleAdvanceShipment(sh.id, e.target.value)}
                                    className="px-2.5 py-1.5 rounded bg-[#090C12] border border-slate-700 text-xs text-slate-200"
                                  >
                                    <option value="label_generated">Label Generated</option>
                                    <option value="tcgp_ordered">TCGplayer Ordered</option>
                                    <option value="in_transit">In Transit</option>
                                    <option value="delivered">Delivered</option>
                                  </select>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Customer Identity Verifications
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="text-left text-slate-500 border-b border-slate-800">
                          <tr>
                            <th className="py-3 px-6 font-medium">Customer</th>
                            <th className="py-3 px-4 font-medium">Document</th>
                            <th className="py-3 px-4 font-medium">Status</th>
                            <th className="py-3 px-6 font-medium text-right">Action</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {overview.customers.map((c) => (
                            <tr key={c.id}>
                              <td className="py-3 px-6">
                                <p className="font-medium text-slate-100">{c.displayName}</p>
                                <p className="text-slate-500 font-mono">{c.email}</p>
                              </td>
                              <td className="py-3 px-4 text-slate-400">
                                {c.kycDocumentType
                                  ? `${c.kycDocumentType} · ****${c.kycDocumentLast4}`
                                  : 'Not submitted'}
                              </td>
                              <td className="py-3 px-4 capitalize text-slate-300">{c.kycStatus}</td>
                              <td className="py-3 px-6 text-right space-x-2">
                                <button
                                  type="button"
                                  onClick={() => handleKycDecision(c.id, 'verified')}
                                  className="px-3 py-1.5 rounded bg-emerald-600/20 hover:bg-emerald-600/35 border border-emerald-500/40 text-emerald-200 font-medium"
                                >
                                  Approve
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleKycDecision(c.id, 'rejected')}
                                  className="px-3 py-1.5 rounded bg-rose-600/15 hover:bg-rose-600/30 border border-rose-500/40 text-rose-200 font-medium"
                                >
                                  Reject
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}

              {/* BILLING & PLAN TAB */}
              {activeTab === 'billing' && (
                <div className="space-y-6">
                  {overview.store.subscriptionStatus === 'past_due' && (
                    <div className="bg-amber-950/30 border border-amber-500/40 rounded-xl p-4 text-xs text-amber-200 leading-relaxed">
                      <strong>Payment past due:</strong> Your last subscription invoice failed. Your storefront remains live during the dunning grace period — update your payment method in the Stripe billing portal to avoid automatic pause.
                    </div>
                  )}
                  {overview.store.cancelAtPeriodEnd && overview.store.subscriptionStatus !== 'canceled' && (
                    <div className="bg-slate-900 border border-slate-700 rounded-xl p-4 text-xs text-slate-200 leading-relaxed">
                      <strong>Cancellation scheduled:</strong> Your subscription will not renew and is set to {overview.store.planTier === 'free' ? 'end' : 'cancel'} on{' '}
                      {new Date(overview.store.currentPeriodEnd).toLocaleDateString()}. Your storefront stays live until then. Resume anytime to restore automatic renewal.
                    </div>
                  )}
                  {overview.store.subscriptionStatus === 'canceled' && (
                    <div className="bg-rose-950/30 border border-rose-500/40 rounded-xl p-4 text-xs text-rose-200 leading-relaxed">
                      <strong>Subscription canceled:</strong> Paid storefront features are paused. Start a new subscription checkout below to reactivate.
                    </div>
                  )}

                  <div className="bg-[#111622] border border-slate-800 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <p className="text-xs text-slate-400">Current Subscription</p>
                      <h3 className="font-display font-bold text-xl text-slate-50">
                        {overview.plan.name} ·{' '}
                        <span className="font-mono tabular-nums">
                          {formatUsd(overview.plan.monthlyPriceCents)}/month
                        </span>
                      </h3>
                      <p className="text-xs text-slate-400">
                        Status: <span className="capitalize text-slate-200">{overview.store.subscriptionStatus}</span>
                        {overview.store.cancelAtPeriodEnd ? ' (cancels at period end)' : ''} ·{' '}
                        Platform fee: {overview.plan.platformFeePct}% / rip ·{' '}
                        {overview.plan.monthlyPriceCents === 0
                          ? 'No monthly billing'
                          : `Next renewal ${new Date(overview.store.currentPeriodEnd).toLocaleDateString()}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {overview.store.planTier !== 'free' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleOpenBillingPortal}
                          className="px-4 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-100 whitespace-nowrap disabled:opacity-50 inline-flex items-center gap-1.5"
                        >
                          Manage Billing <ExternalLink className="w-3 h-3" />
                        </button>
                      )}
                      {overview.store.planTier !== 'free' && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() =>
                            handleToggleSubscription(
                              overview.store.cancelAtPeriodEnd || overview.store.subscriptionStatus === 'canceled'
                                ? 'resume'
                                : 'cancel'
                            )
                          }
                          className="px-4 py-2 rounded-lg border border-slate-700 hover:border-slate-500 text-xs font-medium text-slate-200 whitespace-nowrap disabled:opacity-50"
                        >
                          {overview.store.cancelAtPeriodEnd || overview.store.subscriptionStatus === 'canceled'
                            ? 'Resume Subscription'
                            : 'Cancel Subscription'}
                        </button>
                      )}
                    </div>
                  </div>

                  {pendingPlanSwitch && (
                    <div className="bg-[#141A29] border border-emerald-500/60 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                      <div className="text-xs text-slate-200">
                        Confirm switch to <strong>{pendingPlanSwitch.plan.name}</strong> (
                        {formatUsd(pendingPlanSwitch.plan.monthlyPriceCents)}/month). Preview
                        billing session ready.
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setPendingPlanSwitch(null)}
                          className="px-3.5 py-2 rounded-lg border border-slate-700 text-xs text-slate-300"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleConfirmPlanChange}
                          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
                        >
                          Confirm Switch
                        </button>
                      </div>
                    </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                    {plans.map((p) => {
                      const isCurrent = p.id === overview.plan.id;
                      const isFree = p.monthlyPriceCents === 0;
                      return (
                        <div
                          key={p.id}
                          className={`rounded-xl p-5 border flex flex-col justify-between gap-5 ${
                            isCurrent
                              ? 'bg-[#141A29] border-rose-500/70'
                              : 'bg-[#111622] border-slate-800'
                          }`}
                        >
                          <div className="space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="font-display font-bold text-base text-slate-50">
                                {p.name}
                              </h4>
                              <span className="font-mono text-sm font-semibold text-slate-200 tabular-nums whitespace-nowrap">
                                {isFree
                                  ? '$0/mo'
                                  : `${formatUsd(p.monthlyPriceCents).replace('.00', '')}/mo`}
                              </span>
                            </div>
                            <p className="text-xs text-slate-400">
                              {p.platformFeePct}% platform fee · Up to {p.maxSetsPerStore} sets ·{' '}
                              {p.maxStores} {p.maxStores === 1 ? 'store' : 'stores'}
                            </p>
                          </div>
                          <button
                            type="button"
                            disabled={(isCurrent && !overview.store.cancelAtPeriodEnd) || saving}
                            onClick={() => handleBeginPlanChange(p)}
                            className={`w-full py-2.5 rounded-lg text-xs font-semibold transition-colors ${
                              isCurrent && !overview.store.cancelAtPeriodEnd
                                ? 'bg-slate-800 text-slate-400 cursor-default'
                                : isFree
                                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white'
                                  : 'bg-rose-600 hover:bg-rose-500 text-white'
                            }`}
                          >
                            {isCurrent
                              ? overview.store.cancelAtPeriodEnd
                                ? 'Keep Current Plan'
                                : 'Current Plan'
                              : `Switch to ${p.name}`}
                          </button>
                        </div>
                      );
                    })}
                  </div>

                  <div className="bg-[#111622] border border-slate-800 rounded-xl overflow-hidden">
                    <div className="px-6 py-4 border-b border-slate-800">
                      <h3 className="font-display font-semibold text-base text-slate-100">
                        Billing Invoices
                      </h3>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead className="text-left text-slate-500 border-b border-slate-800">
                          <tr>
                            <th className="py-3 px-6 font-medium">Invoice</th>
                            <th className="py-3 px-4 font-medium">Plan</th>
                            <th className="py-3 px-4 font-medium">Period</th>
                            <th className="py-3 px-4 font-medium">Status</th>
                            <th className="py-3 px-6 font-medium text-right">Amount</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {overview.invoices.map((inv) => (
                            <tr key={inv.id}>
                              <td className="py-3 px-6 font-mono text-slate-300">
                                {inv.stripeInvoiceId}
                              </td>
                              <td className="py-3 px-4 capitalize text-slate-200">
                                {inv.planTier}
                              </td>
                              <td className="py-3 px-4 text-slate-400 tabular-nums">
                                {new Date(inv.periodStart).toLocaleDateString()} –{' '}
                                {new Date(inv.periodEnd).toLocaleDateString()}
                              </td>
                              <td className="py-3 px-4 capitalize text-emerald-400">
                                {inv.status}
                              </td>
                              <td className="py-3 px-6 text-right font-mono tabular-nums text-slate-100">
                                {formatUsd(inv.amountCents)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      <CreateStoreModal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        plans={plans}
        accentPresets={accentPresets}
        packArtworkPresets={packArtworkPresets}
        allSets={allSets}
        initialPlanTier={createPlanTier}
        onCreated={async (newStore) => {
          const nextId = await loadStoresList(newStore.id);
          await loadOverview(nextId || newStore.id);
          onStoresChanged();
          setActiveTab('overview');
          setMessage({
            type: 'info',
            text: `${newStore.name} is now live at /s/${newStore.slug}`,
          });
        }}
      />
    </div>
  );
};
