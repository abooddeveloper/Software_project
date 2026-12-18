import type { WalletTopUpMethod } from '@prisma/client';
import type { MoneyDto, WalletBalanceDto } from './ledger-public-service.interface.js';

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
  cursor?: string;
  limit?: number;
  from?: string;
  to?: string;
  type?: WalletTransactionType;
  sort?: 'asc' | 'desc';
}

export interface WalletTransactionDto {
  transactionId: string;
  type: WalletTransactionType;
  businessReference: string;
  amount: MoneyDto;
  availableAfter: MoneyDto;
  heldAfter: MoneyDto;
  occurredAt: string;
  description: string;
}

export interface PageDto<T> {
  items: T[];
  nextCursor: string | null;
}

export interface TopUpCommand {
  actorUserId: string;
  actorRole: 'CUSTOMER' | 'AGENT';
  method: WalletTopUpMethod;
  amount: string;
  idempotencyKey: string;
  cardToken?: string;
  customerUserId?: string;
}

export interface TopUpResult {
  topUpId: string;
  walletId: string;
  userId: string;
  method: WalletTopUpMethod;
  businessReference: string;
  ledgerTransactionId: string;
  amount: MoneyDto;
  status: 'POSTED' | 'ALREADY_POSTED';
  available: MoneyDto;
  held: MoneyDto;
  total: MoneyDto;
  currency: 'EGP';
  createdAt: string;
}

export interface FundAgentWalletCommand {
  actorUserId: string;
  amount: string;
  idempotencyKey: string;
}

export interface AgentWalletFundingResult {
  walletId: string;
  ledgerTransactionId: string;
  businessReference: string;
  amount: MoneyDto;
  status: 'POSTED' | 'ALREADY_POSTED';
  available: MoneyDto;
  held: MoneyDto;
  createdAt: string;
}

export interface HoldFundsCommand {
  actorUserId: string;
  walletId?: string;
  userId?: string;
  amount: MoneyDto;
  paymentReference: string;
  description: string;
  idempotencyKey?: string;
}
/** Additive integration alias; retains the original command name. */
export type HoldFundsInput = HoldFundsCommand;

export interface CaptureHoldCommand {
  paymentReference: string;
  billerReference: string;
  actorUserId: string;
  idempotencyKey?: string;
  /** When supplied, these positive/zero allocations must sum exactly to the hold. */
  allocations?: {
    billerPayable: MoneyDto;
    feeRevenue?: MoneyDto;
    agentCommissionPayable?: MoneyDto;
  };
}
export type CaptureHoldInput = CaptureHoldCommand;

export interface ReleaseHoldCommand {
  paymentReference: string;
  reason: string;
  actorUserId: string;
  idempotencyKey?: string;
}
export type ReleaseHoldInput = ReleaseHoldCommand;

export interface RefundCompletedPaymentCommand {
  paymentReference: string;
  amount: MoneyDto;
  supportApproverUserId: string;
  approvalReference: string;
  reason: string;
  idempotencyKey: string;
}
export type RefundPaymentInput = RefundCompletedPaymentCommand;

/** Moves an agent's commission for a completed payment from commission payable to the agent wallet. */
export interface CreditAgentCommissionCommand {
  agentUserId: string;
  paymentReference: string;
  amount: MoneyDto;
}

export interface WalletOperationResult {
  walletId: string;
  paymentReference: string;
  businessReference: string;
  ledgerTransactionId: string;
  status: 'POSTED' | 'ALREADY_POSTED';
  available: MoneyDto;
  held: MoneyDto;
  postedAt: string;
}
export type HoldFundsResult = WalletOperationResult;
export type RefundPaymentResult = WalletOperationResult;

export type WalletFinancialEvent = {
  eventId: string;
  name: 'FundsHeld' | 'FundsCaptured' | 'FundsReleased' | 'RefundCompleted';
  occurredAt: string;
  payload: {
    walletId: string;
    paymentReference: string;
    amount: MoneyDto;
    ledgerTransactionId: string;
    actorUserId?: string;
    reason?: string;
  };
};

export type WalletEvent = WalletToppedUpEvent | WalletFinancialEvent;

export interface WalletEventStream {
  readonly events$: import('rxjs').Observable<WalletEvent>;
}

export const WALLET_EVENT_STREAM = Symbol('WALLET_EVENT_STREAM');

export interface WalletService {
  getBalance(userId: string): Promise<WalletBalanceDto>;
  getTransactionHistory(
    userId: string,
    query: GetWalletTransactionHistoryQuery,
  ): Promise<PageDto<WalletTransactionDto>>;
  topUp(command: TopUpCommand): Promise<TopUpResult>;
  holdFunds(command: HoldFundsCommand): Promise<WalletOperationResult>;
  captureHold(command: CaptureHoldCommand): Promise<WalletOperationResult>;
  releaseHold(command: ReleaseHoldCommand): Promise<WalletOperationResult>;
  refundCompletedPayment(command: RefundCompletedPaymentCommand): Promise<WalletOperationResult>;
  fundAgentWallet(command: FundAgentWalletCommand): Promise<AgentWalletFundingResult>;
  creditAgentCommission(
    command: CreditAgentCommissionCommand,
  ): Promise<{ ledgerTransactionId: string }>;
}

/** Payment owns payment state: call capture only after COMPLETED, release only after
 * confirmed FAILED/REJECTED, and leave the hold open while status is UNKNOWN.
 * Refund additionally requires the hold's CAPTURED state as Wallet's completion proof.
 */

export const WALLET_SERVICE = Symbol('WALLET_SERVICE');

export type WalletToppedUpEvent = {
  eventId: string;
  name: 'WalletToppedUp';
  occurredAt: string;
  payload: {
    walletId: string;
    ownerUserId: string;
    actorUserId?: string;
    amount: MoneyDto;
    method: 'SIMULATED_CARD' | 'AGENT_CASH';
    businessReference: string;
    ledgerTransactionId: string;
  };
};
