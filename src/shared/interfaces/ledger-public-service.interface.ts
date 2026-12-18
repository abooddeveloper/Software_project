import type { LedgerAccountCategory, LedgerSide, LedgerTransactionType } from '@prisma/client';
import type { Prisma, UserRole } from '@prisma/client';

export interface MoneyDto {
  amount: string;
  currency: 'EGP';
}

/** Public name for decimal-string money values; `amount` is never a JS number. */
export type Money = MoneyDto;

export interface WalletBalanceDto {
  walletId: string;
  userId: string;
  available: MoneyDto;
  held: MoneyDto;
  total: MoneyDto;
  currency: 'EGP';
  asOf: string;
}

export interface WalletLedgerAccountIds {
  walletId: string;
  userId: string;
  role: UserRole;
  availableAccountId: string;
  heldAccountId: string;
}

export interface LedgerWalletHistoryQuery {
  cursor?: string;
  limit: number;
  from?: Date;
  to?: Date;
  type?: LedgerTransactionType;
  sort: 'asc' | 'desc';
}

export interface LedgerWalletHistoryItem {
  transactionId: string;
  type: LedgerTransactionType;
  businessReference: string;
  amount: MoneyDto;
  availableAfter: MoneyDto;
  heldAfter: MoneyDto;
  occurredAt: string;
  description: string;
}

export interface LedgerWalletHistoryPage {
  items: LedgerWalletHistoryItem[];
  nextCursor: string | null;
}

export interface LedgerEntryInput {
  accountId: string;
  category: LedgerAccountCategory;
  ownerId?: string;
  side: LedgerSide;
  amount: MoneyDto;
}

export interface PostLedgerTransactionCommand {
  type: LedgerTransactionType;
  businessReference: string;
  idempotencyKey: string;
  description: string;
  entries: readonly LedgerEntryInput[];
  actorUserId?: string;
  metadata?: Readonly<Record<string, string>>;
}

export interface ReverseLedgerTransactionCommand {
  originalBusinessReference: string;
  businessReference: string;
  idempotencyKey: string;
  description: string;
  actorUserId?: string;
  metadata?: Readonly<Record<string, string>>;
}

export type LedgerEntryResult = LedgerEntryInput;

export interface LedgerTransactionResult {
  transactionId: string;
  businessReference: string;
  requestHash: string;
  type: LedgerTransactionType;
  description: string;
  metadata: Readonly<Record<string, string>> | null;
  entries: readonly LedgerEntryResult[];
  debitTotal: MoneyDto;
  creditTotal: MoneyDto;
  postedAt: string;
}

/** Cross-module boundary for journal writes and ledger-derived balance reads. */
export interface LedgerService {
  post(command: PostLedgerTransactionCommand): Promise<LedgerTransactionResult>;
  postInTransaction(
    tx: Prisma.TransactionClient,
    command: PostLedgerTransactionCommand,
  ): Promise<LedgerTransactionResult>;
  reverse(command: ReverseLedgerTransactionCommand): Promise<LedgerTransactionResult>;
  getTransaction(businessReference: string): Promise<LedgerTransactionResult | null>;
  getWalletBalances(walletId: string, tx?: Prisma.TransactionClient): Promise<WalletBalanceDto>;
  getWalletLedgerAccounts(walletId: string): Promise<WalletLedgerAccountIds>;
  getWalletHistory(
    walletId: string,
    query: LedgerWalletHistoryQuery,
  ): Promise<LedgerWalletHistoryPage>;
  getSystemLedgerAccountId(
    category: LedgerAccountCategory,
    externalReference: string,
  ): Promise<string>;
  getAccountBalance(accountId: string): Promise<MoneyDto>;
}

export type LedgerPublicService = LedgerService;
export const LEDGER_SERVICE = Symbol('LEDGER_SERVICE');
