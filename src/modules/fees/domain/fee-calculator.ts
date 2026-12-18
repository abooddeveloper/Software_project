import { Decimal } from 'decimal.js';

/**
 * Fee rules are data (stored in the fee_rules table) and each kind maps to one
 * strategy. Adding a new kind means adding one strategy class, not editing callers.
 */
export type FeeRuleConfig =
  | { kind: 'FIXED'; amount: string }
  | { kind: 'PERCENTAGE'; percent: string; minimum: string }
  | { kind: 'TIERED'; tiers: ReadonlyArray<{ upTo: string | null; fee: string }> };

export interface FeeStrategy {
  calculate(amount: string): string;
}

export interface FeeQuote {
  amount: string;
  fee: string;
  total: string;
  promotionApplied: boolean;
}

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const RATE = /^\d{1,3}(\.\d{1,4})?$/;

export function roundMoney(value: Decimal.Value): string {
  return new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
}

class FixedFeeStrategy implements FeeStrategy {
  constructor(private readonly amount: string) {}
  calculate(): string {
    return roundMoney(this.amount);
  }
}

class PercentageFeeStrategy implements FeeStrategy {
  constructor(
    private readonly percent: string,
    private readonly minimum: string,
  ) {}
  calculate(amount: string): string {
    const fee = new Decimal(amount).mul(this.percent).div(100);
    return roundMoney(Decimal.max(fee, this.minimum));
  }
}

class TieredFeeStrategy implements FeeStrategy {
  constructor(private readonly tiers: ReadonlyArray<{ upTo: string | null; fee: string }>) {}
  calculate(amount: string): string {
    const value = new Decimal(amount);
    const tier = this.tiers.find(
      (candidate) => candidate.upTo === null || value.lte(candidate.upTo),
    );
    if (!tier) throw new Error('FEE_RULE_INVALID: no tier matches the amount');
    return roundMoney(tier.fee);
  }
}

export function createFeeStrategy(rule: FeeRuleConfig): FeeStrategy {
  switch (rule.kind) {
    case 'FIXED':
      return new FixedFeeStrategy(rule.amount);
    case 'PERCENTAGE':
      return new PercentageFeeStrategy(rule.percent, rule.minimum);
    case 'TIERED':
      return new TieredFeeStrategy(rule.tiers);
    default:
      throw new Error('FEE_RULE_INVALID: unknown fee rule kind');
  }
}

export function quoteFee(input: {
  amount: string;
  rule: FeeRuleConfig;
  promotionActive: boolean;
}): FeeQuote {
  const fee = input.promotionActive
    ? '0.00'
    : createFeeStrategy(input.rule).calculate(input.amount);
  return {
    amount: roundMoney(input.amount),
    fee,
    total: roundMoney(new Decimal(input.amount).plus(fee)),
    promotionApplied: input.promotionActive,
  };
}

export function calculateAgentCommission(fee: string, rate: string): string {
  return roundMoney(new Decimal(fee).mul(rate));
}

function invalid(reason: string): never {
  throw new Error(`FEE_RULE_INVALID: ${reason}`);
}

function assertMoney(value: unknown, label: string): void {
  if (typeof value !== 'string' || !MONEY.test(value))
    invalid(`${label} must be a non-negative amount`);
}

export function validateFeeRule(rule: FeeRuleConfig): void {
  if (!rule || typeof rule !== 'object') invalid('rule is required');
  switch (rule.kind) {
    case 'FIXED':
      assertMoney(rule.amount, 'amount');
      return;
    case 'PERCENTAGE':
      if (
        typeof rule.percent !== 'string' ||
        !RATE.test(rule.percent) ||
        new Decimal(rule.percent).gt(100)
      ) {
        invalid('percent must be between 0 and 100');
      }
      assertMoney(rule.minimum, 'minimum');
      return;
    case 'TIERED': {
      if (!Array.isArray(rule.tiers) || rule.tiers.length === 0)
        invalid('at least one tier is required');
      let previous: Decimal | undefined;
      rule.tiers.forEach((tier, index) => {
        assertMoney(tier.fee, 'tier fee');
        const last = index === rule.tiers.length - 1;
        if (last && tier.upTo !== null) invalid('the last tier must be open-ended (upTo: null)');
        if (!last) {
          assertMoney(tier.upTo, 'tier upTo');
          const bound = new Decimal(tier.upTo as string);
          if (previous && !bound.gt(previous)) invalid('tiers must be in ascending order');
          previous = bound;
        }
      });
      return;
    }
    default:
      invalid('unknown fee rule kind');
  }
}
