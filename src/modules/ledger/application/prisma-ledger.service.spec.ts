import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  CurrencyCode,
  LedgerAccountCategory,
  LedgerSide,
  LedgerTransactionType,
  Prisma,
  UserRole,
} from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import { PrismaLedgerService } from './prisma-ledger.service.js';

const WALLET_ID = '956d5f68-89cd-4c4d-8a12-548cd302981d';
const USER_ID = 'b7caadfd-475f-4e91-bf3d-478f9d6938f8';
const AVAILABLE_ID = '1f47e58b-fca3-4eec-8a32-7bb38b8b2a98';
const HELD_ID = '2f47e58b-fca3-4eec-8a32-7bb38b8b2a98';
const CLEARING_ID = '3f47e58b-fca3-4eec-8a32-7bb38b8b2a98';

function makeFixture() {
  const accounts = [
    {
      id: AVAILABLE_ID,
      category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
      currency: CurrencyCode.EGP,
      wallet: { userId: USER_ID },
    },
    {
      id: HELD_ID,
      category: LedgerAccountCategory.CUSTOMER_HELD,
      currency: CurrencyCode.EGP,
      wallet: { userId: USER_ID },
    },
    {
      id: CLEARING_ID,
      category: LedgerAccountCategory.SYSTEM_CLEARING,
      currency: CurrencyCode.EGP,
      wallet: null,
    },
  ];
  const entries: Array<{ ledgerAccountId: string; side: LedgerSide; amount: Prisma.Decimal }> = [];
  const result = {
    id: '6a1b0aac-e0a6-4a8e-a171-760b93557891',
    businessReference: 'CARD:unit-1',
    idempotencyKey: 'idem-unit-1',
    requestHash: '0'.repeat(64),
    type: LedgerTransactionType.CARD_TOP_UP,
    description: 'Unit top up',
    metadata: null,
    status: 'POSTED',
    createdAt: new Date('2026-12-17T10:00:00Z'),
    postedAt: new Date('2026-12-17T10:00:00Z'),
    entries: [] as Array<{
      ledgerAccountId: string;
      side: LedgerSide;
      amount: Prisma.Decimal;
      ledgerAccount: (typeof accounts)[number];
    }>,
  };
  const tx = {
    ledgerAccount: { findMany: jest.fn().mockResolvedValue(accounts) },
    ledgerTransaction: {
      findUnique: jest.fn(async ({ where }: { where: { id: string } }) =>
        where.id === result.id ? { ...result, entries: result.entries } : null,
      ),
      create: jest.fn().mockResolvedValue({ id: result.id }),
      update: jest.fn().mockResolvedValue({ id: result.id }),
    },
    ledgerEntry: {
      createMany: jest.fn().mockImplementation(async ({ data }) => {
        for (const line of data as Array<{
          ledgerAccountId: string;
          side: LedgerSide;
          amount: Prisma.Decimal;
        }>) {
          entries.push(line);
        }
        result.entries = entries.map((line) => ({
          ...line,
          ledgerAccount: accounts.find((account) => account.id === line.ledgerAccountId)!,
        }));
        return { count: entries.length };
      }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    $transaction: jest.fn((work: (transaction: typeof tx) => unknown) => work(tx)),
    ledgerTransaction: {
      findUnique: jest
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(null)
        .mockImplementation(
          async ({ where }: { where: { idempotencyKey?: string; businessReference?: string } }) => {
            if (where.idempotencyKey) return null;
            if (where.businessReference === result.businessReference) return null;
            return null;
          },
        ),
    },
    wallet: { findUnique: jest.fn() },
    ledgerEntry: { findMany: jest.fn() },
    ledgerAccount: { findUnique: jest.fn() },
  };
  const service = new PrismaLedgerService(prisma as unknown as PrismaService);
  return { service, prisma, tx, result, entries };
}

function topUpCommand(
  overrides: Partial<{
    businessReference: string;
    idempotencyKey: string;
    debit: string;
    credit: string;
  }> = {},
) {
  const debit = overrides.debit ?? '10.25';
  const credit = overrides.credit ?? '10.25';
  return {
    type: LedgerTransactionType.CARD_TOP_UP,
    businessReference: overrides.businessReference ?? 'CARD:unit-1',
    idempotencyKey: overrides.idempotencyKey ?? 'idem-unit-1',
    description: 'Unit top up',
    entries: [
      {
        accountId: CLEARING_ID,
        category: LedgerAccountCategory.SYSTEM_CLEARING,
        side: LedgerSide.DEBIT,
        amount: { amount: debit, currency: 'EGP' as const },
      },
      {
        accountId: AVAILABLE_ID,
        category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
        ownerId: USER_ID,
        side: LedgerSide.CREDIT,
        amount: { amount: credit, currency: 'EGP' as const },
      },
    ],
  };
}

describe('PrismaLedgerService unit tests', () => {
  it('posts an exact-decimal balanced transaction and records an audit entry', async () => {
    const { service, tx } = makeFixture();
    const result = await service.post(topUpCommand());
    expect(result.debitTotal.amount).toBe('10.25');
    expect(result.creditTotal.amount).toBe('10.25');
    expect(tx.ledgerTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ businessReference: 'CARD:unit-1' }),
      }),
    );
    expect(tx.ledgerTransaction.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: 'POSTED' } }),
    );
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: 'LEDGER_TRANSACTION_POSTED' }),
      }),
    );
    const auditData = tx.auditLog.create.mock.calls[0]?.[0]?.data;
    expect(auditData.actorUserId).toBe(USER_ID);
    expect(auditData.reason).not.toBe('Unit top up');
  });

  it('rejects unbalanced transactions before opening a database transaction', async () => {
    const { service, prisma } = makeFixture();
    await expect(service.post(topUpCommand({ credit: '10.24' }))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects empty postings', async () => {
    const { service, prisma } = makeFixture();
    await expect(service.post({ ...topUpCommand(), entries: [] })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects financial postings that cannot be attributed to an actor', async () => {
    const { service, prisma } = makeFixture();
    const command = topUpCommand();
    command.entries[1]!.ownerId = undefined;
    await expect(service.post(command)).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'LEDGER_ACTOR_REQUIRED' }),
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('keeps caller descriptions and secrets out of the ledger audit payload', async () => {
    const { service, tx } = makeFixture();
    const command = topUpCommand();
    command.description = 'Bearer eyJhbGciOiJub25l.fake.signature';
    await service.post(command);
    const auditPayload = JSON.stringify(tx.auditLog.create.mock.calls[0]?.[0]?.data);
    expect(auditPayload).not.toContain(command.description);
    expect(auditPayload).not.toContain('eyJhbGciOiJub25l');
  });

  it('rejects negative, zero, floating-point and over-precision amounts', async () => {
    const { service } = makeFixture();
    for (const amount of ['-1.00', '0', '1.001']) {
      await expect(service.post(topUpCommand({ debit: amount }))).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    const floatInput = topUpCommand();
    (floatInput.entries[0] as { amount: { amount: unknown } }).amount.amount = 1.25;
    await expect(service.post(floatInput)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a duplicate business reference', async () => {
    const { service, prisma } = makeFixture();
    prisma.ledgerTransaction.findUnique
      .mockReset()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ businessReference: 'CARD:unit-1' });
    await expect(service.post(topUpCommand())).rejects.toBeInstanceOf(ConflictException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('derives available and held wallet balances using credit-normal liability arithmetic', async () => {
    const { service, prisma } = makeFixture();
    prisma.wallet.findUnique.mockResolvedValue({
      id: WALLET_ID,
      userId: USER_ID,
      owner: { role: UserRole.CUSTOMER },
    });
    prisma.ledgerEntry.findMany.mockResolvedValue([
      {
        side: LedgerSide.CREDIT,
        amount: new Prisma.Decimal('80.00'),
        ledgerAccount: { category: LedgerAccountCategory.CUSTOMER_AVAILABLE },
      },
      {
        side: LedgerSide.DEBIT,
        amount: new Prisma.Decimal('30.00'),
        ledgerAccount: { category: LedgerAccountCategory.CUSTOMER_AVAILABLE },
      },
      {
        side: LedgerSide.CREDIT,
        amount: new Prisma.Decimal('30.00'),
        ledgerAccount: { category: LedgerAccountCategory.CUSTOMER_HELD },
      },
    ]);
    await expect(service.getWalletBalances(WALLET_ID)).resolves.toMatchObject({
      available: { amount: '50.00', currency: 'EGP' },
      held: { amount: '30.00', currency: 'EGP' },
    });
  });

  it('uses debit-normal interpretation for System Clearing balances', async () => {
    const { service, prisma } = makeFixture();
    prisma.ledgerAccount.findUnique.mockResolvedValue({
      id: CLEARING_ID,
      category: LedgerAccountCategory.SYSTEM_CLEARING,
      currency: CurrencyCode.EGP,
    });
    prisma.ledgerEntry.findMany.mockResolvedValue([
      { side: LedgerSide.DEBIT, amount: new Prisma.Decimal('25.00') },
      { side: LedgerSide.CREDIT, amount: new Prisma.Decimal('5.00') },
    ]);
    await expect(service.getAccountBalance(CLEARING_ID)).resolves.toEqual({
      amount: '20.00',
      currency: 'EGP',
    });
  });

  it('creates a refund as a new transaction with each original side reversed', async () => {
    const original = {
      transactionId: '6a1b0aac-e0a6-4a8e-a171-760b93557891',
      businessReference: 'PAYMENT:capture-1',
      requestHash: 'a'.repeat(64),
      type: LedgerTransactionType.PAYMENT_CAPTURE,
      description: 'Captured payment',
      metadata: null,
      entries: [
        {
          accountId: HELD_ID,
          category: LedgerAccountCategory.CUSTOMER_HELD,
          ownerId: USER_ID,
          side: LedgerSide.DEBIT,
          amount: { amount: '8.00', currency: 'EGP' as const },
        },
        {
          accountId: CLEARING_ID,
          category: LedgerAccountCategory.BILLER_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: '8.00', currency: 'EGP' as const },
        },
      ],
      debitTotal: { amount: '8.00', currency: 'EGP' as const },
      creditTotal: { amount: '8.00', currency: 'EGP' as const },
      postedAt: new Date().toISOString(),
    };
    const prisma = {
      ledgerTransaction: {
        findUnique: jest.fn().mockResolvedValue({ type: original.type, metadata: null }),
      },
    };
    const service = new PrismaLedgerService(prisma as unknown as PrismaService);
    jest.spyOn(service, 'getTransaction').mockResolvedValue(original);
    const postSpy = jest
      .spyOn(service, 'post')
      .mockResolvedValue({ ...original, type: LedgerTransactionType.PAYMENT_REFUND });

    await service.reverse({
      originalBusinessReference: original.businessReference,
      businessReference: 'PAYMENT:refund-1',
      idempotencyKey: 'PAYMENT:refund-1:key',
      description: 'Support approved payment refund',
    });

    expect(postSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: LedgerTransactionType.PAYMENT_REFUND,
        metadata: expect.objectContaining({
          reversesBusinessReference: original.businessReference,
        }),
        entries: expect.arrayContaining([
          expect.objectContaining({ accountId: HELD_ID, side: LedgerSide.CREDIT }),
          expect.objectContaining({ accountId: CLEARING_ID, side: LedgerSide.DEBIT }),
        ]),
      }),
    );
  });
});
