import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  AccountStatus,
  LedgerAccountCategory,
  LedgerSide,
  UserRole,
  VerificationLevel,
  WalletTopUpMethod,
  WalletTopUpStatus,
} from '@prisma/client';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type { LedgerService } from '../../../shared/interfaces/ledger-public-service.interface.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { WalletEventBus } from './wallet-event-bus.service.js';
import { SimulatedCardTopUpProvider } from './simulated-card-top-up.provider.js';
import { WalletService } from './wallet.service.js';

const customer: AuthenticatedUser = {
  userId: 'c2f5c767-42ee-4c47-95f2-fbab6daae487',
  email: 'customer@example.com',
  name: 'Customer',
  role: UserRole.CUSTOMER,
  verificationLevel: VerificationLevel.BASIC,
  status: AccountStatus.ACTIVE,
};
const agent: AuthenticatedUser = {
  ...customer,
  userId: 'a2f5c767-42ee-4c47-95f2-fbab6daae487',
  email: 'agent@example.com',
  role: UserRole.AGENT,
};

function fixture() {
  const topUpId = '8a75d87a-33bd-4f83-a5b3-8e567b152e4f';
  type WalletTx = {
    walletTopUp: { create: jest.Mock; update: jest.Mock };
    auditLog: { create: jest.Mock };
  };
  let storedTopUp: Record<string, unknown> | undefined;
  const tx: WalletTx = {
    walletTopUp: {
      create: jest.fn().mockImplementation(({ data }) => {
        storedTopUp = {
          id: topUpId,
          ...data,
          createdAt: new Date('2026-12-18T00:00:00.000Z'),
        };
        return Promise.resolve(storedTopUp);
      }),
      update: jest.fn().mockImplementation(({ data }) => {
        storedTopUp = {
          ...storedTopUp,
          ...data,
        };
        return Promise.resolve(storedTopUp);
      }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    wallet: { findUnique: jest.fn() },
    walletTopUp: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn((work: (transaction: WalletTx) => unknown) => work(tx)),
  };
  const accounts = {
    findPrincipalById: jest.fn(async (userId: string) =>
      userId === agent.userId ? agent : customer,
    ),
    lockActiveWalletAccount: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = {
    postInTransaction: jest.fn().mockResolvedValue({
      transactionId: 'ledger-transaction-1',
      requestHash: 'a'.repeat(64),
    }),
    getSystemLedgerAccountId: jest.fn().mockResolvedValue('system-clearing'),
    getWalletLedgerAccounts: jest.fn(async (walletId: string) => ({
      walletId,
      userId: walletId === 'wallet-agent' ? agent.userId : customer.userId,
      role: walletId === 'wallet-agent' ? UserRole.AGENT : UserRole.CUSTOMER,
      availableAccountId: walletId === 'wallet-agent' ? 'agent-available' : 'customer-available',
      heldAccountId: walletId === 'wallet-agent' ? 'agent-held' : 'customer-held',
    })),
    getWalletBalances: jest.fn().mockResolvedValue({
      walletId: 'wallet-customer',
      userId: customer.userId,
      available: { amount: '25.00', currency: 'EGP' },
      held: { amount: '0.00', currency: 'EGP' },
      total: { amount: '25.00', currency: 'EGP' },
      currency: 'EGP',
      asOf: '2026-12-18T00:00:00.000Z',
    }),
  };
  const events = { publish: jest.fn() };
  const simulatedCard = {
    authorize: jest.fn().mockResolvedValue({ approved: true, providerReference: 'SIM-CARD-123' }),
  };
  const service = new WalletService(
    prisma as unknown as PrismaService,
    accounts as unknown as AccountsService,
    ledger as unknown as LedgerService,
    events as unknown as WalletEventBus,
    simulatedCard as unknown as SimulatedCardTopUpProvider,
  );
  return { service, prisma, tx, accounts, ledger, events, simulatedCard, topUpId };
}

describe('WalletService', () => {
  it('posts a simulated card top-up through the Ledger service and publishes after commit', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    const result = await f.service.topUp({
      actorUserId: customer.userId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '25.00',
      idempotencyKey: 'card-idempotency-1',
      cardToken: 'tok_simulated_visa',
    });

    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'CARD_TOP_UP',
        entries: [
          expect.objectContaining({
            accountId: 'system-clearing',
            category: LedgerAccountCategory.SYSTEM_CLEARING,
            side: LedgerSide.DEBIT,
          }),
          expect.objectContaining({
            accountId: 'customer-available',
            category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
            side: LedgerSide.CREDIT,
          }),
        ],
      }),
    );
    expect(f.tx.walletTopUp.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: WalletTopUpStatus.APPROVED,
          ledgerTransactionId: 'ledger-transaction-1',
        }),
      }),
    );
    expect(f.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'WalletToppedUp',
        payload: expect.objectContaining({
          method: 'SIMULATED_CARD',
          amount: { amount: '25.00', currency: 'EGP' },
        }),
      }),
    );
    const auditCall = f.tx.auditLog.create.mock.calls[0]?.[0];
    expect(auditCall.data.actorUserId).toBe(customer.userId);
    expect(JSON.stringify(auditCall)).not.toContain('tok_simulated_visa');
    expect(f.events.publish.mock.invocationCallOrder[0]).toBeGreaterThan(
      f.prisma.$transaction.mock.invocationCallOrder[0],
    );
    expect(result).toMatchObject({ status: 'POSTED', total: { amount: '25.00' }, currency: 'EGP' });
  });

  it('never uses a customer-supplied target user for a card top-up', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '5.00',
        idempotencyKey: 'customer-own-wallet-only',
        cardToken: 'tok_simulated',
        customerUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
    expect(f.accounts.findPrincipalById).not.toHaveBeenCalledWith(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
  });

  it('posts agent cash as debit agent available and credit customer available', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockImplementation(({ where }) =>
      Promise.resolve({
        id: where.userId === agent.userId ? 'wallet-agent' : 'wallet-customer',
      }),
    );
    await f.service.topUp({
      actorUserId: agent.userId,
      actorRole: UserRole.AGENT,
      method: WalletTopUpMethod.AGENT_CASH,
      amount: '15.50',
      idempotencyKey: 'agent-idempotency-1',
      customerUserId: customer.userId,
    });
    const command = f.ledger.postInTransaction.mock.calls[0]?.[1];
    expect(command?.type).toBe('AGENT_CASH_TOP_UP');
    expect(command?.entries).toEqual([
      expect.objectContaining({
        accountId: 'agent-available',
        ownerId: agent.userId,
        side: LedgerSide.DEBIT,
      }),
      expect.objectContaining({
        accountId: 'customer-available',
        ownerId: customer.userId,
        side: LedgerSide.CREDIT,
      }),
    ]);
    expect(f.events.publish).toHaveBeenCalledWith(
      expect.objectContaining({ payload: expect.objectContaining({ method: 'AGENT_CASH' }) }),
    );
    const auditCall = f.tx.auditLog.create.mock.calls[0]?.[0];
    expect(auditCall.data.actorUserId).toBe(agent.userId);
    expect(auditCall.data.after).toEqual(
      expect.objectContaining({
        customerUserId: customer.userId,
        sourceAgentWalletId: 'wallet-agent',
      }),
    );
  });

  it('rejects invalid amount strings without starting a transaction', async () => {
    const f = fixture();
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '1.001',
        idempotencyKey: 'bad-amount',
        cardToken: 'tok_simulated',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects blocked accounts before posting', async () => {
    const f = fixture();
    f.accounts.findPrincipalById.mockResolvedValue({ ...customer, status: AccountStatus.BLOCKED });
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '10.00',
        idempotencyKey: 'blocked-key',
        cardToken: 'tok_simulated',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('returns CARD_DECLINED without posting or creating an approved top-up', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    f.simulatedCard.authorize.mockResolvedValue({
      approved: false,
      providerReference: 'SIM-CARD-DECLINED',
      declineCode: 'CARD_DECLINED',
    });
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '10.00',
        idempotencyKey: 'declined-card',
        cardToken: 'tok_decline',
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'CARD_DECLINED' }),
    });
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('returns INSUFFICIENT_FUNDS with HTTP 409 and no ledger or audit write', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockImplementation(({ where }: { where: { userId: string } }) =>
      Promise.resolve({ id: where.userId === agent.userId ? 'wallet-agent' : 'wallet-customer' }),
    );
    f.ledger.getWalletBalances.mockResolvedValue({
      walletId: 'wallet-agent',
      userId: agent.userId,
      available: { amount: '0.00', currency: 'EGP' },
      held: { amount: '0.00', currency: 'EGP' },
      total: { amount: '0.00', currency: 'EGP' },
      currency: 'EGP',
      asOf: '2026-12-18T00:00:00.000Z',
    });
    await expect(
      f.service.topUp({
        actorUserId: agent.userId,
        actorRole: UserRole.AGENT,
        method: WalletTopUpMethod.AGENT_CASH,
        amount: '10.00',
        idempotencyKey: 'agent-no-funds',
        customerUserId: customer.userId,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: expect.objectContaining({ code: 'INSUFFICIENT_FUNDS' }),
    });
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
    expect(f.tx.auditLog.create).not.toHaveBeenCalled();
  });

  it('rejects agent-cash top-ups from non-agent principals', async () => {
    const f = fixture();
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.AGENT_CASH,
        amount: '10.00',
        idempotencyKey: 'not-agent',
        customerUserId: customer.userId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('returns the original result for an exact repeated top-up key and rejects changed requests', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    f.prisma.walletTopUp.findUnique.mockResolvedValue({
      id: f.topUpId,
      walletId: 'wallet-customer',
      sourceAgentWalletId: null,
      actorUserId: customer.userId,
      method: WalletTopUpMethod.SIMULATED_CARD,
      status: WalletTopUpStatus.APPROVED,
      amount: {
        eq: (amount: { toString: () => string }) =>
          amount.toString() === '25' || amount.toString() === '25.00',
        toFixed: () => '25.00',
      },
      businessReference: 'TOPUP:original',
      idempotencyKey: 'duplicate-key',
      ledgerTransactionId: 'ledger-existing',
      createdAt: new Date('2026-12-18T00:00:00.000Z'),
    });
    const result = await f.service.topUp({
      actorUserId: customer.userId,
      actorRole: UserRole.CUSTOMER,
      method: WalletTopUpMethod.SIMULATED_CARD,
      amount: '25.00',
      idempotencyKey: 'duplicate-key',
      cardToken: 'tok_simulated_visa',
    });
    expect(result.status).toBe('ALREADY_POSTED');
    expect(result.businessReference).toBe('TOPUP:original');
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.events.publish).not.toHaveBeenCalled();
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '26.00',
        idempotencyKey: 'duplicate-key',
        cardToken: 'tok_simulated_visa',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('does not publish a success event when the database transaction rolls back', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    f.tx.auditLog.create.mockRejectedValue(new Error('forced database failure'));
    await expect(
      f.service.topUp({
        actorUserId: customer.userId,
        actorRole: UserRole.CUSTOMER,
        method: WalletTopUpMethod.SIMULATED_CARD,
        amount: '10.00',
        idempotencyKey: 'rollback-key',
        cardToken: 'tok_simulated',
      }),
    ).rejects.toThrow('forced database failure');
    expect(f.events.publish).not.toHaveBeenCalled();
  });

  it('returns ledger-derived balance values and total without JavaScript number arithmetic', async () => {
    const f = fixture();
    f.prisma.wallet.findUnique.mockResolvedValue({ id: 'wallet-customer' });
    await expect(f.service.getBalance(customer.userId)).resolves.toMatchObject({
      available: { amount: '25.00' },
      held: { amount: '0.00' },
      total: { amount: '25.00' },
      currency: 'EGP',
    });
    expect(f.ledger.getWalletBalances).toHaveBeenCalledWith('wallet-customer');
  });
});
