/**
 * State pattern for the payment life cycle (requirements section 3.4).
 * Each state object knows which events it accepts; anything else is refused,
 * so a payment can never reach an impossible state.
 */
export type PaymentStatusName =
  | 'INITIATED'
  | 'FUNDS_HELD'
  | 'SENT_TO_BILLER'
  | 'COMPLETED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'REJECTED'
  | 'REFUNDED';

export type PaymentEventName =
  | 'FUNDS_HELD_OK'
  | 'REJECT'
  | 'SEND_TO_BILLER'
  | 'BILLER_CONFIRMED'
  | 'BILLER_REFUSED'
  | 'BILLER_NO_ANSWER'
  | 'HOLD_RELEASED'
  | 'SUPPORT_REFUND';

export class InvalidPaymentTransitionError extends Error {
  constructor(
    readonly from: PaymentStatusName,
    readonly event: PaymentEventName,
  ) {
    super(`Event ${event} is not allowed in state ${from}`);
  }
}

interface PaymentState {
  readonly name: PaymentStatusName;
  readonly final: boolean;
  on(event: PaymentEventName): PaymentStatusName;
}

abstract class BaseState implements PaymentState {
  abstract readonly name: PaymentStatusName;
  readonly final: boolean = false;
  protected abstract readonly transitions: Partial<Record<PaymentEventName, PaymentStatusName>>;

  on(event: PaymentEventName): PaymentStatusName {
    const next = this.transitions[event];
    if (!next) throw new InvalidPaymentTransitionError(this.name, event);
    return next;
  }
}

class InitiatedState extends BaseState {
  readonly name = 'INITIATED' as const;
  protected readonly transitions = { FUNDS_HELD_OK: 'FUNDS_HELD', REJECT: 'REJECTED' } as const;
}

class FundsHeldState extends BaseState {
  readonly name = 'FUNDS_HELD' as const;
  protected readonly transitions = { SEND_TO_BILLER: 'SENT_TO_BILLER' } as const;
}

class SentToBillerState extends BaseState {
  readonly name = 'SENT_TO_BILLER' as const;
  protected readonly transitions = {
    BILLER_CONFIRMED: 'COMPLETED',
    BILLER_REFUSED: 'FAILED',
    BILLER_NO_ANSWER: 'UNKNOWN',
  } as const;
}

/** UNKNOWN keeps the money held; it is never refunded automatically. */
class UnknownState extends BaseState {
  readonly name = 'UNKNOWN' as const;
  protected readonly transitions = {
    BILLER_CONFIRMED: 'COMPLETED',
    BILLER_REFUSED: 'FAILED',
  } as const;
}

class FailedState extends BaseState {
  readonly name = 'FAILED' as const;
  protected readonly transitions = { HOLD_RELEASED: 'REFUNDED' } as const;
}

/** COMPLETED is final except for the support-approved refund (FR-27, Q-11). */
class CompletedState extends BaseState {
  readonly name = 'COMPLETED' as const;
  protected readonly transitions = { SUPPORT_REFUND: 'REFUNDED' } as const;
}

class RejectedState extends BaseState {
  readonly name = 'REJECTED' as const;
  override readonly final = true;
  protected readonly transitions = {};
}

class RefundedState extends BaseState {
  readonly name = 'REFUNDED' as const;
  override readonly final = true;
  protected readonly transitions = {};
}

const STATES: Record<PaymentStatusName, PaymentState> = {
  INITIATED: new InitiatedState(),
  FUNDS_HELD: new FundsHeldState(),
  SENT_TO_BILLER: new SentToBillerState(),
  COMPLETED: new CompletedState(),
  FAILED: new FailedState(),
  UNKNOWN: new UnknownState(),
  REJECTED: new RejectedState(),
  REFUNDED: new RefundedState(),
};

export function nextStatus(from: PaymentStatusName, event: PaymentEventName): PaymentStatusName {
  return STATES[from].on(event);
}

export function isFinal(status: PaymentStatusName): boolean {
  return STATES[status].final;
}
