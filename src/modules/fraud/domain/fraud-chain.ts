import { linkRules, type FraudRule } from './fraud-rule.js';
import { AmountRangeRule } from './rules/amount-range.rule.js';
import { BlockedAccountRule } from './rules/blocked-account.rule.js';
import { DailyLimitRule } from './rules/daily-limit.rule.js';
import { VelocityBlockActiveRule } from './rules/velocity-block-active.rule.js';
import { VelocityRule } from './rules/velocity.rule.js';

/**
 * Payment chain: manual block, active velocity block, velocity trip, amount range, daily limit.
 * Velocity runs before the amount rules because every attempt that reaches the fraud checks
 * counts towards velocity (Q-17), even one that a later rule would reject.
 */
export function buildPaymentChain(): FraudRule {
  return linkRules([
    new BlockedAccountRule(),
    new VelocityBlockActiveRule(),
    new VelocityRule(),
    new AmountRangeRule(),
    new DailyLimitRule(),
  ]);
}

/** Top-ups are only stopped by a manual or a velocity block (US-24 AC1b, US-25 AC1). */
export function buildTopUpChain(): FraudRule {
  return linkRules([new BlockedAccountRule(), new VelocityBlockActiveRule()]);
}
