import { Decimal } from 'decimal.js';
import type { FraudCheckContext } from '../../../../shared/interfaces/fraud.interface.js';
import { FraudRule, type FraudRuleOutcome } from '../fraud-rule.js';
import type { FraudSettings } from '../fraud-settings.js';

/** US-23 AC1: the bill amount (fee excluded) must be within the configured min and max. */
export class AmountRangeRule extends FraudRule {
  protected check(context: FraudCheckContext, settings: FraudSettings): FraudRuleOutcome | null {
    const amount = new Decimal(context.amount);
    if (amount.lessThan(settings.minAmount)) {
      return {
        allowed: false,
        code: 'AMOUNT_BELOW_MINIMUM',
        message: `The minimum payment is ${settings.minAmount.toFixed(2)} EGP`,
      };
    }
    if (amount.greaterThan(settings.maxAmount)) {
      return {
        allowed: false,
        code: 'AMOUNT_ABOVE_MAXIMUM',
        message: `The maximum payment is ${settings.maxAmount.toFixed(2)} EGP`,
      };
    }
    return null;
  }
}
