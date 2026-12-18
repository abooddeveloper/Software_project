import { Decimal } from 'decimal.js';
import type { FraudCheckContext } from '../../../../shared/interfaces/fraud.interface.js';
import { FraudRule, type FraudRuleOutcome } from '../fraud-rule.js';
import type { FraudSettings } from '../fraud-settings.js';

/** US-23 AC2/AC3: today's total plus this payment must not exceed the level's daily limit. */
export class DailyLimitRule extends FraudRule {
  protected check(context: FraudCheckContext, settings: FraudSettings): FraudRuleOutcome | null {
    const limit =
      context.verificationLevel === 'VERIFIED'
        ? settings.dailyLimitVerified
        : settings.dailyLimitBasic;
    const projected = new Decimal(context.dailyTotal).plus(context.amount);
    if (projected.lessThanOrEqualTo(limit)) return null;
    const remaining = Decimal.max(limit.minus(context.dailyTotal), 0);
    return {
      allowed: false,
      code: 'DAILY_LIMIT_EXCEEDED',
      message: `Daily limit of ${limit.toFixed(2)} EGP exceeded; ${remaining.toFixed(2)} EGP left today`,
    };
  }
}
