import { createHash } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  CurrencyCode,
  LedgerAccountCategory,
  LedgerSide,
  LedgerTransactionStatus,
  LedgerTransactionType,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import {
  type LedgerEntryInput,
  type LedgerEntryResult,
  type LedgerWalletHistoryItem,
  type LedgerWalletHistoryPage,
  type LedgerWalletHistoryQuery,
  type LedgerService,
  type LedgerTransactionResult,
  type MoneyDto,
  type PostLedgerTransactionCommand,
  type ReverseLedgerTransactionCommand,
  type WalletLedgerAccountIds,
  type WalletBalanceDto,
} from '../../../shared/interfaces/ledger-public-service.interface.js';

const MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const MAX_REFERENCE_LENGTH = 160;
const MAX_DESCRIPTION_LENGTH = 500;
const CURRENCY: CurrencyCode = CurrencyCode.EGP;
const NORMAL_BALANCE_SIDE: Record<LedgerAccountCategory, LedgerSide> = {
  [LedgerAccountCategory.CUSTOMER_AVAILABLE]: LedgerSide.CREDIT,
  [LedgerAccountCategory.CUSTOMER_HELD]: LedgerSide.CREDIT,
  [LedgerAccountCategory.AGENT_AVAILABLE]: LedgerSide.CREDIT,
  [LedgerAccountCategory.AGENT_HELD]: LedgerSide.CREDIT,
  [LedgerAccountCategory.SYSTEM_FUNDING]: LedgerSide.CREDIT,
  [LedgerAccountCategory.SYSTEM_CLEARING]: LedgerSide.DEBIT,
  [LedgerAccountCategory.BILLER_PAYABLE]: LedgerSide.CREDIT,
  [LedgerAccountCategory.FEE_REVENUE]: LedgerSide.CREDIT,
  [LedgerAccountCategory.AGENT_COMMISSION_PAYABLE]: LedgerSide.CREDIT,
};

const transactionWithEntries = {
  entries: {
    orderBy: { id: 'asc' },
    include: {
      ledgerAccount: {
        include: { wallet: { select: { userId: true } } },
      },
    },
  },
} satisfies Prisma.LedgerTransactionInclude;

type LoadedLedgerTransaction = Prisma.LedgerTransactionGetPayload<{
  include: typeof transactionWithEntries;
}>;

@Injectable()
export class PrismaLedgerService implements LedgerService {
  constructor(private readonly prisma: PrismaService) {}

  async post(command: PostLedgerTransactionCommand): Promise<LedgerTransactionResult> {
    const normalized = this.normalizeCommand(command);
    const requestHash = this.hashRequest(normalized);
    const prior = await this.resolveExisting(this.prisma, normalized, requestHash);
    if (prior) return prior;
    this.assertBalanced(normalized.entries);

    try {
      const posted = await this.prisma.$transaction(
        (tx) => this.writePostingInTransaction(tx, normalized, requestHash),
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      );
      return posted;
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        const raced = await this.resolveExisting(this.prisma, normalized, requestHash);
        if (raced) return raced;
        throw new ConflictException({
          code: 'LEDGER_REFERENCE_ALREADY_USED',
          message: 'The business reference or idempotency key has already been used',
        });
      }
      if (this.isDatabaseLedgerConstraintError(error)) {
        throw new ConflictException({
          code: 'LEDGER_POSTING_REJECTED',
          message: 'The database rejected the ledger posting invariant',
        });
      }
      throw error;
    }
  }

  async postInTransaction(
    tx: Prisma.TransactionClient,
    command: PostLedgerTransactionCommand,
  ): Promise<LedgerTransactionResult> {
    const normalized = this.normalizeCommand(command);
    const requestHash = this.hashRequest(normalized);
    const prior = await this.resolveExisting(tx, normalized, requestHash);
    if (prior) return prior;
    this.assertBalanced(normalized.entries);
    return this.writePostingInTransaction(tx, normalized, requestHash);
  }

  async reverse(command: ReverseLedgerTransactionCommand): Promise<LedgerTransactionResult> {
    const original = await this.getTransaction(command.originalBusinessReference.trim());
    if (!original) {
      throw new NotFoundException({
        code: 'LEDGER_TRANSACTION_NOT_FOUND',
        message: 'The original ledger transaction was not found',
      });
    }
    if (original.businessReference === command.businessReference.trim()) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_REVERSAL',
        message: 'A transaction cannot reverse itself',
      });
    }
    const originalRecord = await this.prisma.ledgerTransaction.findUnique({
      where: { businessReference: original.businessReference },
      select: { type: true, metadata: true },
    });
    if (
      originalRecord?.metadata &&
      typeof originalRecord.metadata === 'object' &&
      !Array.isArray(originalRecord.metadata) &&
      'reversesBusinessReference' in originalRecord.metadata
    ) {
      throw new ConflictException({
        code: 'LEDGER_REVERSAL_OF_REVERSAL_FORBIDDEN',
        message: 'A reversal transaction cannot itself be reversed',
      });
    }

    const metadata = {
      ...command.metadata,
      reversesBusinessReference: original.businessReference,
      reversesTransactionId: original.transactionId,
    };
    const reverseType =
      originalRecord?.type === LedgerTransactionType.PAYMENT_CAPTURE
        ? LedgerTransactionType.PAYMENT_REFUND
        : LedgerTransactionType.ADJUSTMENT;
    return this.post({
      type: reverseType,
      businessReference: command.businessReference,
      idempotencyKey: command.idempotencyKey,
      description: command.description,
      actorUserId: command.actorUserId,
      metadata,
      entries: original.entries.map((entry) => ({
        accountId: entry.accountId,
        category: entry.category,
        ...(entry.ownerId ? { ownerId: entry.ownerId } : {}),
        side: entry.side === LedgerSide.DEBIT ? LedgerSide.CREDIT : LedgerSide.DEBIT,
        amount: entry.amount,
      })),
    });
  }

  async getTransaction(businessReference: string): Promise<LedgerTransactionResult | null> {
    const transaction = await this.prisma.ledgerTransaction.findUnique({
      where: { businessReference },
      include: transactionWithEntries,
    });
    return transaction ? this.toResult(transaction) : null;
  }

  async getWalletBalances(
    walletId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<WalletBalanceDto> {
    const client = tx ?? this.prisma;
    const wallet = await client.wallet.findUnique({
      where: { id: walletId },
      select: { id: true, userId: true, owner: { select: { role: true } } },
    });
    if (!wallet) {
      throw new NotFoundException({ code: 'WALLET_NOT_FOUND', message: 'Wallet not found' });
    }
    const availableCategory =
      wallet.owner.role === UserRole.AGENT
        ? LedgerAccountCategory.AGENT_AVAILABLE
        : LedgerAccountCategory.CUSTOMER_AVAILABLE;
    const heldCategory =
      wallet.owner.role === UserRole.AGENT
        ? LedgerAccountCategory.AGENT_HELD
        : LedgerAccountCategory.CUSTOMER_HELD;
    const entries = await client.ledgerEntry.findMany({
      where: {
        ledgerAccount: { walletId },
        transaction: { status: LedgerTransactionStatus.POSTED },
      },
      select: {
        side: true,
        amount: true,
        ledgerAccount: { select: { category: true } },
      },
    });
    const availableTotal = this.sumAccountEntries(entries, availableCategory);
    const heldTotal = this.sumAccountEntries(entries, heldCategory);
    return {
      walletId: wallet.id,
      userId: wallet.userId,
      available: this.money(availableTotal),
      held: this.money(heldTotal),
      total: this.money(availableTotal.plus(heldTotal)),
      currency: CURRENCY,
      asOf: new Date().toISOString(),
    };
  }

  async getWalletLedgerAccounts(walletId: string): Promise<WalletLedgerAccountIds> {
    const wallet = await this.prisma.wallet.findUnique({
      where: { id: walletId },
      select: { id: true, userId: true, owner: { select: { role: true } } },
    });
    if (!wallet)
      throw new NotFoundException({ code: 'WALLET_NOT_FOUND', message: 'Wallet not found' });
    const availableCategory =
      wallet.owner.role === UserRole.AGENT
        ? LedgerAccountCategory.AGENT_AVAILABLE
        : LedgerAccountCategory.CUSTOMER_AVAILABLE;
    const heldCategory =
      wallet.owner.role === UserRole.AGENT
        ? LedgerAccountCategory.AGENT_HELD
        : LedgerAccountCategory.CUSTOMER_HELD;
    const accounts = await this.prisma.ledgerAccount.findMany({
      where: { walletId, category: { in: [availableCategory, heldCategory] }, currency: CURRENCY },
      select: { id: true, category: true },
    });
    const availableAccountId = accounts.find(
      (account) => account.category === availableCategory,
    )?.id;
    const heldAccountId = accounts.find((account) => account.category === heldCategory)?.id;
    if (!availableAccountId || !heldAccountId) {
      throw new NotFoundException({
        code: 'WALLET_LEDGER_ACCOUNTS_NOT_FOUND',
        message: 'Wallet ledger accounts are not provisioned',
      });
    }
    return {
      walletId,
      userId: wallet.userId,
      role: wallet.owner.role,
      availableAccountId,
      heldAccountId,
    };
  }

  async getWalletHistory(
    walletId: string,
    query: LedgerWalletHistoryQuery,
  ): Promise<LedgerWalletHistoryPage> {
    const filters: Prisma.Sql[] = [];
    if (query.from) filters.push(Prisma.sql`"posted_at" >= ${query.from}`);
    if (query.to) filters.push(Prisma.sql`"posted_at" <= ${query.to}`);
    if (query.type) filters.push(Prisma.sql`"type" = ${query.type}::"LedgerTransactionType"`);
    if (query.cursor) {
      const decoded = this.decodeHistoryCursor(query.cursor);
      const op = query.sort === 'asc' ? Prisma.raw('>') : Prisma.raw('<');
      filters.push(
        Prisma.sql`("posted_at", "id") ${op} (${decoded.postedAt}::timestamptz, ${decoded.id}::uuid)`,
      );
    }
    const filter = filters.length
      ? Prisma.sql`WHERE ${Prisma.join(filters, ' AND ')}`
      : Prisma.empty;
    const direction = Prisma.raw(query.sort === 'asc' ? 'ASC' : 'DESC');
    const rows = await this.prisma.$queryRaw<WalletHistoryRaw[]>(Prisma.sql`
      WITH activity AS (
        SELECT tx."id", tx."business_reference", tx."type", tx."description", tx."posted_at",
          COALESCE(SUM(CASE
            WHEN account."category" IN ('CUSTOMER_AVAILABLE', 'AGENT_AVAILABLE')
              THEN CASE WHEN entry."side" = 'CREDIT' THEN entry."amount" ELSE -entry."amount" END
            ELSE 0 END), 0)::numeric(14,2) AS "available_delta",
          COALESCE(SUM(CASE
            WHEN account."category" IN ('CUSTOMER_HELD', 'AGENT_HELD')
              THEN CASE WHEN entry."side" = 'CREDIT' THEN entry."amount" ELSE -entry."amount" END
            ELSE 0 END), 0)::numeric(14,2) AS "held_delta"
        FROM "ledger_transactions" tx
        JOIN "ledger_entries" entry ON entry."transaction_id" = tx."id"
        JOIN "ledger_accounts" account ON account."id" = entry."ledger_account_id"
        WHERE tx."status" = 'POSTED' AND account."wallet_id" = ${walletId}::uuid
        GROUP BY tx."id", tx."business_reference", tx."type", tx."description", tx."posted_at"
      ), history AS (
        SELECT activity.*,
          SUM(activity."available_delta") OVER (ORDER BY activity."posted_at", activity."id"
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::numeric(14,2) AS "available_after",
          SUM(activity."held_delta") OVER (ORDER BY activity."posted_at", activity."id"
            ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW)::numeric(14,2) AS "held_after"
        FROM activity
      )
      SELECT history."id" AS "transactionId", history."type", history."business_reference" AS "businessReference",
        GREATEST(ABS(history."available_delta"), ABS(history."held_delta"))::numeric(14,2) AS "amount",
        history."available_after" AS "availableAfter", history."held_after" AS "heldAfter",
        history."posted_at" AS "occurredAt", history."description",
        to_char(history."posted_at" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorPostedAt"
      FROM history
      ${filter}
      ORDER BY history."posted_at" ${direction}, history."id" ${direction}
      LIMIT ${query.limit + 1}
    `);
    const hasMore = rows.length > query.limit;
    const pageRows = hasMore ? rows.slice(0, query.limit) : rows;
    const items: LedgerWalletHistoryItem[] = pageRows.map((row) => ({
      transactionId: row.transactionId,
      type: row.type,
      businessReference: row.businessReference,
      amount: this.money(row.amount),
      availableAfter: this.money(row.availableAfter),
      heldAfter: this.money(row.heldAfter),
      occurredAt: row.occurredAt.toISOString(),
      description: row.description,
    }));
    const lastItem = pageRows.at(-1);
    return {
      items,
      nextCursor:
        hasMore && lastItem
          ? this.encodeHistoryCursor(lastItem.cursorPostedAt, lastItem.transactionId)
          : null,
    };
  }

  async getSystemLedgerAccountId(
    category: LedgerAccountCategory,
    externalReference: string,
  ): Promise<string> {
    const account = await this.prisma.ledgerAccount.findFirst({
      where: { category, externalReference, isSystem: true, walletId: null, currency: CURRENCY },
      select: { id: true },
    });
    if (!account) {
      throw new NotFoundException({
        code: 'SYSTEM_LEDGER_ACCOUNT_NOT_FOUND',
        message: 'Required system ledger account is not configured',
        details: { category, externalReference },
      });
    }
    return account.id;
  }

  async getAccountBalance(accountId: string): Promise<MoneyDto> {
    const account = await this.prisma.ledgerAccount.findUnique({
      where: { id: accountId },
      select: { id: true, category: true, currency: true },
    });
    if (!account) {
      throw new NotFoundException({
        code: 'LEDGER_ACCOUNT_NOT_FOUND',
        message: 'Ledger account not found',
      });
    }
    const entries = await this.prisma.ledgerEntry.findMany({
      where: {
        ledgerAccountId: accountId,
        transaction: { status: LedgerTransactionStatus.POSTED },
      },
      select: { side: true, amount: true },
    });
    return this.money(this.sumByNormalBalance(entries, this.normalSide(account.category)));
  }

  private async resolveExisting(
    client: Pick<PrismaService, 'ledgerTransaction'> | Prisma.TransactionClient,
    command: NormalizedCommand,
    requestHash: string,
  ): Promise<LedgerTransactionResult | null> {
    const byKey = await client.ledgerTransaction.findUnique({
      where: { idempotencyKey: command.idempotencyKey },
      select: { businessReference: true, requestHash: true },
    });
    if (byKey) {
      if (
        byKey.requestHash !== requestHash ||
        byKey.businessReference !== command.businessReference
      ) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'The idempotency key was already used for a different ledger request',
        });
      }
      return this.getTransaction(byKey.businessReference);
    }
    const byReference = await client.ledgerTransaction.findUnique({
      where: { businessReference: command.businessReference },
      select: { businessReference: true },
    });
    if (byReference) {
      throw new ConflictException({
        code: 'LEDGER_REFERENCE_ALREADY_USED',
        message: 'The business reference has already been used',
      });
    }
    return null;
  }

  private assertBalanced(entries: readonly NormalizedEntry[]): void {
    const debitTotal = this.total(entries, LedgerSide.DEBIT);
    const creditTotal = this.total(entries, LedgerSide.CREDIT);
    if (!debitTotal.eq(creditTotal)) {
      throw new BadRequestException({
        code: 'UNBALANCED_LEDGER_TRANSACTION',
        message: 'Total debit amount must equal total credit amount',
        details: { debitTotal: debitTotal.toFixed(2), creditTotal: creditTotal.toFixed(2) },
      });
    }
    const maximumAmount = new Prisma.Decimal('999999999999.99');
    if (debitTotal.gt(maximumAmount)) {
      throw new BadRequestException({
        code: 'LEDGER_TOTAL_OUT_OF_RANGE',
        message: 'A ledger transaction total exceeds the supported NUMERIC(14,2) range',
      });
    }
  }

  private async writePostingInTransaction(
    tx: Prisma.TransactionClient,
    normalized: NormalizedCommand,
    requestHash: string,
  ): Promise<LedgerTransactionResult> {
    await this.loadAndValidateAccounts(tx, normalized.entries);
    const transaction = await tx.ledgerTransaction.create({
      data: {
        businessReference: normalized.businessReference,
        idempotencyKey: normalized.idempotencyKey,
        requestHash,
        type: normalized.type,
        description: normalized.description,
        ...(normalized.metadata ? { metadata: normalized.metadata } : {}),
      },
    });
    await tx.ledgerEntry.createMany({
      data: normalized.entries.map((entry) => ({
        transactionId: transaction.id,
        ledgerAccountId: entry.accountId,
        side: entry.side,
        amount: entry.decimalAmount,
      })),
    });
    await tx.ledgerTransaction.update({
      where: { id: transaction.id },
      data: { status: LedgerTransactionStatus.POSTED },
    });
    const result = await this.loadById(tx, transaction.id);
    if (!result) throw new Error('Posted ledger transaction disappeared inside its transaction');
    const dto = this.toResult(result);
    await tx.auditLog.create({
      data: {
        actorUserId: normalized.actorUserId,
        action: 'LEDGER_TRANSACTION_POSTED',
        entityType: 'LEDGER_TRANSACTION',
        entityId: transaction.id,
        reason: `Ledger posting recorded (${normalized.type})`,
        after: {
          businessReference: normalized.businessReference,
          type: normalized.type,
          debitTotal: dto.debitTotal.amount,
          creditTotal: dto.creditTotal.amount,
          entryCount: dto.entries.length,
          requestHash,
        },
      },
    });
    return dto;
  }

  private async loadAndValidateAccounts(
    tx: Prisma.TransactionClient,
    entries: readonly NormalizedEntry[],
  ): Promise<void> {
    const accountIds = [...new Set(entries.map((entry) => entry.accountId))];
    const accounts = await tx.ledgerAccount.findMany({
      where: { id: { in: accountIds } },
      include: { wallet: { select: { userId: true } } },
    });
    const accountsById = new Map(accounts.map((account) => [account.id, account]));
    for (const entry of entries) {
      const account = accountsById.get(entry.accountId);
      if (!account) {
        throw new BadRequestException({
          code: 'LEDGER_ACCOUNT_NOT_FOUND',
          message: 'Every ledger entry must reference an existing ledger account',
          details: { accountId: entry.accountId },
        });
      }
      if (account.category !== entry.category || account.currency !== entry.currency) {
        throw new BadRequestException({
          code: 'LEDGER_ACCOUNT_MISMATCH',
          message: 'The entry category and currency must match the ledger account',
          details: { accountId: entry.accountId },
        });
      }
      if (entry.ownerId && account.wallet?.userId !== entry.ownerId) {
        throw new BadRequestException({
          code: 'LEDGER_ACCOUNT_OWNER_MISMATCH',
          message: 'The entry owner does not match the ledger account owner',
          details: { accountId: entry.accountId },
        });
      }
      if (!account.wallet && entry.ownerId) {
        throw new BadRequestException({
          code: 'LEDGER_SYSTEM_ACCOUNT_HAS_NO_OWNER',
          message: 'System ledger accounts cannot have a wallet owner',
          details: { accountId: entry.accountId },
        });
      }
    }
  }

  private normalizeCommand(command: PostLedgerTransactionCommand): NormalizedCommand {
    const businessReference = command.businessReference.trim();
    const idempotencyKey = command.idempotencyKey.trim();
    const description = command.description.trim();
    if (!businessReference || businessReference.length > MAX_REFERENCE_LENGTH) {
      throw new BadRequestException({
        code: 'INVALID_BUSINESS_REFERENCE',
        message: 'Business reference is required and must be at most 160 characters',
      });
    }
    if (!idempotencyKey || idempotencyKey.length > MAX_REFERENCE_LENGTH) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'Idempotency key is required and must be at most 160 characters',
      });
    }
    if (!description || description.length > MAX_DESCRIPTION_LENGTH) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_DESCRIPTION',
        message: 'Description is required and must be at most 500 characters',
      });
    }
    if (!Object.values(LedgerTransactionType).includes(command.type)) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_TRANSACTION_TYPE',
        message: 'Unsupported ledger transaction type',
      });
    }
    if (!Array.isArray(command.entries) || command.entries.length < 2) {
      throw new BadRequestException({
        code: 'LEDGER_REQUIRES_TWO_ENTRIES',
        message: 'A posted ledger transaction requires at least two entries',
      });
    }
    const entries = command.entries.map((entry) => this.normalizeEntry(entry));
    if (
      !entries.some((entry) => entry.side === LedgerSide.DEBIT) ||
      !entries.some((entry) => entry.side === LedgerSide.CREDIT)
    ) {
      throw new BadRequestException({
        code: 'LEDGER_REQUIRES_DEBITS_AND_CREDITS',
        message: 'A transaction requires at least one debit and one credit',
      });
    }
    const currencies = new Set(entries.map((entry) => entry.currency));
    if (currencies.size !== 1) {
      throw new BadRequestException({
        code: 'LEDGER_CURRENCY_MISMATCH',
        message: 'All entries in a transaction must use the same currency',
      });
    }
    const ownerIds = new Set(entries.flatMap((entry) => (entry.ownerId ? [entry.ownerId] : [])));
    const actorUserId =
      command.actorUserId?.trim() || (ownerIds.size === 1 ? [...ownerIds][0] : undefined);
    if (!actorUserId) {
      throw new BadRequestException({
        code: 'LEDGER_ACTOR_REQUIRED',
        message: 'A financial posting requires an actorUserId or exactly one wallet owner',
      });
    }
    const metadata = command.metadata
      ? Object.fromEntries(
          Object.entries(command.metadata).sort(([left], [right]) => left.localeCompare(right)),
        )
      : undefined;
    return {
      type: command.type,
      businessReference,
      idempotencyKey,
      description,
      actorUserId,
      entries,
      metadata,
    };
  }

  private normalizeEntry(entry: LedgerEntryInput): NormalizedEntry {
    if (!entry.accountId || !Object.values(LedgerAccountCategory).includes(entry.category)) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_ENTRY',
        message: 'Ledger account and category are required',
      });
    }
    if (!Object.values(LedgerSide).includes(entry.side)) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_SIDE',
        message: 'Entry side must be DEBIT or CREDIT',
      });
    }
    if (
      entry.amount.currency !== CURRENCY ||
      typeof entry.amount.amount !== 'string' ||
      !MONEY_PATTERN.test(entry.amount.amount)
    ) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_AMOUNT',
        message: 'Amount must be a positive EGP decimal string with at most two fractional digits',
      });
    }
    const decimalAmount = new Prisma.Decimal(entry.amount.amount);
    if (!decimalAmount.isFinite() || !decimalAmount.gt(0)) {
      throw new BadRequestException({
        code: 'INVALID_LEDGER_AMOUNT',
        message: 'Ledger entry amount must be greater than zero',
      });
    }
    return {
      accountId: entry.accountId,
      category: entry.category,
      ownerId: entry.ownerId,
      side: entry.side,
      currency: entry.amount.currency,
      decimalAmount,
      amount: decimalAmount.toFixed(2),
    };
  }

  private hashRequest(command: NormalizedCommand): string {
    const canonical = {
      type: command.type,
      businessReference: command.businessReference,
      description: command.description,
      actorUserId: command.actorUserId,
      metadata: command.metadata ?? null,
      entries: [...command.entries]
        .map(({ accountId, category, ownerId, side, amount }) => ({
          accountId,
          category,
          ownerId: ownerId ?? null,
          side,
          amount,
        }))
        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right))),
    };
    return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
  }

  private total(entries: readonly NormalizedEntry[], side: LedgerSide): Prisma.Decimal {
    return entries
      .filter((entry) => entry.side === side)
      .reduce((sum, entry) => sum.plus(entry.decimalAmount), new Prisma.Decimal(0));
  }

  private async loadById(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LoadedLedgerTransaction | null> {
    return tx.ledgerTransaction.findUnique({ where: { id }, include: transactionWithEntries });
  }

  private toResult(transaction: LoadedLedgerTransaction): LedgerTransactionResult {
    const entries: LedgerEntryResult[] = transaction.entries.map((entry) => ({
      accountId: entry.ledgerAccountId,
      category: entry.ledgerAccount.category,
      ...(entry.ledgerAccount.wallet ? { ownerId: entry.ledgerAccount.wallet.userId } : {}),
      side: entry.side,
      amount: this.money(entry.amount),
    }));
    const debitTotal = transaction.entries
      .filter((entry) => entry.side === LedgerSide.DEBIT)
      .reduce((sum, entry) => sum.plus(entry.amount), new Prisma.Decimal(0));
    const creditTotal = transaction.entries
      .filter((entry) => entry.side === LedgerSide.CREDIT)
      .reduce((sum, entry) => sum.plus(entry.amount), new Prisma.Decimal(0));
    return {
      transactionId: transaction.id,
      businessReference: transaction.businessReference,
      requestHash: transaction.requestHash,
      type: transaction.type,
      description: transaction.description,
      metadata: this.metadataRecord(transaction.metadata),
      entries,
      debitTotal: this.money(debitTotal),
      creditTotal: this.money(creditTotal),
      postedAt: transaction.postedAt.toISOString(),
    };
  }

  private sumAccountEntries(
    entries: readonly {
      side: LedgerSide;
      amount: Prisma.Decimal;
      ledgerAccount: { category: LedgerAccountCategory };
    }[],
    category: LedgerAccountCategory,
  ): Prisma.Decimal {
    return this.sumByNormalBalance(
      entries.filter((entry) => entry.ledgerAccount.category === category),
      this.normalSide(category),
    );
  }

  private sumByNormalBalance(
    entries: readonly { side: LedgerSide; amount: Prisma.Decimal }[],
    normalSide: LedgerSide,
  ): Prisma.Decimal {
    return entries.reduce(
      (sum, entry) => sum.plus(entry.side === normalSide ? entry.amount : entry.amount.negated()),
      new Prisma.Decimal(0),
    );
  }

  private normalSide(category: LedgerAccountCategory): LedgerSide {
    return NORMAL_BALANCE_SIDE[category];
  }

  private money(amount: Prisma.Decimal): MoneyDto {
    return { amount: amount.toFixed(2), currency: CURRENCY };
  }

  // The cursor keeps PostgreSQL's full microsecond timestamp. A JavaScript Date only keeps
  // milliseconds, which made pages repeat (asc) or skip (desc) rows.
  private encodeHistoryCursor(postedAt: string, transactionId: string): string {
    return Buffer.from(`${postedAt}|${transactionId}`).toString('base64url');
  }

  private decodeHistoryCursor(cursor: string): { postedAt: string; id: string } {
    const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
    const [postedAt, id] = decoded.split('|');
    if (
      !postedAt ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(postedAt) ||
      Number.isNaN(new Date(postedAt).getTime()) ||
      !id ||
      !/^[0-9a-f-]{36}$/i.test(id)
    ) {
      throw new BadRequestException({
        code: 'INVALID_HISTORY_CURSOR',
        message: 'History cursor is invalid',
      });
    }
    return { postedAt, id };
  }

  private metadataRecord(value: Prisma.JsonValue | null): Readonly<Record<string, string>> | null {
    if (value === null || Array.isArray(value) || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if (!Object.values(record).every((field) => typeof field === 'string')) return null;
    return record as Readonly<Record<string, string>>;
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }

  private isDatabaseLedgerConstraintError(error: unknown): boolean {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2004', 'P2010'].includes(error.code)
    ) {
      return true;
    }
    return (
      error instanceof Error &&
      /not a balanced double-entry posting|posting would make wallet ledger account|ledger_entries_amount_positive_check/i.test(
        error.message,
      )
    );
  }
}

interface NormalizedEntry {
  accountId: string;
  category: LedgerAccountCategory;
  ownerId?: string;
  side: LedgerSide;
  currency: CurrencyCode;
  decimalAmount: Prisma.Decimal;
  amount: string;
}

interface NormalizedCommand {
  type: LedgerTransactionType;
  businessReference: string;
  idempotencyKey: string;
  description: string;
  actorUserId: string;
  entries: readonly NormalizedEntry[];
  metadata?: Readonly<Record<string, string>>;
}

interface WalletHistoryRaw {
  transactionId: string;
  type: LedgerTransactionType;
  businessReference: string;
  amount: Prisma.Decimal;
  availableAfter: Prisma.Decimal;
  heldAfter: Prisma.Decimal;
  occurredAt: Date;
  description: string;
  cursorPostedAt: string;
}
