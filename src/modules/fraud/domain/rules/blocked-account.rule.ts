import type { FraudCheckContext } from '../../../../shared/interfaces/fraud.interface.js';
import { FraudRule, type FraudRuleOutcome } from '../fraud-rule.js';

/** US-25: an account blocked by support cannot pay or top up. */
export class BlockedAccountRule extends FraudRule {
  protected check(context: Pick<FraudCheckContext, 'accountStatus'>): FraudRuleOutcome | null {
    return context.accountStatus === 'BLOCKED'
      ? { allowed: false, code: 'ACCOUNT_BLOCKED', message: 'This account is blocked' }
      : null;
  }
}
