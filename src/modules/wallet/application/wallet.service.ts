import { createHash, randomUUID } from 'node:crypto';
import {
  Inject,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AccountStatus,
  CurrencyCode,
  LedgerAccountCategory,
  LedgerSide,
  LedgerTransactionType,
  Prisma,
  UserRole,
  WalletTopUpMethod,
  WalletTopUpStatus,
  WalletHoldStatus,
} from '@prisma/client';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import { LEDGER_SERVICE } from '../../../shared/interfaces/ledger-public-service.interface.js';
import type {
  LedgerEntryInput,
  LedgerService,
} from '../../../shared/interfaces/ledger-public-service.interface.js';
import type {
  GetWalletTransactionHistoryQuery,
  PageDto,
  TopUpCommand,
  TopUpResult,
  WalletService as WalletServiceContract,
  WalletTransactionDto,
  WalletTransactionType,
  WalletToppedUpEvent,
  HoldFundsCommand,
  CaptureHoldCommand,
  ReleaseHoldCommand,
  RefundCompletedPaymentCommand,
  WalletOperationResult,
  WalletFinancialEvent,
  FundAgentWalletCommand,
  CreditAgentCommissionCommand,
  AgentWalletFundingResult,
} from '../../../shared/interfaces/wallet-public-service.interface.js';
import { WalletEventBus } from './wallet-event-bus.service.js';
import { SimulatedCardTopUpProvider } from './simulated-card-top-up.provider.js';

const MONEY_PATTERN = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/;
const MAX_TOTAL = new Prisma.Decimal('999999999999.99');
const WALLET_TO_LEDGER_TYPE: Record<WalletTransactionType, LedgerTransactionType> = {
  TOP_UP_CARD: LedgerTransactionType.CARD_TOP_UP,
  TOP_UP_AGENT_CASH: LedgerTransactionType.AGENT_CASH_TOP_UP,
  HOLD: LedgerTransactionType.PAYMENT_HOLD,
  CAPTURE: LedgerTransactionType.PAYMENT_CAPTURE,
  HOLD_RELEASE: LedgerTransactionType.PAYMENT_HOLD_RELEASE,
  COMPLETED_PAYMENT_REFUND: LedgerTransactionType.PAYMENT_REFUND,
  AGENT_COMMISSION: LedgerTransactionType.AGENT_COMMISSION,
  ADJUSTMENT: LedgerTransactionType.ADJUSTMENT,
};
const LEDGER_TO_WALLET_TYPE: Record<LedgerTransactionType, WalletTransactionType> = {
  CARD_TOP_UP: 'TOP_UP_CARD',
  AGENT_CASH_TOP_UP: 'TOP_UP_AGENT_CASH',
  PAYMENT_HOLD: 'HOLD',
  PAYMENT_CAPTURE: 'CAPTURE',
  PAYMENT_HOLD_RELEASE: 'HOLD_RELEASE',
  PAYMENT_REFUND: 'COMPLETED_PAYMENT_REFUND',
  AGENT_COMMISSION: 'AGENT_COMMISSION',
  ADJUSTMENT: 'ADJUSTMENT',
};

@Injectable()
export class WalletService implements WalletServiceContract {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    @Inject(LEDGER_SERVICE) private readonly ledger: LedgerService,
    private readonly events: WalletEventBus,
    private readonly simulatedCard: SimulatedCardTopUpProvider,
  ) {}

  async getBalance(userId: string) {
    const wallet = await this.findWalletForUser(userId);
    return this.ledger.getWalletBalances(wallet.id);
  }

  async getTransactionHistory(
    userId: string,
    query: GetWalletTransactionHistoryQuery,
  ): Promise<PageDto<WalletTransactionDto>> {
    const wallet = await this.findWalletForUser(userId);
    const sort = query.sort ?? 'desc';
    const limit = query.limit ?? 20;
    const from = query.from ? new Date(query.from) : undefined;
    const to = query.to ? new Date(query.to) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: 'Date filters must be valid ISO timestamps',
      });
    }
    if (from && to && from > to) {
      throw new BadRequestException({
        code: 'INVALID_DATE_RANGE',
        message: '`from` must be earlier than or equal to `to`',
      });
    }
    const ledgerType = query.type ? WALLET_TO_LEDGER_TYPE[query.type] : undefined;
    const history = await this.ledger.getWalletHistory(wallet.id, {
      cursor: query.cursor,
      limit,
      from,
      to,
      type: ledgerType,
      sort,
    });
    return {
      items: history.items.map((item) => ({ ...item, type: LEDGER_TO_WALLET_TYPE[item.type] })),
      nextCursor: history.nextCursor,
    };
  }

  async topUp(command: TopUpCommand): Promise<TopUpResult> {
    const amount = this.parseAmount(command.amount);
    const clientKey = command.idempotencyKey.trim();
    if (!clientKey || clientKey.length > 160) {
      throw new BadRequestException({
        code: 'INVALID_IDEMPOTENCY_KEY',
        message: 'An idempotency key of at most 160 characters is required',
      });
    }
    // Client keys are only unique per caller; scope them so two users can reuse the same key.
    const idempotencyKey = this.scopeIdempotencyKey(command.actorUserId, clientKey);
    if (command.method === WalletTopUpMethod.SIMULATED_CARD) {
      if (
        command.actorRole !== UserRole.CUSTOMER ||
        !command.cardToken?.trim() ||
        command.customerUserId !== undefined
      ) {
        throw new ForbiddenException({
          code: 'CARD_TOP_UP_NOT_ALLOWED',
          message: 'Simulated card top-ups are limited to the authenticated customer wallet',
        });
      }
    } else if (command.method === WalletTopUpMethod.AGENT_CASH) {
      if (command.actorRole !== UserRole.AGENT || !command.customerUserId || command.cardToken) {
        throw new ForbiddenException({
          code: 'AGENT_CASH_TOP_UP_NOT_ALLOWED',
          message: 'Agent cash top-ups require an authorized agent and customer',
        });
      }
    } else {
      throw new BadRequestException({
        code: 'INVALID_TOP_UP_METHOD',
        message: 'Unsupported wallet top-up method',
      });
    }

    const actor = await this.accounts.findPrincipalById(command.actorUserId);
    if (!actor || actor.status !== AccountStatus.ACTIVE || actor.role !== command.actorRole) {
      throw new ForbiddenException({
        code: 'ACCOUNT_BLOCKED_OR_UNAVAILABLE',
        message: 'The acting account cannot perform this wallet operation',
      });
    }
    const targetUserId =
      command.method === WalletTopUpMethod.SIMULATED_CARD ? actor.userId : command.customerUserId!;
    const recipient = await this.accounts.findPrincipalById(targetUserId);
    if (!recipient)
      throw new NotFoundException({
        code: 'ACCOUNT_NOT_FOUND',
        message: 'Customer account not found',
      });
    if (recipient.role !== UserRole.CUSTOMER) {
      throw new ForbiddenException({
        code: 'CUSTOMER_WALLET_REQUIRED',
        message: 'Top-ups can only credit a customer wallet',
      });
    }
    if (
      recipient.status !== AccountStatus.ACTIVE &&
      command.method === WalletTopUpMethod.SIMULATED_CARD
    ) {
      throw new ForbiddenException({
        code: 'ACCOUNT_BLOCKED',
        message: 'Blocked accounts cannot receive top-ups',
      });
    }
    const recipientWallet = await this.findWalletForUser(recipient.userId);
    const sourceAgentWallet =
      command.method === WalletTopUpMethod.AGENT_CASH
        ? await this.findWalletForUser(actor.userId)
        : undefined;
    const existing = await this.findExistingTopUp(idempotencyKey);
    if (existing) {
      this.assertSameRequest(existing, {
        amount,
        actorUserId: actor.userId,
        recipientWalletId: recipientWallet.id,
        sourceAgentWalletId: sourceAgentWallet?.id,
        method: command.method,
      });
      if (existing.status === WalletTopUpStatus.DECLINED) {
        throw new ConflictException({
          code: 'CARD_DECLINED',
          message: 'The simulated card authorization was declined',
        });
      }
      return this.toTopUpResult(existing, 'ALREADY_POSTED');
    }

    const businessReference = `TOPUP:${randomUUID()}`;
    const recipientLedgerAccounts = await this.ledger.getWalletLedgerAccounts(recipientWallet.id);
    const debitAccount =
      command.method === WalletTopUpMethod.SIMULATED_CARD
        ? await this.ledger.getSystemLedgerAccountId(
            LedgerAccountCategory.SYSTEM_CLEARING,
            'SIMULATED_CARD_GATEWAY',
          )
        : (await this.ledger.getWalletLedgerAccounts(sourceAgentWallet!.id)).availableAccountId;
    const debitCategory =
      command.method === WalletTopUpMethod.SIMULATED_CARD
        ? LedgerAccountCategory.SYSTEM_CLEARING
        : LedgerAccountCategory.AGENT_AVAILABLE;
    const authorization =
      command.method === WalletTopUpMethod.SIMULATED_CARD
        ? await this.simulatedCard.authorize({ cardToken: command.cardToken!, businessReference })
        : undefined;
    if (authorization && !authorization.approved) {
      const declined = await this.prisma.$transaction(async (tx) => {
        const record = await tx.walletTopUp.create({
          data: {
            walletId: recipientWallet.id,
            sourceAgentWalletId: null,
            actorUserId: actor.userId,
            method: WalletTopUpMethod.SIMULATED_CARD,
            status: WalletTopUpStatus.PENDING,
            amount,
            currency: CurrencyCode.EGP,
            businessReference,
            idempotencyKey,
            requestHash: '0'.repeat(64),
            providerReference: authorization.providerReference,
          },
        });
        const declinedRecord = await tx.walletTopUp.update({
          where: { id: record.id },
          data: {
            status: WalletTopUpStatus.DECLINED,
            declineCode: authorization.declineCode,
            completedAt: new Date(),
          },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: actor.userId,
            action: 'WALLET_TOP_UP_DECLINED',
            entityType: 'WALLET_TOP_UP',
            entityId: declinedRecord.id,
            reason: 'Simulated card authorization declined',
            after: {
              walletId: recipientWallet.id,
              amount: amount.toFixed(2),
              method: WalletTopUpMethod.SIMULATED_CARD,
              declineCode: authorization.declineCode,
              businessReference,
            },
          },
        });
        return declinedRecord;
      });
      void declined;
      throw new ConflictException({
        code: 'CARD_DECLINED',
        message: 'The simulated card authorization was declined',
      });
    }

    const ledgerCommand = {
      type:
        command.method === WalletTopUpMethod.SIMULATED_CARD
          ? LedgerTransactionType.CARD_TOP_UP
          : LedgerTransactionType.AGENT_CASH_TOP_UP,
      businessReference,
      idempotencyKey,
      description:
        command.method === WalletTopUpMethod.SIMULATED_CARD
          ? 'Simulated card wallet top-up'
          : 'Agent cash wallet top-up',
      actorUserId: actor.userId,
      metadata: { method: command.method, walletId: recipientWallet.id },
      entries: [
        {
          accountId: debitAccount,
          category: debitCategory,
          ...(command.method === WalletTopUpMethod.AGENT_CASH ? { ownerId: actor.userId } : {}),
          side: LedgerSide.DEBIT,
          amount: { amount: amount.toFixed(2), currency: 'EGP' as const },
        },
        {
          accountId: recipientLedgerAccounts.availableAccountId,
          category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
          ownerId: recipient.userId,
          side: LedgerSide.CREDIT,
          amount: { amount: amount.toFixed(2), currency: 'EGP' as const },
        },
      ],
    } as const;

    let created: { topUp: WalletTopUpRecord; ledgerTransactionId: string };
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await this.accounts.lockActiveWalletAccount(tx, actor.userId, actor.role);
        if (command.method === WalletTopUpMethod.SIMULATED_CARD) {
          await this.accounts.lockActiveWalletAccount(tx, recipient.userId, UserRole.CUSTOMER);
        }
        if (command.method === WalletTopUpMethod.AGENT_CASH) {
          const agentBalances = await this.ledger.getWalletBalances(sourceAgentWallet!.id, tx);
          if (new Prisma.Decimal(agentBalances.available.amount).lt(amount)) {
            throw new ConflictException({
              code: 'INSUFFICIENT_FUNDS',
              message: 'The agent wallet does not have enough available funds',
              details: {
                required: amount.toFixed(2),
                available: agentBalances.available.amount,
                currency: 'EGP',
              },
            });
          }
        }
        const ledgerResult = await this.ledger.postInTransaction(tx, ledgerCommand);
        const pending = await tx.walletTopUp.create({
          data: {
            walletId: recipientWallet.id,
            sourceAgentWalletId: sourceAgentWallet?.id,
            actorUserId: actor.userId,
            method: command.method,
            status: WalletTopUpStatus.PENDING,
            amount,
            currency: CurrencyCode.EGP,
            businessReference,
            idempotencyKey,
            requestHash: ledgerResult.requestHash,
            providerReference: authorization?.providerReference,
          },
        });
        const approved = await tx.walletTopUp.update({
          where: { id: pending.id },
          data: {
            status: WalletTopUpStatus.APPROVED,
            ledgerTransactionId: ledgerResult.transactionId,
            completedAt: new Date(),
          },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: actor.userId,
            action: 'WALLET_TOP_UP_APPROVED',
            entityType: 'WALLET_TOP_UP',
            entityId: approved.id,
            reason:
              approved.method === WalletTopUpMethod.AGENT_CASH
                ? 'Agent cash top-up'
                : 'Simulated card top-up',
            after: {
              walletId: approved.walletId,
              customerUserId: recipient.userId,
              sourceAgentWalletId: sourceAgentWallet?.id ?? null,
              amount: approved.amount.toFixed(2),
              method: approved.method,
              businessReference: approved.businessReference,
              ledgerTransactionId: ledgerResult.transactionId,
            },
          },
        });
        return { topUp: approved, ledgerTransactionId: ledgerResult.transactionId };
      });
    } catch (error) {
      if (this.isUniqueConstraintError(error) || this.isIdempotencyConflict(error)) {
        const raced = await this.findExistingTopUp(idempotencyKey);
        if (raced) {
          this.assertSameRequest(raced, {
            amount,
            actorUserId: actor.userId,
            recipientWalletId: recipientWallet.id,
            sourceAgentWalletId: sourceAgentWallet?.id,
            method: command.method,
          });
          return this.toTopUpResult(raced, 'ALREADY_POSTED');
        }
        throw new ConflictException({
          code: 'TOP_UP_REFERENCE_ALREADY_USED',
          message: 'This top-up reference or idempotency key has already been used',
        });
      }
      throw error;
    }

    const event: WalletToppedUpEvent = {
      eventId: randomUUID(),
      name: 'WalletToppedUp',
      occurredAt: new Date().toISOString(),
      payload: {
        walletId: created.topUp.walletId,
        ownerUserId: recipient.userId,
        actorUserId: actor.userId,
        amount: { amount: created.topUp.amount.toFixed(2), currency: 'EGP' },
        method: created.topUp.method,
        businessReference: created.topUp.businessReference,
        ledgerTransactionId: created.ledgerTransactionId,
      },
    };
    this.events.publish(event);
    return this.toTopUpResult(
      { ...created.topUp, ledgerTransactionId: created.ledgerTransactionId },
      'POSTED',
    );
  }

  async fundAgentWallet(command: FundAgentWalletCommand): Promise<AgentWalletFundingResult> {
    const amount = this.parseAmount(command.amount);
    const clientKey = command.idempotencyKey.trim();
    if (!clientKey || clientKey.length > 160) {
      throw this.badRequest(
        'INVALID_IDEMPOTENCY_KEY',
        'An idempotency key of at most 160 characters is required',
      );
    }
    const idempotencyKey = this.scopeIdempotencyKey(command.actorUserId, `AGENT_FUND:${clientKey}`);
    const actor = await this.accounts.findPrincipalById(command.actorUserId);
    if (!actor || actor.status !== AccountStatus.ACTIVE || actor.role !== UserRole.AGENT) {
      throw new ForbiddenException({
        code: 'AGENT_FUNDING_NOT_ALLOWED',
        message: 'Only an active agent can fund their own wallet',
      });
    }
    const wallet = await this.findWalletForUser(actor.userId);
    const accounts = await this.ledger.getWalletLedgerAccounts(wallet.id);
    const businessReference = `AGENT_FUND:${idempotencyKey}`;
    const existing = await this.ledger.getTransaction(businessReference);
    if (existing) {
      if (
        existing.metadata?.agentUserId !== actor.userId ||
        existing.metadata?.walletId !== wallet.id ||
        existing.metadata?.amount !== amount.toFixed(2) ||
        existing.metadata?.idempotencyKey !== clientKey
      ) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This idempotency key was used for a different agent funding request',
        });
      }
      const balances = await this.ledger.getWalletBalances(wallet.id);
      return {
        walletId: wallet.id,
        ledgerTransactionId: existing.transactionId,
        businessReference,
        amount: { amount: amount.toFixed(2), currency: 'EGP' },
        status: 'ALREADY_POSTED',
        available: balances.available,
        held: balances.held,
        createdAt: existing.postedAt,
      };
    }
    const fundingAccountId = await this.ledger.getSystemLedgerAccountId(
      LedgerAccountCategory.SYSTEM_FUNDING,
      'GENERAL',
    );
    const posted = await this.prisma.$transaction(async (tx) => {
      await this.accounts.lockActiveWalletAccount(tx, actor.userId, UserRole.AGENT);
      const result = await this.ledger.postInTransaction(tx, {
        type: LedgerTransactionType.ADJUSTMENT,
        businessReference,
        idempotencyKey,
        description: 'Simulated agent wallet funding',
        actorUserId: actor.userId,
        metadata: {
          fundingKind: 'AGENT_WALLET',
          agentUserId: actor.userId,
          walletId: wallet.id,
          amount: amount.toFixed(2),
          idempotencyKey: clientKey,
        },
        entries: [
          {
            accountId: fundingAccountId,
            category: LedgerAccountCategory.SYSTEM_FUNDING,
            side: LedgerSide.DEBIT,
            amount: { amount: amount.toFixed(2), currency: 'EGP' },
          },
          {
            accountId: accounts.availableAccountId,
            category: LedgerAccountCategory.AGENT_AVAILABLE,
            ownerId: actor.userId,
            side: LedgerSide.CREDIT,
            amount: { amount: amount.toFixed(2), currency: 'EGP' },
          },
        ],
      });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.userId,
          action: 'AGENT_WALLET_FUNDED',
          entityType: 'WALLET',
          entityId: wallet.id,
          reason: 'Simulated system funding credited to agent wallet',
          after: {
            walletId: wallet.id,
            amount: amount.toFixed(2),
            businessReference,
            ledgerTransactionId: result.transactionId,
          },
        },
      });
      return result;
    });
    const balances = await this.ledger.getWalletBalances(wallet.id);
    return {
      walletId: wallet.id,
      ledgerTransactionId: posted.transactionId,
      businessReference,
      amount: { amount: amount.toFixed(2), currency: 'EGP' },
      status: 'POSTED',
      available: balances.available,
      held: balances.held,
      createdAt: posted.postedAt,
    };
  }

  /** US-16 AC2: credit the agent's commission as an AGENT_COMMISSION ledger posting. */
  async creditAgentCommission(
    command: CreditAgentCommissionCommand,
  ): Promise<{ ledgerTransactionId: string }> {
    const amount = this.parseAmount(command.amount?.amount);
    this.assertCurrency(command.amount?.currency);
    const paymentReference = this.parseReference(command.paymentReference, 'payment reference');
    const accounts = await this.getLedgerAccountsForUser(command.agentUserId);
    if (accounts.role !== UserRole.AGENT) {
      throw new ForbiddenException({
        code: 'AGENT_WALLET_REQUIRED',
        message: 'Commission can only be credited to an agent wallet',
      });
    }
    const payableAccountId = await this.ledger.getSystemLedgerAccountId(
      LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
      'PAYLINK',
    );
    const businessReference = `COMMISSION:${paymentReference}`;
    const posted = await this.prisma.$transaction(async (tx) => {
      const result = await this.ledger.postInTransaction(tx, {
        type: LedgerTransactionType.AGENT_COMMISSION,
        businessReference,
        idempotencyKey: businessReference,
        description: `Agent commission for ${paymentReference}`,
        actorUserId: command.agentUserId,
        metadata: { paymentReference, walletId: accounts.walletId },
        entries: [
          {
            accountId: payableAccountId,
            category: LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
            side: LedgerSide.DEBIT,
            amount: { amount: amount.toFixed(2), currency: 'EGP' },
          },
          {
            accountId: accounts.availableAccountId,
            category: LedgerAccountCategory.AGENT_AVAILABLE,
            ownerId: command.agentUserId,
            side: LedgerSide.CREDIT,
            amount: { amount: amount.toFixed(2), currency: 'EGP' },
          },
        ],
      });
      await tx.auditLog.create({
        data: {
          actorUserId: command.agentUserId,
          action: 'AGENT_COMMISSION_CREDITED',
          entityType: 'WALLET',
          entityId: accounts.walletId,
          reason: 'Commission for a completed agent payment',
          after: {
            paymentReference,
            amount: amount.toFixed(2),
            ledgerTransactionId: result.transactionId,
          },
        },
      });
      return result;
    });
    return { ledgerTransactionId: posted.transactionId };
  }

  async holdFunds(command: HoldFundsCommand): Promise<WalletOperationResult> {
    const amount = this.parseAmount(command.amount?.amount);
    this.assertCurrency(command.amount?.currency);
    const paymentReference = this.parseReference(command.paymentReference, 'payment reference');
    const description = this.parseDescription(command.description, 'Payment hold');
    if (!command.walletId && !command.userId) {
      throw this.badRequest('WALLET_REFERENCE_REQUIRED', 'Provide walletId or userId');
    }
    const accounts = command.walletId
      ? await this.ledger.getWalletLedgerAccounts(command.walletId)
      : await this.getLedgerAccountsForUser(command.userId!);
    if (command.userId && accounts.userId !== command.userId) {
      throw this.badRequest('WALLET_OWNER_MISMATCH', 'The wallet does not belong to userId');
    }
    this.assertOwnerActor(command.actorUserId, accounts.userId);
    if (accounts.role !== UserRole.CUSTOMER && accounts.role !== UserRole.AGENT) {
      throw new ForbiddenException({
        code: 'WALLET_ROLE_NOT_ALLOWED',
        message: 'Only customer or agent wallets can be held',
      });
    }
    const idempotencyKey = this.idempotencyKey(command.idempotencyKey, `HOLD:${paymentReference}`);
    const businessReference = `HOLD:${paymentReference}`;
    let holdResult: { record: WalletHoldRecord; already: boolean };
    try {
      holdResult = await this.prisma.$transaction(async (tx) => {
        await this.accounts.lockActiveWalletAccount(tx, accounts.userId, accounts.role);
        const existing = await tx.walletHold.findUnique({ where: { paymentReference } });
        if (existing) {
          this.assertSameHold(existing, accounts, amount, idempotencyKey);
          return { record: existing, already: true };
        }
        const balances = await this.ledger.getWalletBalances(accounts.walletId, tx);
        if (new Prisma.Decimal(balances.available.amount).lt(amount)) {
          throw new ConflictException({
            code: 'INSUFFICIENT_FUNDS',
            message: 'Available wallet funds are insufficient for this hold',
            details: {
              required: amount.toFixed(2),
              available: balances.available.amount,
              currency: 'EGP',
            },
          });
        }
        const posted = await this.ledger.postInTransaction(tx, {
          type: LedgerTransactionType.PAYMENT_HOLD,
          businessReference,
          idempotencyKey,
          description,
          actorUserId: accounts.userId,
          metadata: { paymentReference, walletId: accounts.walletId },
          entries: [
            {
              accountId: accounts.availableAccountId,
              category: this.availableCategory(accounts.role),
              ownerId: accounts.userId,
              side: LedgerSide.DEBIT,
              amount: { amount: amount.toFixed(2), currency: 'EGP' },
            },
            {
              accountId: accounts.heldAccountId,
              category: this.heldCategory(accounts.role),
              ownerId: accounts.userId,
              side: LedgerSide.CREDIT,
              amount: { amount: amount.toFixed(2), currency: 'EGP' },
            },
          ],
        });
        const created = await tx.walletHold.create({
          data: {
            walletId: accounts.walletId,
            initiatedByUserId: accounts.userId,
            paymentReference,
            amount,
            currency: CurrencyCode.EGP,
            status: WalletHoldStatus.OPEN,
            idempotencyKey,
            requestHash: posted.requestHash,
            holdLedgerTransactionId: posted.transactionId,
          },
        });
        await tx.auditLog.create({
          data: {
            actorUserId: accounts.userId,
            action: 'WALLET_FUNDS_HELD',
            entityType: 'WALLET_HOLD',
            entityId: created.id,
            reason: 'Funds reserved for payment',
            after: {
              paymentReference,
              amount: amount.toFixed(2),
              ledgerTransactionId: posted.transactionId,
            },
          },
        });
        return { record: created, already: false };
      });
    } catch (error) {
      if (this.isUniqueConstraintError(error)) {
        const raced = await this.prisma.$transaction(async (tx) => {
          await this.accounts.lockActiveWalletAccount(tx, accounts.userId, accounts.role);
          return tx.walletHold.findUnique({ where: { paymentReference } });
        });
        if (raced) return this.resolveExistingHold(raced, accounts, amount, idempotencyKey);
        throw new ConflictException({
          code: 'HOLD_REFERENCE_ALREADY_USED',
          message: 'The hold reference has already been used',
        });
      }
      throw error;
    }
    const result = await this.operationResult(
      accounts.walletId,
      paymentReference,
      businessReference,
      holdResult.record.holdLedgerTransactionId,
      holdResult.already ? 'ALREADY_POSTED' : 'POSTED',
    );
    if (!holdResult.already) {
      this.publishFinancial('FundsHeld', result, {
        amount: { amount: amount.toFixed(2), currency: 'EGP' },
        actorUserId: command.actorUserId,
      });
    }
    return result;
  }

  async captureHold(command: CaptureHoldCommand): Promise<WalletOperationResult> {
    const paymentReference = this.parseReference(command.paymentReference, 'payment reference');
    const hold = await this.findHold(paymentReference);
    const accounts = await this.ledger.getWalletLedgerAccounts(hold.walletId);
    await this.assertSettlementActor(hold, command.actorUserId);
    const idempotencyKey = this.idempotencyKey(
      command.idempotencyKey,
      `CAPTURE:${paymentReference}`,
    );
    const billerReference = this.parseReference(command.billerReference, 'biller reference');
    const allocations = this.captureAllocations(command.allocations, hold.amount);
    const billerAccountId = allocations.billerPayable.gt(0)
      ? await this.ledger.getSystemLedgerAccountId(
          LedgerAccountCategory.BILLER_PAYABLE,
          billerReference,
        )
      : undefined;
    const feeRevenueAccountId = allocations.feeRevenue.gt(0)
      ? await this.ledger.getSystemLedgerAccountId(LedgerAccountCategory.FEE_REVENUE, 'PAYLINK')
      : undefined;
    const agentCommissionAccountId = allocations.agentCommissionPayable.gt(0)
      ? await this.ledger.getSystemLedgerAccountId(
          LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
          'PAYLINK',
        )
      : undefined;
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.walletHold.findUnique({ where: { paymentReference } });
      if (!current) throw this.holdNotFound();
      if (current.status === WalletHoldStatus.CAPTURED && current.captureLedgerTransactionId) {
        return { record: current, already: true };
      }
      if (current.status !== WalletHoldStatus.OPEN) throw this.holdFinalized(current.status);
      const amount = current.amount.toFixed(2);
      const entries: LedgerEntryInput[] = [
        {
          accountId: accounts.heldAccountId,
          category: this.heldCategory(accounts.role),
          ownerId: accounts.userId,
          side: LedgerSide.DEBIT,
          amount: { amount, currency: 'EGP' as const },
        },
      ];
      if (billerAccountId) {
        entries.push({
          accountId: billerAccountId,
          category: LedgerAccountCategory.BILLER_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: allocations.billerPayable.toFixed(2), currency: 'EGP' as const },
        });
      }
      if (feeRevenueAccountId) {
        entries.push({
          accountId: feeRevenueAccountId,
          category: LedgerAccountCategory.FEE_REVENUE,
          side: LedgerSide.CREDIT,
          amount: { amount: allocations.feeRevenue.toFixed(2), currency: 'EGP' as const },
        });
      }
      if (agentCommissionAccountId) {
        entries.push({
          accountId: agentCommissionAccountId,
          category: LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: {
            amount: allocations.agentCommissionPayable.toFixed(2),
            currency: 'EGP' as const,
          },
        });
      }
      const posted = await this.ledger.postInTransaction(tx, {
        type: LedgerTransactionType.PAYMENT_CAPTURE,
        businessReference: `CAPTURE:${paymentReference}`,
        idempotencyKey,
        description: `Capture payment ${paymentReference}`,
        actorUserId: command.actorUserId,
        metadata: {
          paymentReference,
          billerReference,
          billerPayable: allocations.billerPayable.toFixed(2),
          feeRevenue: allocations.feeRevenue.toFixed(2),
          agentCommissionPayable: allocations.agentCommissionPayable.toFixed(2),
        },
        entries,
      });
      const updated = await tx.walletHold.update({
        where: { id: current.id },
        data: {
          status: WalletHoldStatus.CAPTURED,
          capturedByUserId: command.actorUserId,
          captureLedgerTransactionId: posted.transactionId,
          capturedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: command.actorUserId,
          action: 'WALLET_HOLD_CAPTURED',
          entityType: 'WALLET_HOLD',
          entityId: updated.id,
          reason: 'Funds captured after confirmed payment completion',
          after: {
            paymentReference,
            billerReference,
            amount,
            billerPayable: allocations.billerPayable.toFixed(2),
            feeRevenue: allocations.feeRevenue.toFixed(2),
            agentCommissionPayable: allocations.agentCommissionPayable.toFixed(2),
            ledgerTransactionId: posted.transactionId,
          },
        },
      });
      return { record: updated, already: false };
    });
    const transactionId = result.record.captureLedgerTransactionId!;
    const operation = await this.operationResult(
      accounts.walletId,
      paymentReference,
      `CAPTURE:${paymentReference}`,
      transactionId,
      result.already ? 'ALREADY_POSTED' : 'POSTED',
    );
    if (!result.already)
      this.publishFinancial('FundsCaptured', operation, {
        amount: { amount: hold.amount.toFixed(2), currency: 'EGP' },
        actorUserId: command.actorUserId,
      });
    return operation;
  }

  async releaseHold(command: ReleaseHoldCommand): Promise<WalletOperationResult> {
    const paymentReference = this.parseReference(command.paymentReference, 'payment reference');
    const reason = this.parseDescription(command.reason, 'Payment failed');
    const hold = await this.findHold(paymentReference);
    const accounts = await this.ledger.getWalletLedgerAccounts(hold.walletId);
    await this.assertSettlementActor(hold, command.actorUserId);
    const idempotencyKey = this.idempotencyKey(
      command.idempotencyKey,
      `RELEASE:${paymentReference}`,
    );
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.walletHold.findUnique({ where: { paymentReference } });
      if (!current) throw this.holdNotFound();
      if (current.status === WalletHoldStatus.RELEASED && current.releaseLedgerTransactionId)
        return { record: current, already: true };
      if (current.status !== WalletHoldStatus.OPEN) throw this.holdFinalized(current.status);
      const amount = current.amount.toFixed(2);
      const posted = await this.ledger.postInTransaction(tx, {
        type: LedgerTransactionType.PAYMENT_HOLD_RELEASE,
        businessReference: `RELEASE:${paymentReference}`,
        idempotencyKey,
        description: reason,
        actorUserId: command.actorUserId,
        metadata: { paymentReference, reason },
        entries: [
          {
            accountId: accounts.heldAccountId,
            category: this.heldCategory(accounts.role),
            ownerId: accounts.userId,
            side: LedgerSide.DEBIT,
            amount: { amount, currency: 'EGP' },
          },
          {
            accountId: accounts.availableAccountId,
            category: this.availableCategory(accounts.role),
            ownerId: accounts.userId,
            side: LedgerSide.CREDIT,
            amount: { amount, currency: 'EGP' },
          },
        ],
      });
      const updated = await tx.walletHold.update({
        where: { id: current.id },
        data: {
          status: WalletHoldStatus.RELEASED,
          releasedByUserId: command.actorUserId,
          releaseLedgerTransactionId: posted.transactionId,
          releasedAt: new Date(),
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: command.actorUserId,
          action: 'WALLET_HOLD_RELEASED',
          entityType: 'WALLET_HOLD',
          entityId: updated.id,
          reason: 'Funds released after confirmed payment failure',
          after: { paymentReference, amount, ledgerTransactionId: posted.transactionId },
        },
      });
      return { record: updated, already: false };
    });
    const operation = await this.operationResult(
      accounts.walletId,
      paymentReference,
      `RELEASE:${paymentReference}`,
      result.record.releaseLedgerTransactionId!,
      result.already ? 'ALREADY_POSTED' : 'POSTED',
    );
    if (!result.already)
      this.publishFinancial('FundsReleased', operation, {
        amount: { amount: hold.amount.toFixed(2), currency: 'EGP' },
        actorUserId: command.actorUserId,
        reason,
      });
    return operation;
  }

  async refundCompletedPayment(
    command: RefundCompletedPaymentCommand,
  ): Promise<WalletOperationResult> {
    const paymentReference = this.parseReference(command.paymentReference, 'payment reference');
    const amount = this.parseAmount(command.amount?.amount);
    this.assertCurrency(command.amount?.currency);
    const approvalReference = this.parseReference(command.approvalReference, 'approval reference');
    const reason = this.parseDescription(command.reason, 'Support approved refund');
    const key = this.idempotencyKey(command.idempotencyKey, `REFUND:${paymentReference}`);
    const approver = await this.accounts.findPrincipalById(command.supportApproverUserId);
    if (
      !approver ||
      approver.status !== AccountStatus.ACTIVE ||
      approver.role !== UserRole.SUPPORT
    ) {
      throw new ForbiddenException({
        code: 'SUPPORT_APPROVAL_REQUIRED',
        message: 'An active Support user must approve the refund',
      });
    }
    const existingRefund = await this.prisma.walletRefund.findUnique({
      where: { paymentReference },
    });
    if (existingRefund)
      return this.resolveExistingRefund(
        existingRefund,
        amount,
        command.supportApproverUserId,
        approvalReference,
        key,
      );
    const hold = await this.findHold(paymentReference);
    await this.prisma.auditLog.create({
      data: {
        actorUserId: approver.userId,
        action: 'PAYMENT_REFUND_REQUESTED',
        entityType: 'WALLET_HOLD',
        entityId: hold.id,
        reason: 'Support refund request received',
        after: {
          paymentReference,
          amount: amount.toFixed(2),
          approvalReference,
        },
      },
    });
    if (hold.status !== WalletHoldStatus.CAPTURED)
      throw new ConflictException({
        code: 'PAYMENT_NOT_CAPTURED',
        message: 'Only a captured, completed payment can be refunded',
      });
    if (!hold.amount.eq(amount))
      throw new ConflictException({
        code: 'REFUND_AMOUNT_MISMATCH',
        message: 'Refund amount must equal the captured payment amount',
      });
    const accounts = await this.ledger.getWalletLedgerAccounts(hold.walletId);
    const capture = await this.ledger.getTransaction(`CAPTURE:${paymentReference}`);
    if (!capture)
      throw new ConflictException({
        code: 'CAPTURE_LEDGER_ENTRY_NOT_FOUND',
        message: 'Original capture posting is unavailable',
      });
    const capturedDebit = capture.entries
      .filter(
        (entry) =>
          entry.category === this.heldCategory(accounts.role) &&
          entry.side === LedgerSide.DEBIT &&
          entry.accountId === accounts.heldAccountId,
      )
      .reduce((sum, entry) => sum.plus(entry.amount.amount), new Prisma.Decimal(0));
    const refundableCategories = new Set<LedgerAccountCategory>([
      LedgerAccountCategory.BILLER_PAYABLE,
      LedgerAccountCategory.FEE_REVENUE,
      LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
    ]);
    const captureCredits = capture.entries.filter(
      (entry) => entry.side === LedgerSide.CREDIT && refundableCategories.has(entry.category),
    );
    const capturedCredits = captureCredits.reduce(
      (sum, entry) => sum.plus(entry.amount.amount),
      new Prisma.Decimal(0),
    );
    if (
      !capturedDebit.eq(amount) ||
      !capturedCredits.eq(amount) ||
      captureCredits.length === 0 ||
      captureCredits.some((entry) => !new Prisma.Decimal(entry.amount.amount).gt(0))
    )
      throw new ConflictException({
        code: 'CAPTURE_REVERSAL_UNSUPPORTED',
        message: 'The original capture does not contain balanced, refundable allocations',
      });

    const refundResult = await this.prisma.$transaction(async (tx) => {
      await this.accounts.lockActiveWalletAccount(tx, approver.userId, UserRole.SUPPORT);
      const latestHold = await tx.walletHold.findUnique({ where: { paymentReference } });
      if (!latestHold || latestHold.status !== WalletHoldStatus.CAPTURED)
        throw new ConflictException({
          code: 'PAYMENT_NOT_CAPTURED',
          message: 'Only a captured, completed payment can be refunded',
        });
      const duplicate = await tx.walletRefund.findUnique({ where: { paymentReference } });
      if (duplicate) return { record: duplicate, already: true };
      const posted = await this.ledger.postInTransaction(tx, {
        type: LedgerTransactionType.PAYMENT_REFUND,
        businessReference: `REFUND:${paymentReference}`,
        idempotencyKey: key,
        description: reason,
        actorUserId: approver.userId,
        metadata: {
          paymentReference,
          approvalReference,
          reversesBusinessReference: capture.businessReference,
        },
        entries: [
          ...captureCredits.map((entry): LedgerEntryInput => ({
            accountId: entry.accountId,
            category: entry.category,
            side: LedgerSide.DEBIT,
            amount: entry.amount,
          })),
          {
            accountId: accounts.availableAccountId,
            category: this.availableCategory(accounts.role),
            ownerId: accounts.userId,
            side: LedgerSide.CREDIT,
            amount: { amount: amount.toFixed(2), currency: 'EGP' },
          },
        ],
      });
      const refund = await tx.walletRefund.create({
        data: {
          walletId: hold.walletId,
          paymentReference,
          amount,
          currency: CurrencyCode.EGP,
          idempotencyKey: key,
          requestHash: posted.requestHash,
          supportApproverUserId: approver.userId,
          approvalReference,
          reason,
          ledgerTransactionId: posted.transactionId,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: approver.userId,
          action: 'PAYMENT_REFUND_APPROVED',
          entityType: 'WALLET_REFUND',
          entityId: refund.id,
          reason: 'Refund approved by active Support user',
          after: {
            paymentReference,
            approvalReference,
            ledgerTransactionId: posted.transactionId,
            originalCapture: capture.businessReference,
          },
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: approver.userId,
          action: 'COMPLETED_PAYMENT_REFUNDED',
          entityType: 'WALLET_REFUND',
          entityId: refund.id,
          reason: 'Completed payment refund posted',
          after: {
            paymentReference,
            amount: amount.toFixed(2),
            ledgerTransactionId: posted.transactionId,
          },
        },
      });
      return { record: refund, already: false };
    });
    if (refundResult.already)
      return this.resolveExistingRefund(
        refundResult.record,
        amount,
        approver.userId,
        approvalReference,
        key,
      );
    const operation = await this.operationResult(
      hold.walletId,
      paymentReference,
      `REFUND:${paymentReference}`,
      refundResult.record.ledgerTransactionId,
      'POSTED',
    );
    this.publishFinancial('RefundCompleted', operation, {
      amount: { amount: amount.toFixed(2), currency: 'EGP' },
      actorUserId: approver.userId,
      reason,
    });
    return operation;
  }

  private async getLedgerAccountsForUser(userId: string) {
    const wallet = await this.findWalletForUser(userId);
    return this.ledger.getWalletLedgerAccounts(wallet.id);
  }

  private async findHold(paymentReference: string): Promise<WalletHoldRecord> {
    const hold = await this.prisma.walletHold.findUnique({ where: { paymentReference } });
    if (!hold) throw this.holdNotFound();
    return hold;
  }

  private async resolveExistingHold(
    hold: WalletHoldRecord,
    accounts: Awaited<ReturnType<LedgerService['getWalletLedgerAccounts']>>,
    amount: Prisma.Decimal,
    idempotencyKey: string,
  ): Promise<WalletOperationResult> {
    this.assertSameHold(hold, accounts, amount, idempotencyKey);
    return this.operationResult(
      hold.walletId,
      hold.paymentReference,
      `HOLD:${hold.paymentReference}`,
      hold.holdLedgerTransactionId,
      'ALREADY_POSTED',
    );
  }

  private assertSameHold(
    hold: WalletHoldRecord,
    accounts: Awaited<ReturnType<LedgerService['getWalletLedgerAccounts']>>,
    amount: Prisma.Decimal,
    idempotencyKey: string,
  ): void {
    if (
      hold.walletId !== accounts.walletId ||
      !hold.amount.eq(amount) ||
      hold.idempotencyKey !== idempotencyKey
    ) {
      throw new ConflictException({
        code: 'PAYMENT_REFERENCE_ALREADY_USED',
        message: 'This payment reference was already used for a different hold request',
      });
    }
  }

  private async resolveExistingRefund(
    refund: WalletRefundRecord,
    amount: Prisma.Decimal,
    supportApproverUserId: string,
    approvalReference: string,
    idempotencyKey: string,
  ): Promise<WalletOperationResult> {
    if (
      !refund.amount.eq(amount) ||
      refund.supportApproverUserId !== supportApproverUserId ||
      refund.approvalReference !== approvalReference ||
      refund.idempotencyKey !== idempotencyKey
    ) {
      throw new ConflictException({
        code: 'REFUND_REFERENCE_ALREADY_USED',
        message: 'This payment was already refunded with different request details',
      });
    }
    return this.operationResult(
      refund.walletId,
      refund.paymentReference,
      `REFUND:${refund.paymentReference}`,
      refund.ledgerTransactionId,
      'ALREADY_POSTED',
    );
  }

  private async operationResult(
    walletId: string,
    paymentReference: string,
    businessReference: string,
    ledgerTransactionId: string,
    status: WalletOperationResult['status'],
  ): Promise<WalletOperationResult> {
    const balances = await this.ledger.getWalletBalances(walletId);
    return {
      walletId,
      paymentReference,
      businessReference,
      ledgerTransactionId,
      status,
      available: balances.available,
      held: balances.held,
      postedAt: balances.asOf,
    };
  }

  private publishFinancial(
    name: 'FundsHeld' | 'FundsCaptured' | 'FundsReleased' | 'RefundCompleted',
    result: WalletOperationResult,
    payload: Pick<WalletFinancialEvent['payload'], 'amount'> &
      Partial<Pick<WalletFinancialEvent['payload'], 'actorUserId' | 'reason'>>,
  ): void {
    this.events.publish({
      eventId: randomUUID(),
      name,
      occurredAt: new Date().toISOString(),
      payload: {
        ...payload,
        walletId: result.walletId,
        paymentReference: result.paymentReference,
        ledgerTransactionId: result.ledgerTransactionId,
      },
    });
  }

  private parseReference(value: string, label: string): string {
    const reference = typeof value === 'string' ? value.trim() : '';
    if (!reference || reference.length > 160)
      throw this.badRequest('INVALID_REFERENCE', `A ${label} of 1 to 160 characters is required`);
    return reference;
  }

  private parseDescription(value: string | undefined, fallback: string): string {
    const description = value?.trim() || fallback;
    if (description.length > 500)
      throw this.badRequest('INVALID_DESCRIPTION', 'Description must be at most 500 characters');
    return description;
  }

  private idempotencyKey(value: string | undefined, fallback: string): string {
    const key = value?.trim() || fallback;
    if (key.length > 160)
      throw this.badRequest(
        'INVALID_IDEMPOTENCY_KEY',
        'Idempotency key must be at most 160 characters',
      );
    return key;
  }

  private scopeIdempotencyKey(actorUserId: string, clientKey: string): string {
    const digest = createHash('sha256').update(clientKey).digest('hex');
    return `${actorUserId}:${digest}`;
  }

  private assertCurrency(currency: string): void {
    if (currency !== CurrencyCode.EGP)
      throw this.badRequest('UNSUPPORTED_CURRENCY', 'Only EGP wallet operations are supported');
  }

  private assertOwnerActor(actorUserId: string, ownerUserId: string): void {
    if (!actorUserId || actorUserId !== ownerUserId) {
      throw new ForbiddenException({
        code: 'WALLET_OWNER_REQUIRED',
        message: 'Only the wallet owner may perform this wallet operation',
      });
    }
  }

  private async assertSettlementActor(hold: WalletHoldRecord, actorUserId: string): Promise<void> {
    if (hold.initiatedByUserId === actorUserId) return;
    throw new ForbiddenException({
      code: 'WALLET_SETTLEMENT_ACTOR_NOT_AUTHORIZED',
      message: 'Only the hold owner may settle this hold',
    });
  }

  private availableCategory(role: UserRole): LedgerAccountCategory {
    return role === UserRole.AGENT
      ? LedgerAccountCategory.AGENT_AVAILABLE
      : LedgerAccountCategory.CUSTOMER_AVAILABLE;
  }

  private heldCategory(role: UserRole): LedgerAccountCategory {
    return role === UserRole.AGENT
      ? LedgerAccountCategory.AGENT_HELD
      : LedgerAccountCategory.CUSTOMER_HELD;
  }

  private holdNotFound(): NotFoundException {
    return new NotFoundException({
      code: 'WALLET_HOLD_NOT_FOUND',
      message: 'The payment hold was not found',
    });
  }

  private holdFinalized(status: WalletHoldStatus): ConflictException {
    return new ConflictException({
      code: 'WALLET_HOLD_ALREADY_FINALIZED',
      message: 'The payment hold is no longer active',
      details: { status },
    });
  }

  private badRequest(code: string, message: string): BadRequestException {
    return new BadRequestException({ code, message });
  }

  private async findWalletForUser(userId: string): Promise<{ id: string }> {
    const wallet = await this.prisma.wallet.findUnique({ where: { userId }, select: { id: true } });
    if (!wallet)
      throw new NotFoundException({
        code: 'WALLET_NOT_FOUND',
        message: 'Wallet is not provisioned for this account',
      });
    return wallet;
  }

  private parseAmount(value: string): Prisma.Decimal {
    if (typeof value !== 'string' || !MONEY_PATTERN.test(value)) {
      throw new BadRequestException({
        code: 'INVALID_AMOUNT',
        message: 'Amount must be a positive decimal string with at most two fractional digits',
      });
    }
    const amount = new Prisma.Decimal(value);
    if (!amount.isFinite() || !amount.gt(0) || amount.gt(MAX_TOTAL)) {
      throw new BadRequestException({
        code: 'INVALID_AMOUNT',
        message: 'Amount must be greater than zero and within NUMERIC(14,2)',
      });
    }
    return amount;
  }

  private captureAllocations(
    input: CaptureHoldCommand['allocations'],
    heldAmount: Prisma.Decimal,
  ): {
    billerPayable: Prisma.Decimal;
    feeRevenue: Prisma.Decimal;
    agentCommissionPayable: Prisma.Decimal;
  } {
    const parseAllocation = (value: string | undefined, label: string): Prisma.Decimal => {
      if (value === undefined) return new Prisma.Decimal(0);
      if (typeof value !== 'string' || !MONEY_PATTERN.test(value)) {
        throw this.badRequest('INVALID_AMOUNT', `${label} must be a decimal string`);
      }
      const amount = new Prisma.Decimal(value);
      if (!amount.isFinite() || amount.isNegative() || amount.gt(MAX_TOTAL)) {
        throw this.badRequest(
          'INVALID_AMOUNT',
          `${label} must be non-negative and within NUMERIC(14,2)`,
        );
      }
      return amount;
    };
    if (!input) {
      return {
        billerPayable: heldAmount,
        feeRevenue: new Prisma.Decimal(0),
        agentCommissionPayable: new Prisma.Decimal(0),
      };
    }
    for (const [label, money] of [
      ['billerPayable', input.billerPayable],
      ['feeRevenue', input.feeRevenue],
      ['agentCommissionPayable', input.agentCommissionPayable],
    ] as const) {
      if (money && money.currency !== 'EGP') {
        throw this.badRequest('UNSUPPORTED_CURRENCY', `${label} must use EGP`);
      }
    }
    const allocations = {
      billerPayable: parseAllocation(input.billerPayable?.amount, 'billerPayable'),
      feeRevenue: parseAllocation(input.feeRevenue?.amount, 'feeRevenue'),
      agentCommissionPayable: parseAllocation(
        input.agentCommissionPayable?.amount,
        'agentCommissionPayable',
      ),
    };
    const total = allocations.billerPayable
      .plus(allocations.feeRevenue)
      .plus(allocations.agentCommissionPayable);
    if (!allocations.billerPayable.gt(0) || !total.eq(heldAmount)) {
      throw new ConflictException({
        code: 'CAPTURE_ALLOCATION_MISMATCH',
        message:
          'Capture allocations must include a positive biller amount and equal the held amount',
        details: { allocated: total.toFixed(2), held: heldAmount.toFixed(2) },
      });
    }
    return allocations;
  }

  private async findExistingTopUp(idempotencyKey: string): Promise<WalletTopUpRecord | null> {
    return this.prisma.walletTopUp.findUnique({ where: { idempotencyKey } });
  }

  private assertSameRequest(
    topUp: WalletTopUpRecord,
    request: {
      amount: Prisma.Decimal;
      actorUserId: string;
      recipientWalletId: string;
      sourceAgentWalletId?: string;
      method: WalletTopUpMethod;
    },
  ): void {
    if (
      topUp.method !== request.method ||
      topUp.actorUserId !== request.actorUserId ||
      topUp.walletId !== request.recipientWalletId ||
      topUp.sourceAgentWalletId !== (request.sourceAgentWalletId ?? null) ||
      !topUp.amount.eq(request.amount)
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This idempotency key was used for a different top-up request',
      });
    }
    if (topUp.status === WalletTopUpStatus.DECLINED) {
      return;
    }
    if (topUp.status !== WalletTopUpStatus.APPROVED || !topUp.ledgerTransactionId) {
      throw new ConflictException({
        code: 'TOP_UP_IN_PROGRESS',
        message: 'The top-up request is not complete yet',
      });
    }
  }

  private async toTopUpResult(
    topUp: WalletTopUpRecord,
    status: TopUpResult['status'],
  ): Promise<TopUpResult> {
    if (!topUp.ledgerTransactionId) {
      throw new ConflictException({
        code: 'TOP_UP_IN_PROGRESS',
        message: 'The top-up has no posted ledger transaction',
      });
    }
    const balances = await this.ledger.getWalletBalances(topUp.walletId);
    return {
      topUpId: topUp.id,
      walletId: topUp.walletId,
      userId: (await this.ledger.getWalletLedgerAccounts(topUp.walletId)).userId,
      method: topUp.method,
      businessReference: topUp.businessReference,
      ledgerTransactionId: topUp.ledgerTransactionId,
      amount: { amount: topUp.amount.toFixed(2), currency: 'EGP' },
      status,
      available: balances.available,
      held: balances.held,
      total: balances.total,
      currency: 'EGP',
      createdAt: topUp.createdAt.toISOString(),
    };
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }

  private isIdempotencyConflict(error: unknown): boolean {
    if (!(error instanceof ConflictException)) return false;
    const response = error.getResponse();
    return (
      typeof response === 'object' &&
      response !== null &&
      'code' in response &&
      response.code === 'IDEMPOTENCY_KEY_REUSED'
    );
  }
}

type WalletTopUpRecord = {
  id: string;
  walletId: string;
  sourceAgentWalletId: string | null;
  actorUserId: string;
  method: WalletTopUpMethod;
  status: WalletTopUpStatus;
  amount: Prisma.Decimal;
  businessReference: string;
  idempotencyKey: string;
  ledgerTransactionId: string | null;
  createdAt: Date;
};

type WalletHoldRecord = Prisma.WalletHoldGetPayload<Record<string, never>>;
type WalletRefundRecord = Prisma.WalletRefundGetPayload<Record<string, never>>;
