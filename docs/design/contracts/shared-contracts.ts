/**
 * PayLink cross-module contracts. Framework-neutral by design: feature modules
 * may import these types without importing another module's persistence layer.
 * Runtime validation belongs in each owning module's DTO/pipe implementation.
 */

export enum UserRole {
  CUSTOMER = 'CUSTOMER',
  AGENT = 'AGENT',
  ADMIN = 'ADMIN',
  SUPPORT = 'SUPPORT',
}

export enum VerificationLevel {
  BASIC = 'BASIC',
  VERIFIED = 'VERIFIED',
}

export enum PaymentStatus {
  INITIATED = 'INITIATED',
  FUNDS_HELD = 'FUNDS_HELD',
  SENT_TO_BILLER = 'SENT_TO_BILLER',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  UNKNOWN = 'UNKNOWN',
  REJECTED = 'REJECTED',
  REFUNDED = 'REFUNDED',
}

/** Values are serialized as strings over REST and stored as Prisma Decimal. */
export type DecimalString = string;
export type CurrencyCode = 'EGP';
export type UUID = string;
export type ISODateTime = string;

export interface MoneyDto {
  amount: DecimalString;
  currency: CurrencyCode;
}

/**
 * Amounts are positive decimal strings. Round once, half-up, to the currency
 * scale (EGP 2 decimal places) at a defined business boundary; never use JS
 * number arithmetic. Prisma Decimal is the internal arithmetic type.
 */
export const MONEY_CONTRACT = {
  currency: 'EGP',
  scale: 2,
  rounding: 'ROUND_HALF_UP',
  transport: 'base-10 decimal string',
} as const;

// Accounts & Authentication public read contract
export interface UserSummary {
  userId: UUID;
  role: UserRole;
  verificationLevel: VerificationLevel;
  status: 'ACTIVE' | 'BLOCKED';
}

// Wallet REST and cross-module DTOs
export interface GetWalletBalanceQuery {
  /** The authenticated user may omit this; cross-module callers pass an ID. */
  userId?: UUID;
}

export interface WalletBalanceDto {
  walletId: UUID;
  userId: UUID;
  available: MoneyDto;
  held: MoneyDto;
  total: MoneyDto;
  currency: CurrencyCode;
  asOf: ISODateTime;
}

export interface HoldFundsCommand {
  actorUserId: UUID;
  walletId?: UUID;
  userId?: UUID;
  amount: MoneyDto;
  paymentReference: string;
  description: string;
  idempotencyKey?: string;
}

export interface CaptureHoldCommand {
  paymentReference: string;
  billerReference: string;
  idempotencyKey: string;
  actorUserId: UUID;
}

export interface ReleaseHoldCommand {
  paymentReference: string;
  reason: string;
  idempotencyKey?: string;
  actorUserId: UUID;
}

export interface RefundCompletedPaymentCommand {
  paymentReference: string;
  idempotencyKey: string;
  amount: MoneyDto;
  supportApproverUserId: UUID;
  approvalReference: string;
  reason: string;
}

export interface WalletOperationResult {
  walletId: UUID;
  paymentReference: string;
  businessReference: string;
  ledgerTransactionId: UUID;
  status: 'POSTED' | 'ALREADY_POSTED';
  available: MoneyDto;
  held: MoneyDto;
  postedAt: ISODateTime;
  postedAt: ISODateTime;
}

export type WalletTransactionType =
  | 'TOP_UP_CARD'
  | 'TOP_UP_AGENT_CASH'
  | 'HOLD'
  | 'CAPTURE'
  | 'HOLD_RELEASE'
  | 'COMPLETED_PAYMENT_REFUND'
  | 'AGENT_COMMISSION'
  | 'ADJUSTMENT';

export interface GetWalletTransactionHistoryQuery {
  userId?: UUID;
  cursor?: string;
  limit?: number;
  from?: ISODateTime;
  to?: ISODateTime;
  type?: WalletTransactionType;
  sort?: 'asc' | 'desc';
}

export interface WalletTransactionDto {
  transactionId: UUID;
  type: WalletTransactionType;
  businessReference: string;
  amount: MoneyDto;
  availableAfter: MoneyDto;
  heldAfter: MoneyDto;
  occurredAt: ISODateTime;
  description: string;
}

export interface PageDto<T> {
  items: T[];
  nextCursor: string | null;
}

/** Implemented/exported by WalletModule for injected cross-module use. */
export interface WalletPublicService {
  getBalance(userId: UUID): Promise<WalletBalanceDto>;
  getTransactionHistory(
    userId: UUID,
    query: GetWalletTransactionHistoryQuery,
  ): Promise<PageDto<WalletTransactionDto>>;
  holdFunds(command: HoldFundsCommand): Promise<WalletOperationResult>;
  captureHold(command: CaptureHoldCommand): Promise<WalletOperationResult>;
  releaseHold(command: ReleaseHoldCommand): Promise<WalletOperationResult>;
  refundCompletedPayment(command: RefundCompletedPaymentCommand): Promise<WalletOperationResult>;
  topUp(command: TopUpPublicCommand): Promise<WalletOperationResult>;
}

/** Earlier/specialized alias retained for modules that want a narrow Wallet surface. */
export interface WalletPaymentPublicService {
  holdFunds(command: HoldFundsCommand): Promise<WalletOperationResult>;
  captureHold(command: CaptureHoldCommand): Promise<WalletOperationResult>;
  releaseHold(command: ReleaseHoldCommand): Promise<WalletOperationResult>;
  refundCompletedPayment(command: RefundCompletedPaymentCommand): Promise<WalletOperationResult>;
  getTransactionHistory(
    query: GetWalletTransactionHistoryQuery,
  ): Promise<PageDto<WalletTransactionDto>>;
}

export interface TopUpPublicCommand {
  actorUserId: UUID;
  actorRole: 'CUSTOMER' | 'AGENT';
  method: 'SIMULATED_CARD' | 'AGENT_CASH';
  amount: DecimalString;
  idempotencyKey: string;
  cardToken?: string;
  customerUserId?: UUID;
}

// Top-up commands and provider boundary
export interface SimulatedCardTopUpCommand {
  walletId: UUID;
  amount: MoneyDto;
  idempotencyKey: string;
  cardToken: string;
  actorUserId: UUID;
}

export interface AgentCashTopUpCommand {
  customerWalletId: UUID;
  agentWalletId: UUID;
  amount: MoneyDto;
  idempotencyKey: string;
  agentUserId: UUID;
}

export interface CardTopUpProvider {
  authorize(input: {
    cardToken: string;
    amount: MoneyDto;
    businessReference: string;
  }): Promise<{ approved: boolean; providerReference: string; declineCode?: string }>;
}

export interface TopUpPublicService {
  simulatedCardTopUp(command: SimulatedCardTopUpCommand): Promise<WalletOperationResult>;
  agentCashTopUp(command: AgentCashTopUpCommand): Promise<WalletOperationResult>;
}

// Immutable, double-entry ledger vocabulary
export enum LedgerAccountCategory {
  CUSTOMER_AVAILABLE = 'CUSTOMER_AVAILABLE',
  CUSTOMER_HELD = 'CUSTOMER_HELD',
  AGENT_AVAILABLE = 'AGENT_AVAILABLE',
  /** Agent-held funds while a bill payment is unresolved. */
  AGENT_HELD = 'AGENT_HELD',
  SYSTEM_FUNDING = 'SYSTEM_FUNDING',
  SYSTEM_CLEARING = 'SYSTEM_CLEARING',
  BILLER_PAYABLE = 'BILLER_PAYABLE',
  FEE_REVENUE = 'FEE_REVENUE',
  AGENT_COMMISSION_PAYABLE = 'AGENT_COMMISSION_PAYABLE',
}

export enum LedgerSide {
  DEBIT = 'DEBIT',
  CREDIT = 'CREDIT',
}

export interface LedgerEntryDto {
  accountId: UUID;
  category: LedgerAccountCategory;
  ownerId?: UUID;
  side: LedgerSide;
  amount: MoneyDto;
}

export interface PostLedgerTransactionCommand {
  type: LedgerTransactionType;
  businessReference: string;
  idempotencyKey: string;
  description: string;
  entries: readonly LedgerEntryDto[];
  actorUserId?: UUID;
  metadata?: Readonly<Record<string, string>>;
}

export enum LedgerTransactionType {
  CARD_TOP_UP = 'CARD_TOP_UP',
  AGENT_CASH_TOP_UP = 'AGENT_CASH_TOP_UP',
  PAYMENT_HOLD = 'PAYMENT_HOLD',
  PAYMENT_CAPTURE = 'PAYMENT_CAPTURE',
  PAYMENT_HOLD_RELEASE = 'PAYMENT_HOLD_RELEASE',
  PAYMENT_REFUND = 'PAYMENT_REFUND',
  AGENT_COMMISSION = 'AGENT_COMMISSION',
  ADJUSTMENT = 'ADJUSTMENT',
}

export interface ReverseLedgerTransactionCommand {
  originalBusinessReference: string;
  businessReference: string;
  idempotencyKey: string;
  description: string;
  actorUserId?: UUID;
  metadata?: Readonly<Record<string, string>>;
}

export interface LedgerTransactionDto {
  transactionId: UUID;
  businessReference: string;
  requestHash: string;
  type: LedgerTransactionType;
  description: string;
  metadata: Readonly<Record<string, string>> | null;
  entries: readonly LedgerEntryDto[];
  debitTotal: MoneyDto;
  creditTotal: MoneyDto;
  postedAt: ISODateTime;
}

/** Implemented/exported by LedgerModule; entries are append-only once posted. */
export interface LedgerPublicService {
  post(command: PostLedgerTransactionCommand): Promise<LedgerTransactionDto>;
  reverse(command: ReverseLedgerTransactionCommand): Promise<LedgerTransactionDto>;
  getTransaction(businessReference: string): Promise<LedgerTransactionDto | null>;
  getWalletBalances(walletId: UUID): Promise<WalletBalanceDto>;
  getAccountBalance(accountId: UUID): Promise<MoneyDto>;
}

// Standard API error envelope
export interface ApiErrorDto {
  code: string;
  message: string;
  statusCode: number;
  details: unknown;
  timestamp: ISODateTime;
  path: string;
}

// In-process domain event contracts; event name is the discriminant.
export interface DomainEvent<TName extends string, TPayload> {
  eventId: UUID;
  name: TName;
  occurredAt: ISODateTime;
  payload: TPayload;
}

export type UserRegisteredEvent = DomainEvent<
  'UserRegistered',
  {
    userId: UUID;
    role: UserRole;
    verificationLevel: VerificationLevel;
    walletId: UUID;
  }
>;

export type WalletToppedUpEvent = DomainEvent<
  'WalletToppedUp',
  {
    walletId: UUID;
    ownerUserId: UUID;
    amount: MoneyDto;
    method: 'SIMULATED_CARD' | 'AGENT_CASH';
    businessReference: string;
    ledgerTransactionId: UUID;
  }
>;

export type FundsHeldEvent = DomainEvent<
  'FundsHeld',
  {
    walletId: UUID;
    paymentReference: string;
    amount: MoneyDto;
    ledgerTransactionId: UUID;
  }
>;

export type FundsCapturedEvent = DomainEvent<
  'FundsCaptured',
  {
    walletId: UUID;
    paymentReference: string;
    amount: MoneyDto;
    ledgerTransactionId: UUID;
  }
>;

export type FundsReleasedEvent = DomainEvent<
  'FundsReleased',
  {
    walletId: UUID;
    paymentReference: string;
    amount: MoneyDto;
    reason: string;
    ledgerTransactionId: UUID;
  }
>;

export type PaymentCompletedEvent = DomainEvent<
  'PaymentCompleted',
  {
    paymentReference: string;
    customerUserId: UUID;
    amount: MoneyDto;
    fee: MoneyDto;
  }
>;

export type PaymentFailedEvent = DomainEvent<
  'PaymentFailed',
  {
    paymentReference: string;
    customerUserId: UUID;
    reasonCode: string;
  }
>;

export type RefundCompletedEvent = DomainEvent<
  'RefundCompleted',
  {
    paymentReference: string;
    walletId: UUID;
    amount: MoneyDto;
    supportApproverUserId: UUID;
    approvalReference: string;
    ledgerTransactionId: UUID;
  }
>;

export type PayLinkDomainEvent =
  | UserRegisteredEvent
  | WalletToppedUpEvent
  | FundsHeldEvent
  | FundsCapturedEvent
  | FundsReleasedEvent
  | PaymentCompletedEvent
  | PaymentFailedEvent
  | RefundCompletedEvent;
