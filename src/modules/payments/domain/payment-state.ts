export type PaymentStatusName = string;
export type PaymentEventName = string;
export class InvalidPaymentTransitionError extends Error {}
export function nextStatus(_from: PaymentStatusName, _event: PaymentEventName): PaymentStatusName {
  throw new Error('not implemented');
}
export function isFinal(_status: PaymentStatusName): boolean {
  throw new Error('not implemented');
}
