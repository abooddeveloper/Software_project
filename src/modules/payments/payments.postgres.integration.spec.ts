import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import {
  AccountStatus,
  PrismaClient,
  UserRole,
  VerificationLevel,
  WalletTopUpMethod,
} from '@prisma/client';
import { AccountsService } from '../accounts/application/accounts.service.js';
import { BillerCatalogService } from '../biller-catalog/application/biller-catalog.service.js';
import { FeeService } from '../fees/application/fee.service.js';
import type { PrismaService } from '../../shared/database/prisma.service.js';
import type { AuthenticatedUser } from '../../shared/interfaces/authenticated-user.interface.js';
import type {
  BillerGateway,
  BillerPaymentResult,
  BillerStatusResult,
} from '../../shared/interfaces/biller-gateway.interface.js';
import { LedgerAccountProvisioningService } from '../ledger/application/ledger-account-provisioning.service.js';
import { PrismaLedgerService } from '../ledger/application/prisma-ledger.service.js';
import { SimulatedCardTopUpProvider } from '../wallet/application/simulated-card-top-up.provider.js';
import { WalletEventBus } from '../wallet/application/wallet-event-bus.service.js';
import { WalletService } from '../wallet/application/wallet.service.js';
import { PaymentEventBus } from './application/payment-event-bus.service.js';
import { PaymentsService } from './application/payments.service.js';

const testDatabaseUrl = process.env.WALLET_TEST_DATABASE_URL;
const postgresDescribe = testDatabaseUrl ? describe : describe.skip;

const ELECTRICITY = '5d0c6f0e-0002-4000-8000-000000000001';
const MOBILE = '5d0c6f0e-0002-4000-8000-000000000003';

/** Programmable stand-in for the Biller Integration module. */
class FakeGateway implements BillerGateway {
  billAmount = '350.00';
  payResult: BillerPaymentResult = { outcome: 'CONFIRMED', billerReference: 'ELC-1' };
  statusResult: BillerStatusResult = { outcome: 'NO_ANSWER', reason: 'still down' };
  payCalls = 0;
  async inquire() {
    return { status: 'FOUND' as const, amount: this.billAmount, billReference: 'BILL-1' };
  }
  async pay(): Promise<BillerPaymentResult> {
    this.payCalls += 1;
    return this.payResult;
  }
  async queryStatus(): Promise<BillerStatusResult> {
    return this.statusResult;
  }
}

postgresDescribe('Payments PostgreSQL integration (hard cases)', () => {
  let schemaName: string;
  let db: PrismaClient;
  let wallet: WalletService;
  let ledger: PrismaLedgerService;
  let gateway: FakeGateway;
  let payments: PaymentsService;

  beforeAll(async () => {
    if (!testDatabaseUrl) return;
    schemaName = `payments_it_${randomUUID().replaceAll('-', '')}`;
    const adminUrl = new URL(testDatabaseUrl);
    adminUrl.searchParams.set('schema', 'public');
    const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
    await admin.$disconnect();
    const url = new URL(testDatabaseUrl);
    url.searchParams.set('schema', schemaName);
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        'prisma/schema.prisma',
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
    db = new PrismaClient({ datasources: { db: { url: url.toString() } } });
    const prisma = db as unknown as PrismaService;
    const accounts = new AccountsService(prisma);
    ledger = new PrismaLedgerService(prisma);
    wallet = new WalletService(
      prisma,
      accounts,
      ledger,
      new WalletEventBus(),
      new SimulatedCardTopUpProvider(),
    );
    const catalog = new BillerCatalogService(prisma);
    const fees = new FeeService(prisma);
    gateway = new FakeGateway();
    payments = new PaymentsService(prisma, catalog, fees, new PaymentEventBus(), wallet, gateway);
  });

  afterAll(async () => {
    if (db) await db.$disconnect();
    if (schemaName && testDatabaseUrl) {
      const adminUrl = new URL(testDatabaseUrl);
      adminUrl.searchParams.set('schema', 'public');
      const admin = new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
      await admin.$executeRawUnsafe(`DROP SCHEMA "${schemaName}" CASCADE`);
      await admin.$disconnect();
    }
  });

  beforeEach(() => {
    gateway.billAmount = '350.00';
    gateway.payResult = { outcome: 'CONFIRMED', billerReference: 'ELC-1' };
    gateway.statusResult = { outcome: 'NO_ANSWER', reason: 'still down' };
  });

  async function user(role: UserRole, balance: string): Promise<AuthenticatedUser> {
    const id = randomUUID();
    const created = await db.user.create({
      data: {
        id,
        name: `Payments ${role}`,
        phone: null,
        email: `${id}@payments.test`,
        passwordHash: 'x',
        role,
        verificationLevel: VerificationLevel.BASIC,
        status: AccountStatus.ACTIVE,
      },
    });
    const walletRow = await db.wallet.create({ data: { userId: id } });
    await db.$transaction((tx) =>
      new LedgerAccountProvisioningService().provisionForWallet(tx, walletRow.id, role),
    );
    if (balance !== '0.00') {
      if (role === UserRole.CUSTOMER) {
        await wallet.topUp({
          actorUserId: id,
          actorRole: 'CUSTOMER',
          method: WalletTopUpMethod.SIMULATED_CARD,
          amount: balance,
          idempotencyKey: `seed-${id}`,
          cardToken: 'tok_visa',
        });
      } else {
        await wallet.fundAgentWallet({
          actorUserId: id,
          amount: balance,
          idempotencyKey: `seed-${id}`,
        });
      }
    }
    return {
      userId: id,
      email: created.email,
      name: created.name,
      role,
      verificationLevel: created.verificationLevel,
      status: created.status,
      phone: '01012345678',
    } as AuthenticatedUser;
  }

  const pay = (payer: AuthenticatedUser, key: string, amount = '350.00', serviceId = ELECTRICITY) =>
    payments.pay(payer, {
      serviceId,
      fields: serviceId === MOBILE ? { mobileNumber: '01012345678' } : { meterNumber: '12345' },
      amount,
      idempotencyKey: key,
    });

  it('pays a bill: 1,000.00 - 352.50 = 647.50, fee income 2.50, history recorded (US-11, US-13 AC4)', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    const result = await pay(customer, 'k1');
    expect(result.status).toBe('COMPLETED');
    expect(result.total).toBe('352.50');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '647.50' },
      held: { amount: '0.00' },
    });
    const support = await payments.getForSupport(result.paymentReference);
    expect(support.history.map((entry) => entry.toStatus)).toEqual([
      'INITIATED',
      'FUNDS_HELD',
      'SENT_TO_BILLER',
      'COMPLETED',
    ]);
  });

  it('HC-1: a repeated request with the same key charges once and returns the original', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    const calls = gateway.payCalls;
    const first = await pay(customer, 'dup');
    const second = await pay(customer, 'dup');
    expect(second.paymentReference).toBe(first.paymentReference);
    expect(gateway.payCalls - calls).toBe(1);
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '647.50' },
    });
    await expect(pay(customer, 'dup', '100.00')).rejects.toMatchObject({ status: 422 });
  });

  it('HC-2: a timeout leaves the money held as UNKNOWN, then a re-query completes it', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    gateway.payResult = { outcome: 'NO_ANSWER', reason: 'timeout after 10 s' };
    const unknown = await pay(customer, 'slow');
    expect(unknown.status).toBe('UNKNOWN');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      held: { amount: '352.50' },
    });
    // Before the first re-query time nothing happens.
    await payments.runScheduledWork(new Date());
    expect((await payments.getForSupport(unknown.paymentReference)).status).toBe('UNKNOWN');
    gateway.statusResult = { outcome: 'CONFIRMED', billerReference: 'ELC-LATE' };
    await payments.runScheduledWork(new Date(Date.now() + 61_000));
    const after = await payments.getForSupport(unknown.paymentReference);
    expect(after.status).toBe('COMPLETED');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '647.50' },
      held: { amount: '0.00' },
    });
  });

  it('HC-2: after three re-queries without an answer it stays UNKNOWN and held (US-15 AC4)', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    gateway.payResult = { outcome: 'NO_ANSWER', reason: 'down' };
    const unknown = await pay(customer, 'never');
    const start = Date.now();
    for (const minutes of [1, 5, 15, 30]) {
      await payments.runScheduledWork(new Date(start + minutes * 60_000 + 1000));
    }
    const after = await payments.getForSupport(unknown.paymentReference);
    expect(after.status).toBe('UNKNOWN');
    expect(after.requeryCount).toBe(3);
  });

  it('HC-3: a biller refusal fails the payment and returns the held money', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    gateway.payResult = {
      outcome: 'REFUSED',
      refusalCode: 'E101',
      refusalReason: 'Account closed',
    };
    const result = await pay(customer, 'refused');
    expect(result.status).toBe('REFUNDED');
    expect(result.failureMessage).toBe('Account closed');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '1000.00' },
      held: { amount: '0.00' },
    });
  });

  it('HC-4: two payments at the same moment never overdraw the wallet', async () => {
    const customer = await user(UserRole.CUSTOMER, '400.00');
    const results = await Promise.all([pay(customer, 'race-a'), pay(customer, 'race-b')]);
    const statuses = results.map((result) => result.status).sort();
    expect(statuses).toEqual(['COMPLETED', 'REJECTED']);
    expect(results.find((result) => result.status === 'REJECTED')?.failureCode).toBe(
      'INSUFFICIENT_FUNDS',
    );
    const balance = await wallet.getBalance(customer.userId);
    expect(Number(balance.available.amount)).toBeGreaterThanOrEqual(0);
    expect(balance.available.amount).toBe('47.50');
  });

  it('HC-6: TopUpNet callbacks complete a payment once and ignore duplicates', async () => {
    const customer = await user(UserRole.CUSTOMER, '200.00');
    gateway.payResult = { outcome: 'ACCEPTED', billerReference: 'TUN-1' };
    const accepted = await pay(customer, 'topup', '100.00', MOBILE);
    expect(accepted.status).toBe('SENT_TO_BILLER');
    expect(accepted.fee).toBe('1.50');
    const callback = {
      billerCode: 'TOPUPNET',
      paymentReference: accepted.paymentReference,
      outcome: 'CONFIRMED' as const,
      billerReference: 'TUN-1',
      receivedAt: new Date().toISOString(),
    };
    await payments.handleCallback(callback);
    await payments.handleCallback(callback);
    const after = await payments.getForSupport(accepted.paymentReference);
    expect(after.status).toBe('COMPLETED');
    expect(after.history.filter((entry) => entry.toStatus === 'COMPLETED')).toHaveLength(1);
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '98.50' },
    });
  });

  it('resumes a payment interrupted after the hold instead of leaving it stuck', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    const original = gateway.pay.bind(gateway);
    gateway.pay = async () => {
      throw new Error('simulated crash: database connection pool timeout');
    };
    const interrupted = await pay(customer, 'crash');
    gateway.pay = original;
    expect(interrupted.status).toBe('SENT_TO_BILLER');
    // A SENT_TO_BILLER payment with no callback deadline is stuck: recovery makes it UNKNOWN
    // (money stays held), then the re-query settles it.
    const later = new Date(Date.now() + 3 * 60_000);
    await payments.recoverStuckPayments(later);
    expect((await payments.getForSupport(interrupted.paymentReference)).status).toBe('UNKNOWN');
    gateway.statusResult = { outcome: 'CONFIRMED', billerReference: 'ELC-RECOVERED' };
    await payments.runScheduledWork(new Date(later.getTime() + 61_000));
    expect((await payments.getForSupport(interrupted.paymentReference)).status).toBe('COMPLETED');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '647.50' },
      held: { amount: '0.00' },
    });
  });

  it('rejects an amount that differs from the bill (US-11 AC3)', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    await expect(pay(customer, 'mismatch', '300.00')).rejects.toMatchObject({ status: 422 });
  });

  it('credits the agent 40% of the fee as commission (US-16 AC2)', async () => {
    const agent = await user(UserRole.AGENT, '1000.00');
    const result = await pay(agent, 'agent-pay');
    expect(result.status).toBe('COMPLETED');
    expect(result.commission).toBe('1.00');
    // 1000.00 - 352.50 + 1.00 commission
    await expect(wallet.getBalance(agent.userId)).resolves.toMatchObject({
      available: { amount: '648.50' },
    });
  });

  it('lets support refund a completed payment (US-31)', async () => {
    const customer = await user(UserRole.CUSTOMER, '1000.00');
    const supportId = randomUUID();
    await db.user.create({
      data: {
        id: supportId,
        name: 'Support',
        email: `${supportId}@payments.test`,
        passwordHash: 'x',
        role: UserRole.SUPPORT,
        verificationLevel: VerificationLevel.VERIFIED,
        status: AccountStatus.ACTIVE,
      },
    });
    const completed = await pay(customer, 'to-refund');
    const refunded = await payments.refundCompleted(
      { userId: supportId, role: UserRole.SUPPORT } as AuthenticatedUser,
      completed.paymentReference,
      'Biller reversed the bill',
    );
    expect(refunded.status).toBe('REFUNDED');
    await expect(wallet.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '1000.00' },
    });
  });
});
