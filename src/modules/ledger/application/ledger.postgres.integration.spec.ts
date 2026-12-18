import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ConflictException } from '@nestjs/common';
import {
  CurrencyCode,
  LedgerAccountCategory,
  LedgerSide,
  LedgerTransactionStatus,
  LedgerTransactionType,
  Prisma,
  PrismaClient,
  UserRole,
} from '@prisma/client';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import type { PostLedgerTransactionCommand } from '../../../shared/interfaces/ledger-public-service.interface.js';
import { PrismaLedgerService } from './prisma-ledger.service.js';

const testDatabaseUrl = process.env.LEDGER_TEST_DATABASE_URL;
const postgresDescribe = testDatabaseUrl ? describe : describe.skip;

interface LedgerFixture {
  walletId: string;
  userId: string;
  availableId: string;
  heldId: string;
  clearingId: string;
  billerPayableId: string;
}

postgresDescribe('PostgreSQL Ledger integration', () => {
  let schemaName: string;
  let schemaUrl: string;
  let db: PrismaClient;
  let ledger: PrismaLedgerService;

  beforeAll(async () => {
    if (!testDatabaseUrl) return;
    schemaName = `ledger_it_${randomUUID().replaceAll('-', '')}`;
    const adminUrl = new URL(testDatabaseUrl);
    adminUrl.searchParams.set('schema', 'public');
    const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$connect();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
    await admin.$disconnect();

    const isolatedUrl = new URL(testDatabaseUrl);
    isolatedUrl.searchParams.set('schema', schemaName);
    schemaUrl = isolatedUrl.toString();
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        'prisma/schema.prisma',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: schemaUrl },
        stdio: 'pipe',
      },
    );
    db = new PrismaClient({ datasources: { db: { url: schemaUrl } } });
    await db.$connect();
    ledger = new PrismaLedgerService(db as unknown as PrismaService);
  });

  afterAll(async () => {
    if (db) await db.$disconnect();
    if (schemaName && testDatabaseUrl) {
      const adminUrl = new URL(testDatabaseUrl);
      adminUrl.searchParams.set('schema', 'public');
      const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
      await admin.$connect();
      await admin.$executeRawUnsafe(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.$disconnect();
    }
  });

  async function fixture(): Promise<LedgerFixture> {
    const userId = randomUUID();
    const walletId = randomUUID();
    const user = await db.user.create({
      data: {
        id: userId,
        name: 'Ledger Integration Customer',
        email: `${userId}@ledger.integration.test`,
        phone: null,
        passwordHash: 'integration-hash',
        role: UserRole.CUSTOMER,
      },
    });
    const wallet = await db.wallet.create({ data: { id: walletId, userId: user.id } });
    const available = await db.ledgerAccount.create({
      data: {
        walletId: wallet.id,
        category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
        currency: CurrencyCode.EGP,
        code: `IT:${userId}:AVAILABLE`,
        name: 'Integration customer available',
      },
    });
    const held = await db.ledgerAccount.create({
      data: {
        walletId: wallet.id,
        category: LedgerAccountCategory.CUSTOMER_HELD,
        currency: CurrencyCode.EGP,
        code: `IT:${userId}:HELD`,
        name: 'Integration customer held',
      },
    });
    const clearing = await db.ledgerAccount.create({
      data: {
        category: LedgerAccountCategory.SYSTEM_CLEARING,
        currency: CurrencyCode.EGP,
        code: `IT:${userId}:CLEARING`,
        name: 'Integration clearing',
        externalReference: `it:${userId}:clearing`,
        isSystem: true,
      },
    });
    const billerPayable = await db.ledgerAccount.create({
      data: {
        category: LedgerAccountCategory.BILLER_PAYABLE,
        currency: CurrencyCode.EGP,
        code: `IT:${userId}:BILLER`,
        name: 'Integration biller payable',
        externalReference: `it:${userId}:biller`,
        isSystem: true,
      },
    });
    return {
      walletId: wallet.id,
      userId: user.id,
      availableId: available.id,
      heldId: held.id,
      clearingId: clearing.id,
      billerPayableId: billerPayable.id,
    };
  }

  function posting(
    fx: LedgerFixture,
    businessReference: string,
    idempotencyKey: string,
    amount: string,
    debitAccountId = fx.clearingId,
    debitCategory: LedgerAccountCategory = LedgerAccountCategory.SYSTEM_CLEARING,
    creditAccountId = fx.availableId,
    creditCategory: LedgerAccountCategory = LedgerAccountCategory.CUSTOMER_AVAILABLE,
    type: LedgerTransactionType = LedgerTransactionType.CARD_TOP_UP,
  ): PostLedgerTransactionCommand {
    const creditIsWalletAccount = new Set<LedgerAccountCategory>([
      LedgerAccountCategory.CUSTOMER_AVAILABLE,
      LedgerAccountCategory.CUSTOMER_HELD,
      LedgerAccountCategory.AGENT_AVAILABLE,
      LedgerAccountCategory.AGENT_HELD,
    ]).has(creditCategory);
    return {
      type,
      businessReference,
      idempotencyKey,
      description: 'PostgreSQL ledger integration posting',
      actorUserId: fx.userId,
      entries: [
        {
          accountId: debitAccountId,
          category: debitCategory,
          side: LedgerSide.DEBIT,
          amount: { amount, currency: 'EGP' },
        },
        {
          accountId: creditAccountId,
          category: creditCategory,
          ...(creditIsWalletAccount ? { ownerId: fx.userId } : {}),
          side: LedgerSide.CREDIT,
          amount: { amount, currency: 'EGP' },
        },
      ],
    };
  }

  it('posts balanced journal entries and records the audit event', async () => {
    const fx = await fixture();
    const result = await ledger.post(posting(fx, 'IT:balanced', 'IT:balanced:key', '12.34'));
    expect(result.debitTotal.amount).toBe('12.34');
    expect(result.creditTotal.amount).toBe('12.34');
    const audit = await db.auditLog.findFirst({ where: { entityId: result.transactionId } });
    expect(audit?.action).toBe('LEDGER_TRANSACTION_POSTED');
    expect(await db.ledgerEntry.count({ where: { transactionId: result.transactionId } })).toBe(2);
  });

  it('rejects unbalanced and negative transactions', async () => {
    const fx = await fixture();
    await expect(
      ledger.post({
        ...posting(fx, 'IT:unbalanced', 'IT:unbalanced:key', '10.00'),
        entries: [
          {
            accountId: fx.clearingId,
            category: LedgerAccountCategory.SYSTEM_CLEARING,
            side: LedgerSide.DEBIT,
            amount: { amount: '10.00', currency: 'EGP' },
          },
          {
            accountId: fx.availableId,
            category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
            side: LedgerSide.CREDIT,
            amount: { amount: '9.00', currency: 'EGP' },
          },
        ],
      }),
    ).rejects.toThrow('Total debit amount must equal total credit amount');
    await expect(
      ledger.post(posting(fx, 'IT:negative', 'IT:negative:key', '-1.00')),
    ).rejects.toThrow('Amount must be a positive EGP decimal string');
    expect(
      await db.ledgerTransaction.count({
        where: { businessReference: { in: ['IT:unbalanced', 'IT:negative'] } },
      }),
    ).toBe(0);
  });

  it('rejects duplicate business references and accepts an exact idempotent replay', async () => {
    const fx = await fixture();
    const command = posting(fx, 'IT:duplicate', 'IT:duplicate:key', '5.00');
    const first = await ledger.post(command);
    await expect(
      ledger.post({ ...command, idempotencyKey: 'IT:other-key' }),
    ).rejects.toBeInstanceOf(ConflictException);
    const replay = await ledger.post(command);
    expect(replay.transactionId).toBe(first.transactionId);
    expect(await db.ledgerTransaction.count({ where: { businessReference: 'IT:duplicate' } })).toBe(
      1,
    );
  });

  it('paginates wallet history without repeating or skipping rows', async () => {
    const fx = await fixture();
    for (let index = 0; index < 5; index += 1) {
      await ledger.post(posting(fx, `IT:page:${index}`, `IT:page:${index}:key`, '1.00'));
    }
    for (const sort of ['asc', 'desc'] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await ledger.getWalletHistory(fx.walletId, { limit: 2, sort, cursor });
        seen.push(...page.items.map((item) => item.transactionId));
        cursor = page.nextCursor ?? undefined;
      } while (cursor);
      expect(seen).toHaveLength(5);
      expect(new Set(seen).size).toBe(5);
    }
  });

  it('calculates available and held balances from committed entries', async () => {
    const fx = await fixture();
    await ledger.post(posting(fx, 'IT:fund', 'IT:fund:key', '80.00'));
    await ledger.post(
      posting(
        fx,
        'IT:hold',
        'IT:hold:key',
        '30.00',
        fx.availableId,
        LedgerAccountCategory.CUSTOMER_AVAILABLE,
        fx.heldId,
        LedgerAccountCategory.CUSTOMER_HELD,
        LedgerTransactionType.PAYMENT_HOLD,
      ),
    );
    await expect(ledger.getWalletBalances(fx.walletId)).resolves.toMatchObject({
      available: { amount: '50.00', currency: 'EGP' },
      held: { amount: '30.00', currency: 'EGP' },
    });
  });

  it('preserves original entries and records a refund as a new reversing transaction', async () => {
    const fx = await fixture();
    await ledger.post(posting(fx, 'IT:fund-refund', 'IT:fund-refund:key', '40.00'));
    await ledger.post(
      posting(
        fx,
        'IT:hold-refund',
        'IT:hold-refund:key',
        '40.00',
        fx.availableId,
        LedgerAccountCategory.CUSTOMER_AVAILABLE,
        fx.heldId,
        LedgerAccountCategory.CUSTOMER_HELD,
        LedgerTransactionType.PAYMENT_HOLD,
      ),
    );
    const captured = await ledger.post({
      type: LedgerTransactionType.PAYMENT_CAPTURE,
      businessReference: 'IT:capture',
      idempotencyKey: 'IT:capture:key',
      description: 'Capture test payment',
      actorUserId: fx.userId,
      entries: [
        {
          accountId: fx.heldId,
          category: LedgerAccountCategory.CUSTOMER_HELD,
          side: LedgerSide.DEBIT,
          amount: { amount: '40.00', currency: 'EGP' },
        },
        {
          accountId: fx.billerPayableId,
          category: LedgerAccountCategory.BILLER_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: '40.00', currency: 'EGP' },
        },
      ],
    });
    const originalEntries = await db.ledgerEntry.findMany({
      where: { transactionId: captured.transactionId },
      orderBy: { id: 'asc' },
    });
    const reversal = await ledger.reverse({
      originalBusinessReference: 'IT:capture',
      businessReference: 'IT:refund',
      idempotencyKey: 'IT:refund:key',
      description: 'Approved refund',
      metadata: { approvalReference: 'SUPPORT:IT:001' },
    });
    expect(reversal.entries.map((entry) => entry.side)).toEqual([
      LedgerSide.CREDIT,
      LedgerSide.DEBIT,
    ]);
    expect(
      await db.ledgerEntry.findMany({
        where: { transactionId: captured.transactionId },
        orderBy: { id: 'asc' },
      }),
    ).toEqual(originalEntries);
    expect(
      await db.ledgerTransaction.count({
        where: {
          businessReference: { in: ['IT:capture', 'IT:refund'] },
          status: LedgerTransactionStatus.POSTED,
        },
      }),
    ).toBe(2);
  });

  it('serializes concurrent debits so wallet funds cannot be spent twice', async () => {
    const fx = await fixture();
    await ledger.post(posting(fx, 'IT:concurrent-fund', 'IT:concurrent-fund:key', '100.00'));
    const hold = (ref: string) =>
      posting(
        fx,
        ref,
        `${ref}:key`,
        '70.00',
        fx.availableId,
        LedgerAccountCategory.CUSTOMER_AVAILABLE,
        fx.heldId,
        LedgerAccountCategory.CUSTOMER_HELD,
        LedgerTransactionType.PAYMENT_HOLD,
      );
    const results = await Promise.allSettled([
      ledger.post(hold('IT:concurrent-hold-1')),
      ledger.post(hold('IT:concurrent-hold-2')),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(ledger.getWalletBalances(fx.walletId)).resolves.toMatchObject({
      available: { amount: '30.00' },
      held: { amount: '70.00' },
    });
  });

  it('rolls back ledger rows when the audit foreign key fails', async () => {
    const fx = await fixture();
    const invalidActorId = randomUUID();
    await expect(
      ledger.post({
        ...posting(fx, 'IT:rollback', 'IT:rollback:key', '7.00'),
        actorUserId: invalidActorId,
      }),
    ).rejects.toBeDefined();
    expect(
      await db.ledgerTransaction.findUnique({ where: { businessReference: 'IT:rollback' } }),
    ).toBeNull();
    await expect(ledger.getWalletBalances(fx.walletId)).resolves.toMatchObject({
      available: { amount: '0.00' },
      held: { amount: '0.00' },
    });
  });

  it('rejects updates and deletes of posted transaction and entry rows', async () => {
    const fx = await fixture();
    const posted = await ledger.post(posting(fx, 'IT:immutable', 'IT:immutable:key', '8.00'));
    const entry = await db.ledgerEntry.findFirstOrThrow({
      where: { transactionId: posted.transactionId },
    });
    await expect(
      db.ledgerEntry.update({
        where: { id: entry.id },
        data: { amount: new Prisma.Decimal('9.00') },
      }),
    ).rejects.toBeDefined();
    await expect(db.ledgerEntry.delete({ where: { id: entry.id } })).rejects.toBeDefined();
    await expect(
      db.ledgerTransaction.update({
        where: { id: posted.transactionId },
        data: { description: 'edited' },
      }),
    ).rejects.toBeDefined();
    await expect(
      db.ledgerTransaction.delete({ where: { id: posted.transactionId } }),
    ).rejects.toBeDefined();
  });
});
