import type { FraudCheckContext } from '../../../../shared/interfaces/fraud.interface.js';
import { FraudRule, type FraudRuleOutcome } from '../fraud-rule.js';

/** US-24 AC1b/AC2: while blocked_until is in the future, payments and top-ups are rejected. */
export class VelocityBlockActiveRule extends FraudRule {
  protected check(
    context: Pick<FraudCheckContext, 'blockedUntil' | 'now'>,
  ): FraudRuleOutcome | null {
    if (context.blockedUntil && context.blockedUntil.getTime() > context.now.getTime()) {
      return {
        allowed: false,
        code: 'VELOCITY_LIMIT',
        message: `Too many payments in a short time; try again after ${context.blockedUntil.toISOString()}`,
      };
    }
    return null;
  }
}
