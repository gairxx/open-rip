export type UserRole = 'collector' | 'merchant' | 'admin';
export type KycStatus = 'unverified' | 'pending' | 'verified' | 'rejected';
export type CardRarityTier = 'common' | 'uncommon' | 'holo' | 'ultra' | 'secret' | 'grail';
export type TcgGameId = 'pokemon' | 'one-piece' | 'magic' | 'yugioh' | 'lorcana';
export type PullStatus =
  | 'pulled'
  | 'unclaimed'
  | 'vaulted'
  | 'sold_back'
  | 'shipping_requested'
  | 'shipped'
  | 'delivered'
  | 'revoked';
export type ShipmentStatus = 'label_generated' | 'tcgp_ordered' | 'in_transit' | 'delivered';

export interface ShippingAddress {
  fullName: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface UserProfile {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  balanceCents: number;
  kycStatus: KycStatus;
  kycSubmittedAt?: string;
  kycDocumentType?: string;
  kycDocumentLast4?: string;
  kycNotes?: string;
  shippingAddress?: ShippingAddress;
  clawbackDebtCents?: number;
  stripeConnectAccountId?: string;
  connectPayoutsEnabled?: boolean;
  createdAt: string;
}

export interface PokemonSet {
  groupId: number;
  categoryId: number;
  game: TcgGameId;
  gameLabel: string;
  name: string;
  abbreviation: string;
  publishedOn: string;
  series: string;
  cardCount: number;
  source: 'tcgplayer_official' | 'tcgcsv_mirror' | 'curated_vault';
}

export interface PokemonCard {
  productId: number;
  groupId: number;
  categoryId?: number;
  game?: TcgGameId;
  gameLabel?: string;
  setName: string;
  name: string;
  number: string;
  rarityLabel: string;
  rarityTier: CardRarityTier;
  holoStyle: 'regular' | 'holo' | 'cosmos' | 'v' | 'vmax' | 'rainbow' | 'gold-secret';
  marketPriceCents: number;
  lowPriceCents: number;
  midPriceCents: number;
  imageUrl: string;
  tcgplayerUrl: string;
  inStock: boolean;
  availableListings: number;
  hp?: string;
  cardType?: string;
}

export interface TierOddsSummary {
  tier: CardRarityTier;
  label: string;
  probability: number;
  eligibleCount: number;
  gatedCount: number;
  avgPriceCents: number;
  maxPriceCents: number;
}

export interface PullRecord {
  id: string;
  userId: string;
  userEmail: string;
  groupId: number;
  setName: string;
  card: PokemonCard;
  packCostCents: number;
  paymentSource: 'wallet' | 'stripe' | 'free_play';
  pullKind: 'paid' | 'free_play';
  claimPriceCents?: number;
  claimedAt?: string;
  stripePaymentId?: string;
  status: PullStatus;
  maxAffordableAtPullCents: number;
  expectedValueAtPullCents: number;
  fairOddsProbability: number;
  createdAt: string;
  resolvedAt?: string;
  shipmentId?: string;
}

export interface FreePlayOddsData {
  cardOdds: Record<number, number>;
  odds: TierOddsSummary[];
  expectedValueCents: number;
  boostExponent: number;
  eligibleCount: number;
}

export interface PublicPullHighlight {
  id: string;
  collectorHandle: string;
  setName: string;
  cardName: string;
  cardNumber: string;
  imageUrl: string;
  rarityLabel: string;
  rarityTier: CardRarityTier;
  marketPriceCents: number;
  pullKind?: 'paid' | 'free_play';
  createdAt: string;
}

export interface ShipmentOrder {
  id: string;
  pullId: string;
  userId: string;
  userEmail: string;
  card: PokemonCard;
  shippingAddress: ShippingAddress;
  tcgpOrderId: string;
  tcgpStockVerified: boolean;
  tcgpWholesaleCostCents: number;
  carrier: 'USPS Priority' | 'UPS SurePost' | 'FedEx Ground';
  trackingNumber: string;
  labelId: string;
  weightOz: number;
  postageCostCents: number;
  status: ShipmentStatus;
  createdAt: string;
  updatedAt: string;
}

export interface WithdrawalRequest {
  id: string;
  userId: string;
  userEmail: string;
  amountCents: number;
  destinationLabel: string;
  stripeTransferId: string;
  status: 'processing' | 'completed' | 'failed';
  failureReason?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface MerchantPayout {
  id: string;
  storeId: string;
  ownerId: string;
  amountCents: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  stripeTransferId: string;
  idempotencyKey: string;
  referenceId: string;
  failureReason: string;
  createdAt: string;
  updatedAt: string;
}

export interface LedgerEntry {
  id: string;
  type: string;
  amountCents: number;
  userId?: string;
  referenceId: string;
  description: string;
  createdAt: string;
}

export interface MonthlyMetric {
  month: string;
  label: string;
  grossSalesCents: number;
  buybackAndFulfillmentCents: number;
  netProfitCents: number;
  ripsCount: number;
  shipmentsCount: number;
}

export interface SolvencyMetrics {
  treasuryReserveCents: number;
  safetyBufferCents: number;
  totalUserWalletsCents: number;
  pendingWithdrawalsCents: number;
  unredeemedVaultLiabilityCents: number;
  pendingFulfillmentCents: number;
  pendingMerchantPayoutsCents?: number;
  earmarkedStoreReservesCents?: number;
  totalLiabilitiesCents: number;
  maxAffordableCardCents: number;
  merchantPayoutCapacityCents?: number;
  targetMaxEvCents: number;
  solvencyRatio: number;
  isSolvent: boolean;
}

export interface SetSolvencySummary {
  groupId: number;
  name?: string;
  abbreviation?: string;
  collectedRevenueCents: number;
  allocatedSeedCents: number;
  paidOutCents: number;
  unredeemedVaultCents: number;
  netAvailableForSetCents: number;
  effectiveMaxPayoutCents: number;
  totalRips: number;
}

export interface AdminOverview {
  solvency: SolvencyMetrics;
  setFinancials: SetSolvencySummary[];
  kpis: {
    totalRips: number;
    totalGrossSalesCents: number;
    totalNetProfitCents: number;
    activeShipments: number;
    pendingKycCount: number;
    totalUsers: number;
  };
  monthlyHistory: MonthlyMetric[];
  rarityCounts: Record<string, number>;
  shipments: ShipmentOrder[];
  users: UserProfile[];
  withdrawals: WithdrawalRequest[];
  recentPulls: PullRecord[];
  recentLedger: LedgerEntry[];
}

export type PlanTier = 'free' | 'starter' | 'growth' | 'scale';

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

export interface AccentPreset {
  id: string;
  label: string;
  hex: string;
}

export interface PackArtworkPreset {
  id: string;
  label: string;
  url: string;
}

export interface PublicStorePage {
  id: string;
  slug: string;
  title: string;
  body: string;
  sortOrder: number;
}

export interface PublicStoreSummary {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  accentColor: string;
  packArtworkUrl: string;
  packPriceCents: number;
  enabledSetIds: number[];
  customDomain: string;
  status: 'live' | 'paused';
  totalRips: number;
  createdAt: string;
  supportEmail?: string;
  heroBadge?: string;
  seoTitle?: string;
  seoDescription?: string;
  trackingGaId?: string;
  trackingMetaPixelId?: string;
  trackingTiktokPixelId?: string;
  pages?: PublicStorePage[];
}

export interface MerchantPromoCode {
  id: string;
  code: string;
  label: string;
  discountCents: number;
  percentOff: number;
  maxRedemptions: number;
  redeemedCount: number;
  active: boolean;
  startsAt?: string;
  endsAt?: string;
}

export interface MerchantStorePage {
  id: string;
  slug: string;
  title: string;
  body: string;
  enabled: boolean;
  sortOrder: number;
}

export interface MerchantStore {
  id: string;
  slug: string;
  ownerId: string;
  name: string;
  tagline: string;
  accentColor: string;
  packArtworkUrl: string;
  packPriceCents: number;
  enabledSetIds: number[];
  customDomain: string;
  status: 'live' | 'paused';
  planTier: PlanTier;
  subscriptionStatus: 'active' | 'trialing' | 'past_due' | 'canceled';
  stripeSubscriptionId?: string;
  checkoutSessionId?: string;
  cancelAtPeriodEnd?: boolean;
  currentPeriodEnd: string;
  monthlyHistory: MonthlyMetric[];
  createdAt: string;
  updatedAt: string;
  supportEmail?: string;
  heroBadge?: string;
  seoTitle?: string;
  seoDescription?: string;
  trackingGaId?: string;
  trackingMetaPixelId?: string;
  trackingTiktokPixelId?: string;
  pages?: MerchantStorePage[];
  promoCodes?: MerchantPromoCode[];
  solvency?: SolvencyMetrics;
  liquidity?: {
    treasuryReserveCents: number;
    safetyBufferCents: number;
    targetMaxEvCents: number;
    totalRevenueCents: number;
    totalPayoutsCents: number;
    totalFulfillmentSpendCents: number;
    lastUpdatedAt: string;
  };
  stats?: {
    totalRips: number;
    monthlyRevenueCents: number;
    activeShipments: number;
  };
}

export interface SubscriptionInvoice {
  id: string;
  storeId: string;
  ownerId: string;
  planTier: PlanTier;
  amountCents: number;
  status: 'paid' | 'pending';
  stripeInvoiceId: string;
  periodStart: string;
  periodEnd: string;
  createdAt: string;
}

export interface MerchantStoreOverview {
  store: MerchantStore;
  plan: SaaSPlanConfig;
  solvency: SolvencyMetrics;
  setFinancials: SetSolvencySummary[];
  merchantPayouts?: MerchantPayout[];
  payoutAccount?: {
    hasConnectAccount?: boolean;
    connectAccountId?: string; // legacy, not returned by hardened API
    payoutsEnabled: boolean;
    kycStatus: KycStatus;
  };
  kpis: {
    totalRips: number;
    totalGrossSalesCents: number;
    totalNetProfitCents: number;
    activeShipments: number;
    pendingKycCount?: number;
    customerCount?: number;
  };
  monthlyHistory: MonthlyMetric[];
  recentPulls: PullRecord[];
  shipments: ShipmentOrder[];
  customers: Array<{
    id: string;
    displayName: string;
    emailMasked?: string;
    email?: string; // legacy
    role?: UserRole;
    kycStatus: KycStatus;
    kycSubmittedAt?: string;
    shippingAddress?: ShippingAddress;
    createdAt: string;
  }>;
  invoices: SubscriptionInvoice[];
  allSets: PokemonSet[];
}
