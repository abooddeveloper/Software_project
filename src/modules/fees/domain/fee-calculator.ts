// Placeholder so the specs compile; behaviour is implemented in the next commit (TDD).
export type FeeRuleConfig = unknown;
export function createFeeStrategy(_rule: FeeRuleConfig): { calculate(amount: string): string } {
  throw new Error('not implemented');
}
export function quoteFee(_input: unknown): unknown {
  throw new Error('not implemented');
}
export function calculateAgentCommission(_fee: string, _rate: string): string {
  throw new Error('not implemented');
}
export function roundMoney(_value: string): string {
  throw new Error('not implemented');
}
export function validateFeeRule(_rule: FeeRuleConfig): void {
  throw new Error('not implemented');
}
