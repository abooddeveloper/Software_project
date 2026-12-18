import type { AccountsService } from '../../accounts/application/accounts.service.js';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import type { FraudCheckContext } from '../../../shared/interfaces/fraud.interface.js';
import { FraudService } from './fraud.service.js';

const settingRows = [
  { key: 'DAILY_LIMIT_BASIC', value: '5000.00' },
  { key: 'DAILY_LIMIT_VERIFIED', value: '30000.00' },
  { key: 'PAYMENT_MIN_AMOUNT', value: '5.00' },
  { key: 'PAYMENT_MAX_AMOUNT', value: '10000.00' },
  { key: 'VELOCITY_MAX_PAYMENTS', value: '5' },
  { key: 'VELOCITY_WINDOW_SECONDS', value: '60' },
  { key: 'VELOCITY_BLOCK_MINUTES', value: '10' },
];

describe('FraudService', () => {
  const now = new Date('2026-12-18T10:00:00.000Z');
  const prisma = { businessSetting: { findMany: jest.fn() } };
  const accounts = { applyVelocityBlock: jest.fn() };
  const service = new FraudService(
    prisma as unknown as PrismaService,
    accounts as unknown as AccountsService,
  );
  const base: FraudCheckContext = {
    userId: '6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11',
    verificationLevel: 'BASIC',
    accountStatus: 'ACTIVE',
    blockedUntil: null,
    amount: '100.00',
    dailyTotal: '0.00',
    recentPaymentCount: 0,
    now,
  };

  beforeEach(() => {
    prisma.businessSetting.findMany.mockResolvedValue(settingRows);
    accounts.applyVelocityBlock.mockResolvedValue(undefined);
  });

  it('reads the rules from business_settings on every evaluation (no restart needed)', async () => {
    await expect(service.evaluatePayment(base)).resolves.toEqual({ allowed: true });
    prisma.businessSetting.findMany.mockResolvedValue(
      settingRows.map((row) => (row.key === 'PAYMENT_MIN_AMOUNT' ? { ...row, value: '200' } : row)),
    );
    await expect(service.evaluatePayment(base)).resolves.toEqual(
      expect.objectContaining({ code: 'AMOUNT_BELOW_MINIMUM' }),
    );
  });

  it('blocks the account for VELOCITY_BLOCK_MINUTES when the 6th payment arrives', async () => {
    const decision = await service.evaluatePayment({ ...base, recentPaymentCount: 5 });
    expect(decision).toEqual({
      allowed: false,
      code: 'VELOCITY_LIMIT',
      message: expect.any(String),
    });
    expect(accounts.applyVelocityBlock).toHaveBeenCalledWith(
      base.userId,
      new Date('2026-12-18T10:10:00.000Z'),
      expect.any(String),
    );
  });

  it('does not extend an existing velocity block', async () => {
    await service.evaluatePayment({
      ...base,
      blockedUntil: new Date(now.getTime() + 1000),
      recentPaymentCount: 7,
    });
    expect(accounts.applyVelocityBlock).not.toHaveBeenCalled();
  });

  it('rejects top-ups from blocked and velocity-blocked accounts (US-24 AC1b)', async () => {
    await expect(
      service.evaluateTopUp({
        userId: base.userId,
        accountStatus: 'BLOCKED',
        blockedUntil: null,
        now,
      }),
    ).resolves.toEqual(expect.objectContaining({ code: 'ACCOUNT_BLOCKED' }));
    await expect(
      service.evaluateTopUp({
        userId: base.userId,
        accountStatus: 'ACTIVE',
        blockedUntil: new Date(now.getTime() + 1000),
        now,
      }),
    ).resolves.toEqual(expect.objectContaining({ code: 'VELOCITY_LIMIT' }));
    await expect(
      service.evaluateTopUp({
        userId: base.userId,
        accountStatus: 'ACTIVE',
        blockedUntil: null,
        now,
      }),
    ).resolves.toEqual({ allowed: true });
  });

  it('exposes the Cairo business day start and the velocity window', async () => {
    expect(service.startOfBusinessDay(now).toISOString()).toBe('2026-12-17T22:00:00.000Z');
    await expect(service.velocityWindowSeconds()).resolves.toBe(60);
  });
});
