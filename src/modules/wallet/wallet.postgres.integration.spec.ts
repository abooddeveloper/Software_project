import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  AccountStatus,
  CurrencyCode,
  LedgerAccountCategory,
  LedgerSide,
  LedgerTransactionType,
  PrismaClient,
  UserRole,
  VerificationLevel,
  WalletTopUpMethod,
  WalletTopUpStatus,
  WalletHoldStatus,
} from '@prisma/client';
import { AccountsService } from '../accounts/application/accounts.service.js';
import type { PrismaService } from '../../shared/database/prisma.service.js';
import { PrismaLedgerService } from '../ledger/application/prisma-ledger.service.js';
import { SimulatedCardTopUpProvider } from './application/simulated-card-top-up.provider.js';
import { WalletEventBus } from './application/wallet-event-bus.service.js';
import { WalletService } from './application/wallet.service.js';

const testDatabaseUrl = process.env.WALLET_TEST_DATABASE_URL;
const postgresDescribe = testDatabaseUrl ? describe : describe.skip;

interface Fixture {
  customerId: string;
  customerWalletId: string;
  customerAvailableId: string;
  customerHeldId: string;
  agentId: string;
  agentWalletId: string;
  agentAvailableId: string;
  agentHeldId: string;
  clearingId: string;
  supportId: string;
  billerPayableId: string;
}

postgresDescribe('Wallet PostgreSQL integration', () => {
  let schemaName: string;
  let schemaUrl: string;
  let db: PrismaClient;
  let accounts: AccountsService;
  let ledger: PrismaLedgerService;
  let events: WalletEventBus;
  let service: WalletService;

  beforeAll(async () => {
    if (!testDatabaseUrl) return;
    schemaName = `wallet_it_${randomUUID().replaceAll('-', '')}`;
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
      { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: schemaUrl }, stdio: 'pipe' },
    );
    db = new PrismaClient({ datasources: { db: { url: schemaUrl } } });
    await db.$connect();
    const prisma = db as unknown as PrismaService;
    accounts = new AccountsService(prisma);
    ledger = new PrismaLedgerService(prisma);
    events = new WalletEventBus();
    service = new WalletService(prisma, accounts, ledger, events, new SimulatedCardTopUpProvider());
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

  async function fixture(): Promise<Fixture> {
    const customerId = randomUUID();
    const agentId = randomUUID();
    const supportId = randomUUID();
    const customer = await db.user.create({
      data: {
        id: customerId,
        name: 'Wallet integration customer',
        email: `${customerId}@wallet.test`,
        phone: null,
        passwordHash: 'test-hash',
        role: UserRole.CUSTOMER,
        verificationLevel: VerificationLevel.BASIC,
        status: AccountStatus.ACTIVE,
      },
    });
    const agent = await db.user.create({
      data: {
        id: agentId,
        name: 'Wallet integration agent',
        email: `${agentId}@wallet.test`,
        phone: null,
        passwordHash: 'test-hash',
        role: UserRole.AGENT,
        verificationLevel: VerificationLevel.VERIFIED,
        status: AccountStatus.ACTIVE,
      },
    });
    const support = await db.user.create({
      data: {
        id: supportId,
        name: 'Wallet integration support',
        email: `${supportId}@wallet.test`,
        phone: null,
        passwordHash: 'test-hash',
        role: UserRole.SUPPORT,
        verificationLevel: VerificationLevel.VERIFIED,
        status: AccountStatus.ACTIVE,
      },
    });
    const customerWallet = await db.wallet.create({ data: { userId: customer.id } });
    const agentWallet = await db.wallet.create({ data: { userId: agent.id } });
    const customerAvailable = await db.ledgerAccount.create({
      data: {
        walletId: customerWallet.id,
        category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
        currency: CurrencyCode.EGP,
        code: `WIT:${customerId}:CA`,
        name: 'Test customer available',
      },
    });
    const customerHeld = await db.ledgerAccount.create({
      data: {
        walletId: customerWallet.id,
        category: LedgerAccountCategory.CUSTOMER_HELD,
        currency: CurrencyCode.EGP,
        code: `WIT:${customerId}:CH`,
        name: 'Test customer held',
      },
    });
    const agentAvailable = await db.ledgerAccount.create({
      data: {
        walletId: agentWallet.id,
        category: LedgerAccountCategory.AGENT_AVAILABLE,
        currency: CurrencyCode.EGP,
        code: `WIT:${agentId}:AA`,
        name: 'Test agent available',
      },
    });
    const agentHeld = await db.ledgerAccount.create({
      data: {
        walletId: agentWallet.id,
        category: LedgerAccountCategory.AGENT_HELD,
        currency: CurrencyCode.EGP,
        code: `WIT:${agentId}:AH`,
        name: 'Test agent held',
      },
    });
    const clearing =
      (await db.ledgerAccount.findFirst({
        where: {
          category: LedgerAccountCategory.SYSTEM_CLEARING,
          currency: CurrencyCode.EGP,
          externalReference: 'SIMULATED_CARD_GATEWAY',
        },
      })) ??
      (await db.ledgerAccount.create({
        data: {
          category: LedgerAccountCategory.SYSTEM_CLEARING,
          currency: CurrencyCode.EGP,
          code: `WIT:${customerId}:CLEARING`,
          name: 'Simulated card clearing',
          externalReference: 'SIMULATED_CARD_GATEWAY',
          isSystem: true,
        },
      }));
    const billerPayable =
      (await db.ledgerAccount.findFirst({
        where: {
          category: LedgerAccountCategory.BILLER_PAYABLE,
          currency: CurrencyCode.EGP,
          externalReference: 'WIT_TEST_BILLER',
        },
      })) ??
      (await db.ledgerAccount.create({
        data: {
          category: LedgerAccountCategory.BILLER_PAYABLE,
          currency: CurrencyCode.EGP,
          code: `WIT:${customerId}:BILLER`,
          name: 'Integration biller payable',
          externalReference: 'WIT_TEST_BILLER',
          isSystem: true,
        },
      }));
    return {
      customerId: customer.id,
      customerWalletId: customerWallet.id,
      customerAvailableId: customerAvailable.id,
      customerHeldId: customerHeld.id,
      agentId: agent.id,
      agentWalletId: agentWallet.id,
      agentAvailableId: agentAvailable.id,
      agentHeldId: agentHeld.id,
      clearingId: clearing.id,
      supportId: support.id,
      billerPayableId: billerPayable.id,
    };
  }

  async function fundAgent(fx: Fixture, amount: string): Promise<void> {
    await ledger.post({
      type: LedgerTransactionType.ADJUSTMENT,
      businessReference: `WIT:FUND:${randomUUID()}`,
      idempotencyKey: `WIT:FUND:IDEM:${randomUUID()}`,
      description: 'Integration setup funding',
      entries: [
        {
          accountId: fx.clearingId,
          category: LedgerAccountCategory.SYSTEM_CLEARING,
          side: LedgerSide.DEBIT,
          amount: { amount, currency: 'EGP' },
        },
        {
          accountId: fx.agentAvailableId,
          category: LedgerAccountCategory.AGENT_AVAILABLE,
          ownerId: fx.agentId,
          side: LedgerSide.CREDIT,
          amount: { amount, currency: 'EGP' },
        },
      ],
    });
  }

  it('completes a simulated card top-up and publishes WalletToppedUp after commit', async () => {
    const fx = await fixture();
    const received: string[] = [];
    const subscription = events.events$.subscribe((event) => received.push(event.name));
    const result = await service.topUp({
      actorUserId: fx.customerId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '25.25',
      idempotencyKey: `WIT:CARD:${randomUUID()}`,
      cardToken: 'tok_test_visa',
    });
    subscription.unsubscribe();
    expect(result.status).toBe('POSTED');
    expect(result.available.amount).toBe('25.25');
    expect(result.total.amount).toBe('25.25');
    expect(received).toEqual(['WalletToppedUp']);
    const topUp = await db.walletTopUp.findUniqueOrThrow({ where: { id: result.topUpId } });
    expect(topUp.status).toBe(WalletTopUpStatus.APPROVED);
    expect(topUp.ledgerTransactionId).toBe(result.ledgerTransactionId);
  });

  it('completes agent cash top-up with agent and customer recorded', async () => {
    const fx = await fixture();
    await fundAgent(fx, '50.00');
    const result = await service.topUp({
      actorUserId: fx.agentId,
      actorRole: UserRole.AGENT,
      method: WalletTopUpMethod.AGENT_CASH,
      amount: '12.50',
      idempotencyKey: `WIT:AGENT:${randomUUID()}`,
      customerUserId: fx.customerId,
    });
    expect(result.available.amount).toBe('12.50');
    const topUp = await db.walletTopUp.findUniqueOrThrow({ where: { id: result.topUpId } });
    expect(topUp.actorUserId).toBe(fx.agentId);
    expect(topUp.walletId).toBe(fx.customerWalletId);
    expect(topUp.sourceAgentWalletId).toBe(fx.agentWalletId);
    await expect(ledger.getWalletBalances(fx.agentWalletId)).resolves.toMatchObject({
      available: { amount: '37.50' },
    });
  });

  it('rejects invalid amounts, blocked users, and unauthorized agents', async () => {
    const fx = await fixture();
    await expect(
      service.topUp({
        actorUserId: fx.customerId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '-1.00',
        idempotencyKey: 'negative',
        cardToken: 'tok',
      }),
    ).rejects.toBeDefined();
    await db.user.update({ where: { id: fx.customerId }, data: { status: AccountStatus.BLOCKED } });
    await expect(
      service.topUp({
        actorUserId: fx.customerId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '1.00',
        idempotencyKey: 'blocked',
        cardToken: 'tok',
      }),
    ).rejects.toBeDefined();
    await db.user.update({ where: { id: fx.customerId }, data: { status: AccountStatus.ACTIVE } });
    await expect(
      service.topUp({
        actorUserId: fx.customerId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.AGENT_CASH,
        amount: '1.00',
        idempotencyKey: 'not-agent',
        customerUserId: fx.customerId,
      }),
    ).rejects.toBeDefined();
    expect(
      await db.walletTopUp.count({
        where: { walletId: { in: [fx.customerWalletId, fx.agentWalletId] } },
      }),
    ).toBe(0);
  });

  it('prevents duplicate top-ups and keeps the balance unchanged on replay', async () => {
    const fx = await fixture();
    const idempotencyKey = `WIT:REPLAY:${randomUUID()}`;
    const command = {
      actorUserId: fx.customerId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '9.00',
      idempotencyKey,
      cardToken: 'tok_test_visa',
    } as const;
    const first = await service.topUp(command);
    const replay = await service.topUp(command);
    expect(replay.status).toBe('ALREADY_POSTED');
    expect(replay.topUpId).toBe(first.topUpId);
    expect(await db.walletTopUp.count({ where: { walletId: fx.customerWalletId } })).toBe(1);
    expect(await ledger.getWalletBalances(fx.customerWalletId)).toMatchObject({
      available: { amount: '9.00' },
    });
  });

  it('rolls back both operation and ledger writes when agent funds are insufficient', async () => {
    const fx = await fixture();
    const beforeTopUps = await db.walletTopUp.count();
    const beforeTransactions = await db.ledgerTransaction.count({
      where: { type: LedgerTransactionType.AGENT_CASH_TOP_UP },
    });
    await expect(
      service.topUp({
        actorUserId: fx.agentId,
        actorRole: UserRole.AGENT,
        method: WalletTopUpMethod.AGENT_CASH,
        amount: '1.00',
        idempotencyKey: `WIT:ROLLBACK:${randomUUID()}`,
        customerUserId: fx.customerId,
      }),
    ).rejects.toBeDefined();
    expect(await db.walletTopUp.count()).toBe(beforeTopUps);
    expect(
      await db.ledgerTransaction.count({
        where: { type: LedgerTransactionType.AGENT_CASH_TOP_UP },
      }),
    ).toBe(beforeTransactions);
    await expect(ledger.getWalletBalances(fx.customerWalletId)).resolves.toMatchObject({
      available: { amount: '0.00' },
    });
  });

  it('holds, captures, releases, and Support-refunds through append-only journal transactions', async () => {
    const fx = await fixture();
    await service.topUp({
      actorUserId: fx.customerId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '20.00',
      idempotencyKey: `WIT:OPS:FUND:${randomUUID()}`,
      cardToken: 'tok_test_visa',
    });
    const held = await service.holdFunds({
      actorUserId: fx.customerId,
      userId: fx.customerId,
      amount: { amount: '10.00', currency: 'EGP' },
      paymentReference: `WIT:PAY:COMPLETE:${randomUUID()}`,
      description: 'Integration payment hold',
    });
    expect(held.status).toBe('POSTED');
    const paymentReference = held.paymentReference;
    const captured = await service.captureHold({
      paymentReference,
      billerReference: 'WIT_TEST_BILLER',
      actorUserId: fx.customerId,
    });
    expect(captured.status).toBe('POSTED');
    expect(await db.walletHold.findUniqueOrThrow({ where: { paymentReference } })).toMatchObject({
      status: WalletHoldStatus.CAPTURED,
      captureLedgerTransactionId: captured.ledgerTransactionId,
    });
    const refunded = await service.refundCompletedPayment({
      paymentReference,
      amount: { amount: '10.00', currency: 'EGP' },
      supportApproverUserId: fx.supportId,
      approvalReference: `WIT:APPROVAL:${randomUUID()}`,
      reason: 'Approved integration refund',
      idempotencyKey: `WIT:REFUND:${randomUUID()}`,
    });
    expect(refunded.status).toBe('POSTED');
    await expect(ledger.getWalletBalances(fx.customerWalletId)).resolves.toMatchObject({
      available: { amount: '20.00' },
      held: { amount: '0.00' },
    });

    const releaseReference = `WIT:PAY:FAILED:${randomUUID()}`;
    await service.holdFunds({
      actorUserId: fx.customerId,
      userId: fx.customerId,
      amount: { amount: '5.00', currency: 'EGP' },
      paymentReference: releaseReference,
      description: 'Integration failed payment hold',
    });
    await service.releaseHold({
      paymentReference: releaseReference,
      reason: 'Biller confirmed failure',
      actorUserId: fx.customerId,
    });
    await expect(ledger.getWalletBalances(fx.customerWalletId)).resolves.toMatchObject({
      available: { amount: '20.00' },
      held: { amount: '0.00' },
    });
  });

  it('serializes concurrent holds so only one can spend the same available funds', async () => {
    const fx = await fixture();
    await service.topUp({
      actorUserId: fx.customerId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '10.00',
      idempotencyKey: `WIT:OPS:CONCURRENT:${randomUUID()}`,
      cardToken: 'tok_test_visa',
    });
    const attempts = await Promise.allSettled(
      [1, 2].map((index) =>
        service.holdFunds({
          actorUserId: fx.customerId,
          userId: fx.customerId,
          amount: { amount: '7.00', currency: 'EGP' },
          paymentReference: `WIT:PAY:CONCURRENT:${randomUUID()}:${index}`,
          description: 'Concurrent wallet hold',
        }),
      ),
    );
    expect(attempts.filter((attempt) => attempt.status === 'fulfilled')).toHaveLength(1);
    expect(attempts.filter((attempt) => attempt.status === 'rejected')).toHaveLength(1);
    await expect(ledger.getWalletBalances(fx.customerWalletId)).resolves.toMatchObject({
      available: { amount: '3.00' },
      held: { amount: '7.00' },
    });
  });

  it('rolls the ledger posting back if inserting the hold operation record fails', async () => {
    const fx = await fixture();
    await service.topUp({
      actorUserId: fx.customerId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '3.00',
      idempotencyKey: `WIT:OPS:ROLLBACK:${randomUUID()}`,
      cardToken: 'tok_test_visa',
    });
    const paymentReference = `WIT:PAY:ROLLBACK:${randomUUID()}`;
    await db.$executeRawUnsafe(`
      CREATE FUNCTION "wallet_hold_force_failure"() RETURNS trigger AS $$
      BEGIN RAISE EXCEPTION 'forced hold row failure'; END;
      $$ LANGUAGE plpgsql
    `);
    await db.$executeRawUnsafe(`
      CREATE TRIGGER "wallet_hold_force_failure_trigger"
      BEFORE INSERT ON "wallet_holds"
      FOR EACH ROW EXECUTE FUNCTION "wallet_hold_force_failure"()
    `);
    try {
      await expect(
        service.holdFunds({
          actorUserId: fx.customerId,
          userId: fx.customerId,
          amount: { amount: '2.00', currency: 'EGP' },
          paymentReference,
          description: 'Rollback integration hold',
        }),
      ).rejects.toBeDefined();
    } finally {
      await db.$executeRawUnsafe(
        'DROP TRIGGER "wallet_hold_force_failure_trigger" ON "wallet_holds"',
      );
      await db.$executeRawUnsafe('DROP FUNCTION "wallet_hold_force_failure"()');
    }
    expect(await db.walletHold.findUnique({ where: { paymentReference } })).toBeNull();
    expect(
      await db.ledgerTransaction.findUnique({
        where: { businessReference: `HOLD:${paymentReference}` },
      }),
    ).toBeNull();
    await expect(ledger.getWalletBalances(fx.customerWalletId)).resolves.toMatchObject({
      available: { amount: '3.00' },
      held: { amount: '0.00' },
    });
  });
});
