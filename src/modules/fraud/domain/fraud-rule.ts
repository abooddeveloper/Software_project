import type {
  FraudCheckContext,
  FraudDecision,
} from '../../../shared/interfaces/fraud.interface.js';
import type { FraudSettings } from './fraud-settings.js';

/** A rule's decision; a tripped velocity rule also says until when the account is blocked. */
export type FraudRuleOutcome = FraudDecision & { velocityBlockUntil?: Date };

/** Chain of Responsibility link: rejects or hands the context to the next rule. */
export abstract class FraudRule {
  private next: FraudRule | null = null;

  setNext(rule: FraudRule): FraudRule {
    this.next = rule;
    return rule;
  }

  async handle(context: FraudCheckContext, settings: FraudSettings): Promise<FraudRuleOutcome> {
    const outcome = this.check(context, settings);
    if (outcome) return outcome;
    return this.next ? this.next.handle(context, settings) : { allowed: true };
  }

  /** Return a rejection, or null to pass the context on. */
  protected abstract check(
    context: FraudCheckContext,
    settings: FraudSettings,
  ): FraudRuleOutcome | null;
}

/** Links the rules in the given order and returns the head of the chain. */
export function linkRules(rules: FraudRule[]): FraudRule {
  const [head, ...rest] = rules;
  rest.reduce((previous, rule) => previous.setNext(rule), head);
  return head;
}
