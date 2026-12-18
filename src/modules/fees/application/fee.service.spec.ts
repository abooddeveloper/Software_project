import { BadRequestException, ConflictException } from '@nestjs/common';
import { FeeService } from './fee.service';

function prismaMock() {
  const tx = {
    feeRule: { findUnique: jest.fn(), upsert: jest.fn() },
    businessSetting: { findUnique: jest.fn(), update: jest.fn() },
    biller: { findUnique: jest.fn() },
    promotion: { findFirst: jest.fn(), create: jest.fn() },
    auditLog: { create: jest.fn() },
    $queryRaw: jest.fn(),
  };
  const prisma = {
    ...tx,
    $transaction: jest.fn((fn: (client: typeof tx) => unknown) => fn(tx)),
  };
  return { prisma, tx };
}

describe('FeeService', () => {
  it('quotes from the stored rule, not hard-coded values (US-22 AC1)', async () => {
    const { prisma } = prismaMock();
    prisma.feeRule.findUnique.mockResolvedValue({ rule: { kind: 'FIXED', amount: '3.00' } });
    prisma.promotion.findFirst.mockResolvedValue(null);
    const service = new FeeService(prisma as never);
    await expect(
      service.quote({ category: 'ELECTRICITY', billerId: 'b1', amount: '350.00' }),
    ).resolves.toEqual({ amount: '350.00', fee: '3.00', total: '353.00', promotionApplied: false });
  });

  it('applies an active promotion for the biller (US-21 AC4)', async () => {
    const { prisma } = prismaMock();
    prisma.feeRule.findUnique.mockResolvedValue({ rule: { kind: 'FIXED', amount: '2.50' } });
    prisma.promotion.findFirst.mockResolvedValue({ id: 'p1' });
    const service = new FeeService(prisma as never);
    const quote = await service.quote({ category: 'WATER', billerId: 'aqua', amount: '100.00' });
    expect(quote.fee).toBe('0.00');
  });

  it('computes agent commission from the configured rate', async () => {
    const { prisma } = prismaMock();
    prisma.businessSetting.findUnique.mockResolvedValue({
      key: 'AGENT_COMMISSION_RATE',
      value: '0.40',
    });
    await expect(new FeeService(prisma as never).commissionFor('2.50')).resolves.toBe('1.00');
  });

  it('rejects an invalid fee rule before saving (US-22 AC3)', async () => {
    const { prisma, tx } = prismaMock();
    await expect(
      new FeeService(prisma as never).updateFeeRule('admin', 'ELECTRICITY', {
        kind: 'FIXED',
        amount: '-1',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(tx.feeRule.upsert).not.toHaveBeenCalled();
  });

  it('audits a fee rule change with old and new values (US-22 AC4)', async () => {
    const { prisma, tx } = prismaMock();
    tx.feeRule.findUnique.mockResolvedValue({ rule: { kind: 'FIXED', amount: '2.50' } });
    tx.feeRule.upsert.mockResolvedValue({
      id: 'r1',
      category: 'ELECTRICITY',
      rule: { kind: 'FIXED', amount: '3.00' },
      updatedAt: new Date(),
    });
    await new FeeService(prisma as never).updateFeeRule('admin', 'ELECTRICITY', {
      kind: 'FIXED',
      amount: '3.00',
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: 'admin',
          before: { kind: 'FIXED', amount: '2.50' },
          after: { kind: 'FIXED', amount: '3.00' },
        }),
      }),
    );
  });

  it('refuses a minimum amount above the maximum', async () => {
    const { prisma, tx } = prismaMock();
    tx.businessSetting.findUnique.mockImplementation(({ where }: { where: { key: string } }) =>
      Promise.resolve(
        where.key === 'PAYMENT_MAX_AMOUNT'
          ? { key: 'PAYMENT_MAX_AMOUNT', value: '10000.00' }
          : { key: where.key, value: '5.00' },
      ),
    );
    await expect(
      new FeeService(prisma as never).updateSetting('admin', 'PAYMENT_MIN_AMOUNT', '20000.00'),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('allows only one active promotion per biller window', async () => {
    const { prisma, tx } = prismaMock();
    tx.biller.findUnique.mockResolvedValue({ id: 'b1', code: 'AQUACO' });
    tx.promotion.findFirst.mockResolvedValue({ id: 'existing' });
    await expect(
      new FeeService(prisma as never).createPromotion('admin', {
        billerId: 'b1',
        startsAt: '2026-12-01T00:00:00Z',
        endsAt: '2026-12-07T00:00:00Z',
      }),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
