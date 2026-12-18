import {
  calculateAgentCommission,
  createFeeStrategy,
  quoteFee,
  roundMoney,
  validateFeeRule,
} from './fee-calculator';

// US-21: fees follow the business rules in requirements section 3.3.
const electricity = { kind: 'FIXED', amount: '2.50' } as const;
const mobile = { kind: 'PERCENTAGE', percent: '1.5', minimum: '1.00' } as const;
const internet = {
  kind: 'TIERED',
  tiers: [
    { upTo: '200.00', fee: '2.00' },
    { upTo: null, fee: '4.00' },
  ],
} as const;

describe('fee strategies', () => {
  it('charges a fixed 2.50 for electricity and water whatever the amount (AC1)', () => {
    expect(createFeeStrategy(electricity).calculate('5.00')).toBe('2.50');
    expect(createFeeStrategy(electricity).calculate('9999.99')).toBe('2.50');
  });

  it('charges 1.5% for mobile top-ups with a 1.00 minimum (AC2)', () => {
    expect(createFeeStrategy(mobile).calculate('100.00')).toBe('1.50');
    expect(createFeeStrategy(mobile).calculate('50.00')).toBe('1.00');
  });

  it('uses the internet tiers at the 200.00 boundary (AC3)', () => {
    expect(createFeeStrategy(internet).calculate('200.00')).toBe('2.00');
    expect(createFeeStrategy(internet).calculate('200.01')).toBe('4.00');
  });

  it('rounds half-up to 0.01 with exact decimals (AC5)', () => {
    expect(roundMoney('0.005')).toBe('0.01');
    expect(roundMoney('1.234')).toBe('1.23');
    // 1.5% of 123.30 = 1.8495 -> 1.85
    expect(createFeeStrategy(mobile).calculate('123.30')).toBe('1.85');
  });
});

describe('fee quote', () => {
  it('returns amount, fee and total for an inquiry (US-10 AC1)', () => {
    expect(quoteFee({ amount: '350.00', rule: electricity, promotionActive: false })).toEqual({
      amount: '350.00',
      fee: '2.50',
      total: '352.50',
      promotionApplied: false,
    });
  });

  it('makes the fee zero while a promotion is active (AC4, US-10 AC3)', () => {
    expect(quoteFee({ amount: '350.00', rule: electricity, promotionActive: true })).toEqual({
      amount: '350.00',
      fee: '0.00',
      total: '350.00',
      promotionApplied: true,
    });
  });
});

describe('agent commission', () => {
  it('pays 40% of the 2.50 fee as 1.00 (US-16 AC2)', () => {
    expect(calculateAgentCommission('2.50', '0.40')).toBe('1.00');
  });

  it('pays nothing when the fee is zero', () => {
    expect(calculateAgentCommission('0.00', '0.40')).toBe('0.00');
  });
});

describe('fee rule validation (US-22 AC3)', () => {
  it('rejects negative fees', () => {
    expect(() => validateFeeRule({ kind: 'FIXED', amount: '-1.00' })).toThrow('FEE_RULE_INVALID');
  });

  it('rejects tiers that are not in ascending order or lack an open last tier', () => {
    expect(() =>
      validateFeeRule({
        kind: 'TIERED',
        tiers: [
          { upTo: '300.00', fee: '2.00' },
          { upTo: '200.00', fee: '4.00' },
        ],
      }),
    ).toThrow('FEE_RULE_INVALID');
  });

  it('accepts the rules from the requirements', () => {
    expect(() => validateFeeRule(electricity)).not.toThrow();
    expect(() => validateFeeRule(mobile)).not.toThrow();
    expect(() => validateFeeRule(internet)).not.toThrow();
  });
});
