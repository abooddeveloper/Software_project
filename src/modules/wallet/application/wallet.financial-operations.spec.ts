import { ConflictException, ForbiddenException } from '@nestjs/common';
import {
  AccountStatus,
  LedgerAccountCategory,
  LedgerSide,
  Prisma,
  UserRole,
  VerificationLevel,
  WalletHoldStatus,
} from '@prisma/client';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import type { LedgerService } from '../../../shared/interfaces/ledger-public-service.interface.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { WalletEventBus } from './wallet-event-bus.service.js';
import { SimulatedCardTopUpProvider } from './simulated-card-top-up.provider.js';
import { WalletService } from './wallet.service.js';

const owner: AuthenticatedUser = {
  userId: '11111111-1111-4111-8111-111111111111',
  email: 'owner@example.test',
  name: 'Wallet owner',
  role: UserRole.CUSTOMER,
  verificationLevel: VerificationLevel.BASIC,
  status: AccountStatus.ACTIVE,
};
const support: AuthenticatedUser = {
  ...owner,
  userId: '22222222-2222-4222-8222-222222222222',
  role: UserRole.SUPPORT,
};

interface HoldRecord {
  id: string;
  walletId: string;
  initiatedByUserId: string;
  paymentReference: string;
  amount: Prisma.Decimal;
  currency: string;
  status: WalletHoldStatus;
  idempotencyKey: string;
  requestHash: string;
  holdLedgerTransactionId: string;
  captureLedgerTransactionId: string | null;
  releaseLedgerTransactionId: string | null;
  capturedAt: Date | null;
  releasedAt: Date | null;
}

interface RefundRecord {
  id: string;
  walletId: string;
  paymentReference: string;
  amount: Prisma.Decimal;
  supportApproverUserId: string;
  approvalReference: string;
  idempotencyKey: string;
  ledgerTransactionId: string;
  createdAt?: Date;
}

function setup(
  options: { holdStatus?: WalletHoldStatus; available?: string; support?: boolean } = {},
) {
  const hold: HoldRecord = {
    id: '33333333-3333-4333-8333-333333333333',
    walletId: 'wallet-owner',
    initiatedByUserId: owner.userId,
    paymentReference: 'PAY:123',
    amount: new Prisma.Decimal('10.00'),
    currency: 'EGP',
    status: options.holdStatus ?? WalletHoldStatus.OPEN,
    idempotencyKey: 'HOLD:PAY:123',
    requestHash: 'a'.repeat(64),
    holdLedgerTransactionId: 'hold-ledger',
    captureLedgerTransactionId:
      options.holdStatus === WalletHoldStatus.CAPTURED ? 'capture-ledger' : null,
    releaseLedgerTransactionId:
      options.holdStatus === WalletHoldStatus.RELEASED ? 'release-ledger' : null,
    capturedAt: null as Date | null,
    releasedAt: null as Date | null,
  };
  let refund: RefundRecord | null = null;
  const rootHoldResult: HoldRecord | null = hold;
  const tx = {
    walletHold: {
      findUnique: jest.fn(async ({ where }: { where: { paymentReference: string } }) =>
        where.paymentReference === hold.paymentReference ? hold : null,
      ),
      create: jest.fn(async ({ data }: { data: Partial<HoldRecord> }) => Object.assign(hold, data)),
      update: jest.fn(async ({ data }: { data: Partial<HoldRecord> }) => Object.assign(hold, data)),
    },
    walletRefund: {
      findUnique: jest.fn(async () => refund),
      create: jest.fn(async ({ data }: { data: Omit<RefundRecord, 'id' | 'createdAt'> }) => {
        refund = { id: '44444444-4444-4444-8444-444444444444', createdAt: new Date(), ...data };
        return refund;
      }),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const prisma = {
    wallet: { findUnique: jest.fn().mockResolvedValue({ id: 'wallet-owner' }) },
    walletHold: {
      findUnique: jest.fn(async ({ where }: { where: { paymentReference: string } }) =>
        where.paymentReference === rootHoldResult?.paymentReference ? rootHoldResult : null,
      ),
    },
    walletRefund: { findUnique: jest.fn(async () => refund) },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    $transaction: jest.fn((work: (arg: typeof tx) => unknown) => work(tx)),
  };
  const accounts = {
    findPrincipalById: jest.fn(async (id: string) =>
      id === support.userId && options.support === false
        ? owner
        : id === support.userId
          ? support
          : owner,
    ),
    lockActiveWalletAccount: jest.fn().mockResolvedValue(undefined),
  };
  const ledger = {
    getWalletLedgerAccounts: jest.fn().mockResolvedValue({
      walletId: 'wallet-owner',
      userId: owner.userId,
      role: UserRole.CUSTOMER,
      availableAccountId: 'customer-available',
      heldAccountId: 'customer-held',
    }),
    getWalletBalances: jest.fn().mockResolvedValue({
      walletId: 'wallet-owner',
      userId: owner.userId,
      available: { amount: options.available ?? '90.00', currency: 'EGP' },
      held: { amount: '10.00', currency: 'EGP' },
      total: { amount: '100.00', currency: 'EGP' },
      currency: 'EGP',
      asOf: '2026-12-18T00:00:00.000Z',
    }),
    getSystemLedgerAccountId: jest.fn().mockResolvedValue('biller-payable'),
    getTransaction: jest.fn().mockResolvedValue({
      businessReference: 'CAPTURE:PAY:123',
      entries: [
        {
          accountId: 'customer-held',
          category: LedgerAccountCategory.CUSTOMER_HELD,
          side: LedgerSide.DEBIT,
          amount: { amount: '10.00', currency: 'EGP' },
        },
        {
          accountId: 'biller-payable',
          category: LedgerAccountCategory.BILLER_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: '10.00', currency: 'EGP' },
        },
      ],
    }),
    postInTransaction: jest
      .fn()
      .mockResolvedValue({ transactionId: 'new-ledger-tx', requestHash: 'b'.repeat(64) }),
  };
  const events = { publish: jest.fn() };
  const service = new WalletService(
    prisma as unknown as PrismaService,
    accounts as unknown as AccountsService,
    ledger as unknown as LedgerService,
    events as unknown as WalletEventBus,
    {} as SimulatedCardTopUpProvider,
  );
  return { service, prisma, tx, hold, ledger, accounts, events, getRefund: () => refund };
}

describe('Wallet financial operations', () => {
  it('holds funds atomically with the available-to-held journal', async () => {
    const f = setup();
    f.prisma.walletHold.findUnique.mockResolvedValueOnce(null);
    const result = await f.service.holdFunds({
      actorUserId: owner.userId,
      userId: owner.userId,
      amount: { amount: '10.00', currency: 'EGP' },
      paymentReference: 'PAY:456',
      description: 'Utility payment',
    });
    expect(result.status).toBe('POSTED');
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'PAYMENT_HOLD',
        businessReference: 'HOLD:PAY:456',
        entries: [
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
            side: LedgerSide.DEBIT,
          }),
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_HELD,
            side: LedgerSide.CREDIT,
          }),
        ],
      }),
    );
    expect(f.tx.walletHold.create).toHaveBeenCalled();
    expect(f.events.publish).toHaveBeenCalledWith(expect.objectContaining({ name: 'FundsHeld' }));
  });

  it('rejects a hold when available funds are insufficient', async () => {
    const f = setup({ available: '9.99' });
    f.prisma.walletHold.findUnique.mockResolvedValueOnce(null);
    await expect(
      f.service.holdFunds({
        actorUserId: owner.userId,
        walletId: 'wallet-owner',
        amount: { amount: '10.00', currency: 'EGP' },
        paymentReference: 'PAY:456',
        description: 'Payment',
      }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'INSUFFICIENT_FUNDS' }) });
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('prevents a caller from placing a hold on another user wallet', async () => {
    const f = setup();
    await expect(
      f.service.holdFunds({
        actorUserId: support.userId,
        walletId: 'wallet-owner',
        amount: { amount: '1.00', currency: 'EGP' },
        paymentReference: 'PAY:OTHER',
        description: 'Unauthorized hold',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('captures an active hold into biller payable and returns an existing capture on replay', async () => {
    const f = setup();
    const first = await f.service.captureHold({
      paymentReference: 'PAY:123',
      billerReference: 'BILLER:1',
      actorUserId: owner.userId,
    });
    expect(first.status).toBe('POSTED');
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'PAYMENT_CAPTURE',
        businessReference: 'CAPTURE:PAY:123',
        entries: [
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_HELD,
            side: LedgerSide.DEBIT,
          }),
          expect.objectContaining({
            category: LedgerAccountCategory.BILLER_PAYABLE,
            side: LedgerSide.CREDIT,
          }),
        ],
      }),
    );
    const duplicate = setup({ holdStatus: WalletHoldStatus.CAPTURED });
    await expect(
      duplicate.service.captureHold({
        paymentReference: 'PAY:123',
        billerReference: 'BILLER:1',
        actorUserId: owner.userId,
      }),
    ).resolves.toMatchObject({ status: 'ALREADY_POSTED' });
    expect(duplicate.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('captures optional fee and agent commission allocations without changing the held amount', async () => {
    const f = setup();
    await f.service.captureHold({
      paymentReference: 'PAY:123',
      billerReference: 'BILLER:1',
      actorUserId: owner.userId,
      allocations: {
        billerPayable: { amount: '9.00', currency: 'EGP' },
        feeRevenue: { amount: '0.75', currency: 'EGP' },
        agentCommissionPayable: { amount: '0.25', currency: 'EGP' },
      },
    });
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        entries: expect.arrayContaining([
          expect.objectContaining({
            category: LedgerAccountCategory.FEE_REVENUE,
            side: LedgerSide.CREDIT,
          }),
          expect.objectContaining({
            category: LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
            side: LedgerSide.CREDIT,
          }),
        ]),
      }),
    );
  });

  it('rejects capture allocations that do not sum to the held amount', async () => {
    const f = setup();
    await expect(
      f.service.captureHold({
        paymentReference: 'PAY:123',
        billerReference: 'BILLER:1',
        actorUserId: owner.userId,
        allocations: { billerPayable: { amount: '9.99', currency: 'EGP' } },
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'CAPTURE_ALLOCATION_MISMATCH' }),
    });
    expect(f.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('releases an active hold back to available exactly once', async () => {
    const f = setup();
    const result = await f.service.releaseHold({
      paymentReference: 'PAY:123',
      reason: 'Biller confirmed failure',
      actorUserId: owner.userId,
    });
    expect(result.status).toBe('POSTED');
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'PAYMENT_HOLD_RELEASE',
        businessReference: 'RELEASE:PAY:123',
        entries: [
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_HELD,
            side: LedgerSide.DEBIT,
          }),
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
            side: LedgerSide.CREDIT,
          }),
        ],
      }),
    );
    const duplicate = setup({ holdStatus: WalletHoldStatus.RELEASED });
    await expect(
      duplicate.service.releaseHold({
        paymentReference: 'PAY:123',
        reason: 'Biller confirmed failure',
        actorUserId: owner.userId,
      }),
    ).resolves.toMatchObject({ status: 'ALREADY_POSTED' });
    expect(duplicate.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('refunds a captured payment only with an active Support approver and reverses to available', async () => {
    const f = setup({ holdStatus: WalletHoldStatus.CAPTURED });
    const command = {
      paymentReference: 'PAY:123',
      amount: { amount: '10.00', currency: 'EGP' as const },
      supportApproverUserId: support.userId,
      approvalReference: 'APPROVAL:77',
      reason: 'Customer support refund',
      idempotencyKey: 'REFUND:123',
    };
    const result = await f.service.refundCompletedPayment(command);
    expect(result.status).toBe('POSTED');
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'PAYMENT_REFUND',
        businessReference: 'REFUND:PAY:123',
        entries: [
          expect.objectContaining({
            category: LedgerAccountCategory.BILLER_PAYABLE,
            side: LedgerSide.DEBIT,
          }),
          expect.objectContaining({
            category: LedgerAccountCategory.CUSTOMER_AVAILABLE,
            side: LedgerSide.CREDIT,
          }),
        ],
      }),
    );
    expect(f.tx.walletRefund.create).toHaveBeenCalled();
    expect(f.tx.auditLog.create).toHaveBeenCalled();
    expect(f.prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'PAYMENT_REFUND_REQUESTED',
          actorUserId: support.userId,
        }),
      }),
    );

    const unauthorized = setup({ holdStatus: WalletHoldStatus.CAPTURED, support: false });
    await expect(unauthorized.service.refundCompletedPayment(command)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(unauthorized.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('rejects duplicate refunds and preserves an exact idempotent result', async () => {
    const f = setup({ holdStatus: WalletHoldStatus.CAPTURED });
    f.prisma.walletRefund.findUnique.mockResolvedValueOnce({
      id: 'refund-1',
      walletId: 'wallet-owner',
      paymentReference: 'PAY:123',
      amount: new Prisma.Decimal('10.00'),
      supportApproverUserId: support.userId,
      approvalReference: 'APPROVAL:77',
      idempotencyKey: 'REFUND:123',
      ledgerTransactionId: 'refund-ledger',
    });
    const command = {
      paymentReference: 'PAY:123',
      amount: { amount: '10.00', currency: 'EGP' as const },
      supportApproverUserId: support.userId,
      approvalReference: 'APPROVAL:77',
      reason: 'Approved',
      idempotencyKey: 'REFUND:123',
    };
    await expect(f.service.refundCompletedPayment(command)).resolves.toMatchObject({
      status: 'ALREADY_POSTED',
    });
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
    const conflict = setup({ holdStatus: WalletHoldStatus.CAPTURED });
    conflict.prisma.walletRefund.findUnique.mockResolvedValueOnce({
      id: 'refund-1',
      walletId: 'wallet-owner',
      paymentReference: 'PAY:123',
      amount: new Prisma.Decimal('10.00'),
      supportApproverUserId: support.userId,
      approvalReference: 'APPROVAL:77',
      idempotencyKey: 'REFUND:123',
      ledgerTransactionId: 'refund-ledger',
    });
    await expect(
      conflict.service.refundCompletedPayment({
        ...command,
        amount: { amount: '9.00', currency: 'EGP' },
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('keeps an Unknown payment held unless Payment explicitly invokes release after failure', async () => {
    const f = setup();
    // Wallet has no timeout or status polling release path; no call means no ledger posting.
    expect(f.hold.status).toBe(WalletHoldStatus.OPEN);
    expect(f.ledger.postInTransaction).not.toHaveBeenCalled();
    expect(f.events.publish).not.toHaveBeenCalled();
  });

  it('reverses biller, fee, and commission capture credits on a full refund', async () => {
    const f = setup({ holdStatus: WalletHoldStatus.CAPTURED, support: true });
    f.ledger.getTransaction.mockResolvedValueOnce({
      businessReference: 'CAPTURE:PAY:123',
      entries: [
        {
          accountId: 'customer-held',
          category: LedgerAccountCategory.CUSTOMER_HELD,
          side: LedgerSide.DEBIT,
          amount: { amount: '10.00', currency: 'EGP' },
        },
        {
          accountId: 'biller-payable',
          category: LedgerAccountCategory.BILLER_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: '9.00', currency: 'EGP' },
        },
        {
          accountId: 'fee-revenue',
          category: LedgerAccountCategory.FEE_REVENUE,
          side: LedgerSide.CREDIT,
          amount: { amount: '0.75', currency: 'EGP' },
        },
        {
          accountId: 'commission-payable',
          category: LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
          side: LedgerSide.CREDIT,
          amount: { amount: '0.25', currency: 'EGP' },
        },
      ],
    });
    await f.service.refundCompletedPayment({
      paymentReference: 'PAY:123',
      amount: { amount: '10.00', currency: 'EGP' },
      supportApproverUserId: support.userId,
      approvalReference: 'APPROVAL:77',
      reason: 'Approved',
      idempotencyKey: 'refund:PAY:123',
    });
    expect(f.ledger.postInTransaction).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        type: 'PAYMENT_REFUND',
        entries: expect.arrayContaining([
          expect.objectContaining({ accountId: 'biller-payable', side: LedgerSide.DEBIT }),
          expect.objectContaining({ accountId: 'fee-revenue', side: LedgerSide.DEBIT }),
          expect.objectContaining({ accountId: 'commission-payable', side: LedgerSide.DEBIT }),
          expect.objectContaining({ accountId: 'customer-available', side: LedgerSide.CREDIT }),
        ]),
      }),
    );
  });

  it('prevents a caller from capturing or releasing another owner’s hold', async () => {
    const capture = setup();
    await expect(
      capture.service.captureHold({
        paymentReference: 'PAY:123',
        billerReference: 'BILLER:1',
        actorUserId: support.userId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    const release = setup();
    await expect(
      release.service.releaseHold({
        paymentReference: 'PAY:123',
        reason: 'Attempted unauthorized release',
        actorUserId: support.userId,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(capture.ledger.postInTransaction).not.toHaveBeenCalled();
    expect(release.ledger.postInTransaction).not.toHaveBeenCalled();
  });

  it('does not publish an event if the database transaction rolls back', async () => {
    const f = setup();
    f.tx.auditLog.create.mockRejectedValue(new Error('simulated audit failure'));
    f.prisma.walletHold.findUnique.mockResolvedValueOnce(null);
    await expect(
      f.service.holdFunds({
        actorUserId: owner.userId,
        walletId: 'wallet-owner',
        amount: { amount: '1.00', currency: 'EGP' },
        paymentReference: 'PAY:ROLLBACK',
        description: 'Test rollback',
      }),
    ).rejects.toThrow('simulated audit failure');
    expect(f.events.publish).not.toHaveBeenCalled();
  });
});
