import { Decimal } from 'decimal.js';
import type { FraudCheckContext } from '../../../shared/interfaces/fraud.interface.js';
import { startOfCairoDay } from './business-day.js';
import { buildPaymentChain, buildTopUpChain } from './fraud-chain.js';
import type { FraudSettings } from './fraud-settings.js';
import { parseFraudSettings } from './fraud-settings.js';
import { AmountRangeRule } from './rules/amount-range.rule.js';
import { BlockedAccountRule } from './rules/blocked-account.rule.js';
import { DailyLimitRule } from './rules/daily-limit.rule.js';
import { VelocityBlockActiveRule } from './rules/velocity-block-active.rule.js';
import { VelocityRule } from './rules/velocity.rule.js';

const settings: FraudSettings = {
  dailyLimitBasic: new Decimal('5000.00'),
  dailyLimitVerified: new Decimal('30000.00'),
  minAmount: new Decimal('5.00'),
  maxAmount: new Decimal('10000.00'),
  velocityMaxPayments: 5,
  velocityWindowSeconds: 60,
  velocityBlockMinutes: 10,
};

const now = new Date('2026-12-18T10:00:00.000Z');

function context(overrides: Partial<FraudCheckContext> = {}): FraudCheckContext {
  return {
    userId: '6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11',
    verificationLevel: 'BASIC',
    accountStatus: 'ACTIVE',
    blockedUntil: null,
    amount: '100.00',
    dailyTotal: '0.00',
    recentPaymentCount: 0,
    now,
    ...overrides,
  };
}

describe('BlockedAccountRule (US-25 AC1)', () => {
  const rule = new BlockedAccountRule();
  it('rejects a BLOCKED account with ACCOUNT_BLOCKED', async () => {
    await expect(rule.handle(context({ accountStatus: 'BLOCKED' }), settings)).resolves.toEqual(
      expect.objectContaining({ allowed: false, code: 'ACCOUNT_BLOCKED' }),
    );
  });
  it('passes an ACTIVE account', async () => {
    await expect(rule.handle(context(), settings)).resolves.toEqual({ allowed: true });
  });
});

describe('VelocityBlockActiveRule (US-24 AC1b, AC2)', () => {
  const rule = new VelocityBlockActiveRule();
  it('rejects while blocked_until is in the future', async () => {
    const decision = await rule.handle(
      context({ blockedUntil: new Date(now.getTime() + 60_000) }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ allowed: false, code: 'VELOCITY_LIMIT' }));
  });
  it('allows payments again once the 10 minute block has passed (AC2)', async () => {
    const blockedAt = new Date(now.getTime() - 10 * 60_000);
    await expect(rule.handle(context({ blockedUntil: blockedAt }), settings)).resolves.toEqual({
      allowed: true,
    });
  });
});

describe('AmountRangeRule (US-23 AC1)', () => {
  const rule = new AmountRangeRule();
  it('rejects 4.99 with AMOUNT_BELOW_MINIMUM', async () => {
    await expect(rule.handle(context({ amount: '4.99' }), settings)).resolves.toEqual(
      expect.objectContaining({ allowed: false, code: 'AMOUNT_BELOW_MINIMUM' }),
    );
  });
  it('rejects 10000.01 with AMOUNT_ABOVE_MAXIMUM', async () => {
    await expect(rule.handle(context({ amount: '10000.01' }), settings)).resolves.toEqual(
      expect.objectContaining({ allowed: false, code: 'AMOUNT_ABOVE_MAXIMUM' }),
    );
  });
  it.each(['5.00', '10000.00'])('accepts the inclusive boundary %s', async (amount) => {
    await expect(rule.handle(context({ amount }), settings)).resolves.toEqual({ allowed: true });
  });
});

describe('DailyLimitRule (US-23 AC2, AC3)', () => {
  const rule = new DailyLimitRule();
  it('rejects a BASIC customer who paid 4800.00 and submits 300.00', async () => {
    await expect(
      rule.handle(context({ dailyTotal: '4800.00', amount: '300.00' }), settings),
    ).resolves.toEqual(expect.objectContaining({ allowed: false, code: 'DAILY_LIMIT_EXCEEDED' }));
  });
  it('allows reaching the limit exactly', async () => {
    await expect(
      rule.handle(context({ dailyTotal: '4800.00', amount: '200.00' }), settings),
    ).resolves.toEqual({ allowed: true });
  });
  it('uses the VERIFIED limit for verified customers', async () => {
    await expect(
      rule.handle(
        context({ verificationLevel: 'VERIFIED', dailyTotal: '4800.00', amount: '300.00' }),
        settings,
      ),
    ).resolves.toEqual({ allowed: true });
    await expect(
      rule.handle(
        context({ verificationLevel: 'VERIFIED', dailyTotal: '29900.00', amount: '100.01' }),
        settings,
      ),
    ).resolves.toEqual(expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }));
  });
  it('counts held, sent and unknown payments through the supplied daily total (AC3)', async () => {
    // Payment Processing sums FUNDS_HELD + SENT_TO_BILLER + UNKNOWN + COMPLETED into dailyTotal.
    const heldSentUnknown = ['1600.00', '1600.00', '1600.00']
      .reduce((sum, value) => sum.plus(value), new Decimal(0))
      .toFixed(2);
    await expect(
      rule.handle(context({ dailyTotal: heldSentUnknown, amount: '300.00' }), settings),
    ).resolves.toEqual(expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }));
  });
  it('uses exact decimals (no floating point drift)', async () => {
    await expect(
      rule.handle(context({ dailyTotal: '4999.90', amount: '0.10' }), settings),
    ).resolves.toEqual({ allowed: true });
  });
});

describe('VelocityRule (US-24 AC1)', () => {
  const rule = new VelocityRule();
  it('allows the 5th payment inside the window', async () => {
    await expect(rule.handle(context({ recentPaymentCount: 4 }), settings)).resolves.toEqual({
      allowed: true,
    });
  });
  it('rejects the 6th payment with VELOCITY_LIMIT and asks for a 10 minute block', async () => {
    const decision = await rule.handle(context({ recentPaymentCount: 5 }), settings);
    expect(decision).toEqual(
      expect.objectContaining({
        allowed: false,
        code: 'VELOCITY_LIMIT',
        velocityBlockUntil: new Date(now.getTime() + 10 * 60_000),
      }),
    );
  });
});

describe('payment chain order', () => {
  const chain = buildPaymentChain();
  it('passes a normal payment', async () => {
    await expect(chain.handle(context(), settings)).resolves.toEqual({ allowed: true });
  });
  it('checks a manual block before anything else', async () => {
    const decision = await chain.handle(
      context({
        accountStatus: 'BLOCKED',
        blockedUntil: new Date(now.getTime() + 1000),
        amount: '1.00',
        recentPaymentCount: 9,
      }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ code: 'ACCOUNT_BLOCKED' }));
  });
  it('checks an active velocity block before amounts and new velocity trips', async () => {
    const decision = await chain.handle(
      context({
        blockedUntil: new Date(now.getTime() + 1000),
        amount: '1.00',
        recentPaymentCount: 9,
      }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ code: 'VELOCITY_LIMIT' }));
    expect(decision).not.toHaveProperty('velocityBlockUntil');
  });
  it('trips velocity even when the 6th payment would also break an amount rule', async () => {
    const decision = await chain.handle(
      context({ amount: '1.00', recentPaymentCount: 5 }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ code: 'VELOCITY_LIMIT' }));
  });
  it('checks the amount range before the daily limit', async () => {
    const decision = await chain.handle(
      context({ amount: '10000.01', dailyTotal: '4999.00' }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ code: 'AMOUNT_ABOVE_MAXIMUM' }));
  });
  it('ends with the daily limit', async () => {
    const decision = await chain.handle(
      context({ amount: '300.00', dailyTotal: '4800.00' }),
      settings,
    );
    expect(decision).toEqual(expect.objectContaining({ code: 'DAILY_LIMIT_EXCEEDED' }));
  });
});

describe('top-up chain', () => {
  const chain = buildTopUpChain();
  it('ignores payment limits and only checks blocks', async () => {
    await expect(
      chain.handle(context({ amount: '999999.00', recentPaymentCount: 99 }), settings),
    ).resolves.toEqual({ allowed: true });
    await expect(chain.handle(context({ accountStatus: 'BLOCKED' }), settings)).resolves.toEqual(
      expect.objectContaining({ code: 'ACCOUNT_BLOCKED' }),
    );
    await expect(
      chain.handle(context({ blockedUntil: new Date(now.getTime() + 1) }), settings),
    ).resolves.toEqual(expect.objectContaining({ code: 'VELOCITY_LIMIT' }));
  });
});

describe('startOfCairoDay (US-23 AC4)', () => {
  it('returns 22:00 UTC of the previous day in winter (UTC+2)', () => {
    expect(startOfCairoDay(new Date('2026-12-18T10:00:00.000Z')).toISOString()).toBe(
      '2026-12-17T22:00:00.000Z',
    );
  });
  it('switches day exactly at Cairo midnight', () => {
    expect(startOfCairoDay(new Date('2026-12-17T21:59:59.999Z')).toISOString()).toBe(
      '2026-12-16T22:00:00.000Z',
    );
    expect(startOfCairoDay(new Date('2026-12-17T22:00:00.000Z')).toISOString()).toBe(
      '2026-12-17T22:00:00.000Z',
    );
  });
  it('handles summer time (UTC+3)', () => {
    expect(startOfCairoDay(new Date('2026-07-01T12:00:00.000Z')).toISOString()).toBe(
      '2026-06-30T21:00:00.000Z',
    );
  });
});

describe('parseFraudSettings', () => {
  const rows = [
    { key: 'DAILY_LIMIT_BASIC', value: '5000.00' },
    { key: 'DAILY_LIMIT_VERIFIED', value: '30000.00' },
    { key: 'PAYMENT_MIN_AMOUNT', value: '5.00' },
    { key: 'PAYMENT_MAX_AMOUNT', value: '10000.00' },
    { key: 'VELOCITY_MAX_PAYMENTS', value: '5' },
    { key: 'VELOCITY_WINDOW_SECONDS', value: '60' },
    { key: 'VELOCITY_BLOCK_MINUTES', value: '10' },
  ];
  it('parses the business_settings rows', () => {
    const parsed = parseFraudSettings(rows);
    expect(parsed.dailyLimitBasic.toFixed(2)).toBe('5000.00');
    expect(parsed.velocityMaxPayments).toBe(5);
  });
  it('fails loudly when a setting is missing or invalid', () => {
    expect(() => parseFraudSettings(rows.slice(1))).toThrow('DAILY_LIMIT_BASIC');
    expect(() =>
      parseFraudSettings(
        rows.map((row) => (row.key === 'VELOCITY_MAX_PAYMENTS' ? { ...row, value: 'x' } : row)),
      ),
    ).toThrow('VELOCITY_MAX_PAYMENTS');
  });
});
