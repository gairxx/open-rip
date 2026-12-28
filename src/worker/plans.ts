import type { PlanTier } from './types.ts';

/** Platform-managed economics for the $0 hosted affiliate tier. */
export const HOSTED_PACK_PRICE_CENTS = 100;
export const HOSTED_TARGET_MAX_EV_PCT = 78;
export const HOSTED_INITIAL_RESERVE_CENTS = 100000;

export interface SaaSPlanConfig {
  id: PlanTier;
  name: string;
  audience: string;
  monthlyPriceCents: number;
  platformFeePct: number;
  maxStores: number;
  maxSetsPerStore: number;
  customDomainEnabled: boolean;
  customPackPriceEnabled: boolean;
  priorityFulfillment: boolean;
  features: string[];
}

export const SAAS_PLANS: Record<PlanTier, SaaSPlanConfig> = {
  free: {
    id: 'free',
    name: 'Free',
    audience: 'Hosted affiliate storefront',
    monthlyPriceCents: 0,
    platformFeePct: 90.0,
    maxStores: 1,
    maxSetsPerStore: 2,
    customDomainEnabled: false,
    customPackPriceEnabled: false,
    priorityFulfillment: false,
    features: [
      '$0 monthly fee — launch in minutes',
      'You keep 10% of every rip (90% platform fee)',
      'Platform-managed pricing, odds & reserves',
      '1 hosted storefront with up to 2 sets',
    ],
  },
  starter: {
    id: 'starter',
    name: 'Starter',
    audience: 'For first-time card shops',
    monthlyPriceCents: 4900,
    platformFeePct: 4.0,
    maxStores: 1,
    maxSetsPerStore: 3,
    customDomainEnabled: false,
    customPackPriceEnabled: true,
    priorityFulfillment: false,
    features: [
      '1 live rip storefront on GrailRip URL',
      'Up to 3 active TCGplayer sets',
      'Automated solvency ceiling guard',
      'You keep 96% of every rip (4% platform fee)',
    ],
  },
  growth: {
    id: 'growth',
    name: 'Growth',
    audience: 'For growing rip brands',
    monthlyPriceCents: 14900,
    platformFeePct: 2.0,
    maxStores: 1,
    maxSetsPerStore: 25,
    customDomainEnabled: true,
    customPackPriceEnabled: true,
    priorityFulfillment: false,
    features: [
      'Custom domain mapping (shop.yourbrand.com)',
      'Up to 25 active TCGplayer sets',
      'Custom branding, pack art & pricing',
      'You keep 98% of every rip (2% platform fee)',
    ],
  },
  scale: {
    id: 'scale',
    name: 'Scale',
    audience: 'For high-volume operators',
    monthlyPriceCents: 39900,
    platformFeePct: 0.75,
    maxStores: 5,
    maxSetsPerStore: 100,
    customDomainEnabled: true,
    customPackPriceEnabled: true,
    priorityFulfillment: true,
    features: [
      'Up to 5 independent storefronts',
      'Unlimited TCGplayer set catalogs',
      'Dedicated EV margin & reserve controls',
      'You keep 99.25% of every rip (0.75% fee)',
    ],
  },
};

export const STORE_ACCENT_PRESETS: Array<{ id: string; label: string; hex: string }> = [
  { id: 'rose', label: 'Crimson', hex: '#e11d48' },
  { id: 'amber', label: 'Solar Amber', hex: '#d97706' },
  { id: 'emerald', label: 'Emerald', hex: '#059669' },
  { id: 'cobalt', label: 'Cobalt', hex: '#2563eb' },
  { id: 'indigo', label: 'Royal Indigo', hex: '#4f46e5' },
];

export const PACK_ARTWORK_PRESETS: Array<{ id: string; label: string; url: string }> = [
  {
    id: 'rips_cutout',
    label: 'RIPS Holographic Pack',
    url: '/assets/aistudio/rips_pack_cutout.png',
  },
  {
    id: 'vault_foil',
    label: 'Obsidian Vault Foil',
    url: '/src/assets/images/booster_pack_foil_1796516515012.jpg',
  },
];

const RESERVED_SLUGS = new Set([
  'api',
  'admin',
  'studio',
  'merchant',
  'dashboard',
  'billing',
  'login',
  'signup',
  'register',
  'pricing',
  'assets',
  'src',
  'static',
  'store',
  'stores',
  'health',
  'support',
  'terms',
  'privacy',
]);

export function sanitizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
}

export function isValidStoreSlug(slug: string): boolean {
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(slug)) return false;
  if (RESERVED_SLUGS.has(slug)) return false;
  return true;
}

export function sanitizeHexColor(raw: string, fallback = '#e11d48'): string {
  const trimmed = String(raw || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase();
  return fallback;
}

export function sanitizeArtworkUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return PACK_ARTWORK_PRESETS[0].url;
  if (
    trimmed.startsWith('/assets/') ||
    trimmed.startsWith('/src/assets/')
  ) {
    // Disallow path traversal segments
    if (trimmed.includes('..')) return PACK_ARTWORK_PRESETS[0].url;
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Fall through to safe default
  }
  return PACK_ARTWORK_PRESETS[0].url;
}

export function sanitizeCustomDomain(raw: string | undefined): string {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed) return '';
  // Reject schemes, paths, ports, whitespace, or IP literals
  if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(trimmed)) {
    return '';
  }
  if (trimmed === 'localhost' || trimmed.endsWith('.local') || /^\d+\.\d+\.\d+\.\d+$/.test(trimmed)) {
    return '';
  }
  return trimmed.slice(0, 100);
}

export function getPublicPlansList(): SaaSPlanConfig[] {
  return [SAAS_PLANS.free, SAAS_PLANS.starter, SAAS_PLANS.growth, SAAS_PLANS.scale];
}
