export type UserRole = 'collector' | 'merchant' | 'admin';

export type PlanTier = 'free' | 'starter' | 'growth' | 'scale';

export type SubscriptionStatus = 'active' | 'trialing' | 'past_due' | 'canceled';

export type KycStatus = 'unverified' | 'pending' | 'verified' | 'rejected';

export type CardRarityTier = 'common' | 'uncommon' | 'holo' | 'ultra' | 'secret' | 'grail';

export type TcgGameId = 'pokemon' | 'one-piece' | 'magic' | 'yugioh' | 'lorcana';

export type PullStatus = 'pulled' | 'vaulted' | 'sold_back' | 'shipping_requested' | 'shipped' | 'delivered';

export type ShipmentStatus =
  | 'label_generated'
  | 'tcgp_ordered'
  | 'in_transit'
  | 'delivered';

export interface ShippingAddress {
  fullName: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

export interface User {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  role: UserRole;
  balanceCents: number;
  kycStatus: KycStatus;
  kycSubmittedAt?: string;
  kycDocumentType?: string;
  kycDocumentLast4?: string;
  kycNotes?: string;
  shippingAddress?: ShippingAddress;
  stripeConnectAccountId?: string;
  connectPayoutsEnabled?: boolean;
  createdAt: string;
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

export interface StorePage {
  id: string;
  storeId: string;
  slug: string;
  title: string;
  body: string;
  enabled: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface PromoCode {
  id: string;
  storeId: string;
  code: string;
  label: string;
  discountCents: number;
  percentOff: number;
  maxRedemptions: number;
  redeemedCount: number;
  active: boolean;
  startsAt?: string;
  endsAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RipStore {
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
  subscriptionStatus: SubscriptionStatus;
  stripeSubscriptionId?: string;
  currentPeriodEnd: string;
  liquidity: LiquidityPool;
  monthlyHistory: MonthlyMetric[];
  createdAt: string;
  updatedAt: string;
  stripeSecretKey: string;
  stripeWebhookSecret: string;
  stripePublishableKey: string;
  supportEmail: string;
  heroBadge: string;
  seoTitle: string;
  seoDescription: string;
  trackingGaId: string;
  trackingMetaPixelId: string;
  trackingTiktokPixelId: string;
  pages: StorePage[];
  promoCodes: PromoCode[];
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

export interface PullRecord {
  id: string;
  storeId: string;
  userId: string;
  userEmail: string;
  groupId: number;
  setName: string;
  card: PokemonCard;
  packCostCents: number;
  paymentSource: 'wallet' | 'stripe';
  stripePaymentId?: string;
  status: PullStatus;
  maxAffordableAtPullCents: number;
  expectedValueAtPullCents: number;
  fairOddsProbability: number;
  createdAt: string;
  resolvedAt?: string;
  shipmentId?: string;
}

export interface ShipmentOrder {
  id: string;
  storeId: string;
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
  createdAt: string;
}

export interface LedgerEntry {
  id: string;
  storeId?: string;
  type:
    | 'stripe_deposit'
    | 'pack_rip_revenue'
    | 'buyback_credit'
    | 'withdrawal_payout'
    | 'fulfillment_cost'
    | 'treasury_injection'
    | 'treasury_withdrawal'
    | 'subscription_charge';
  amountCents: number;
  userId?: string;
  referenceId: string;
  description: string;
  createdAt: string;
}

export interface MonthlyMetric {
  month: string; // e.g. '2026-07'
  label: string; // e.g. 'Jul'
  grossSalesCents: number;
  buybackAndFulfillmentCents: number;
  netProfitCents: number;
  ripsCount: number;
  shipmentsCount: number;
}

export interface LiquidityPool {
  treasuryReserveCents: number;
  safetyBufferCents: number;
  targetMaxEvCents: number;
  totalRevenueCents: number;
  totalPayoutsCents: number;
  totalFulfillmentSpendCents: number;
  lastUpdatedAt: string;
}

export interface StoreData {
  adminCredentialHash?: string;
  stores: RipStore[];
  invoices: SubscriptionInvoice[];
  users: User[];
  pulls: PullRecord[];
  shipments: ShipmentOrder[];
  withdrawals: WithdrawalRequest[];
  ledger: LedgerEntry[];
  monthlyHistory: MonthlyMetric[];
  liquidity: LiquidityPool;
}

export interface SetSolvencySummary {
  groupId: number;
  collectedRevenueCents: number;
  allocatedSeedCents: number;
  paidOutCents: number;
  unredeemedVaultCents: number;
  netAvailableForSetCents: number;
  effectiveMaxPayoutCents: number;
  totalRips: number;
}

