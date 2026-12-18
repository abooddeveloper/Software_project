import type { FraudCheckContext } from '../../../../shared/interfaces/fraud.interface.js';
import { FraudRule, type FraudRuleOutcome } from '../fraud-rule.js';
import type { FraudSettings } from '../fraud-settings.js';

/** US-24 AC1: more than VELOCITY_MAX_PAYMENTS in the window rejects and blocks the account. */
export class VelocityRule extends FraudRule {
  protected check(context: FraudCheckContext, settings: FraudSettings): FraudRuleOutcome | null {
    if (context.recentPaymentCount < settings.velocityMaxPayments) return null;
    return {
      allowed: false,
      code: 'VELOCITY_LIMIT',
      message: `More than ${settings.velocityMaxPayments} payments in ${settings.velocityWindowSeconds} seconds; payments and top-ups are blocked for ${settings.velocityBlockMinutes} minutes`,
      velocityBlockUntil: new Date(context.now.getTime() + settings.velocityBlockMinutes * 60_000),
    };
  }
}
