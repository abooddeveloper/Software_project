import { InvalidPaymentTransitionError, nextStatus, isFinal } from './payment-state';

// US-13: payments move only along the transition table in requirements section 3.4.
describe('payment state machine', () => {
  it.each([
    ['INITIATED', 'FUNDS_HELD_OK', 'FUNDS_HELD'],
    ['INITIATED', 'REJECT', 'REJECTED'],
    ['FUNDS_HELD', 'SEND_TO_BILLER', 'SENT_TO_BILLER'],
    ['SENT_TO_BILLER', 'BILLER_CONFIRMED', 'COMPLETED'],
    ['SENT_TO_BILLER', 'BILLER_REFUSED', 'FAILED'],
    ['SENT_TO_BILLER', 'BILLER_NO_ANSWER', 'UNKNOWN'],
    ['UNKNOWN', 'BILLER_CONFIRMED', 'COMPLETED'],
    ['UNKNOWN', 'BILLER_REFUSED', 'FAILED'],
    ['FAILED', 'HOLD_RELEASED', 'REFUNDED'],
    ['COMPLETED', 'SUPPORT_REFUND', 'REFUNDED'],
  ] as const)('%s + %s -> %s', (from, event, to) => {
    expect(nextStatus(from, event)).toBe(to);
  });

  it('refuses events that are not in the table and keeps the state (AC1)', () => {
    expect(() => nextStatus('INITIATED', 'BILLER_CONFIRMED')).toThrow(
      InvalidPaymentTransitionError,
    );
    expect(() => nextStatus('FUNDS_HELD', 'HOLD_RELEASED')).toThrow(InvalidPaymentTransitionError);
  });

  it('treats REJECTED and REFUNDED as final (AC2)', () => {
    for (const event of [
      'BILLER_CONFIRMED',
      'BILLER_REFUSED',
      'SUPPORT_REFUND',
      'HOLD_RELEASED',
    ] as const) {
      expect(() => nextStatus('REJECTED', event)).toThrow(InvalidPaymentTransitionError);
      expect(() => nextStatus('REFUNDED', event)).toThrow(InvalidPaymentTransitionError);
    }
    expect(isFinal('REJECTED')).toBe(true);
    expect(isFinal('REFUNDED')).toBe(true);
  });

  it('only lets a COMPLETED payment move by a support-approved refund (AC2)', () => {
    expect(() => nextStatus('COMPLETED', 'BILLER_REFUSED')).toThrow(InvalidPaymentTransitionError);
    expect(() => nextStatus('COMPLETED', 'BILLER_CONFIRMED')).toThrow(
      InvalidPaymentTransitionError,
    );
  });

  it('never refunds an UNKNOWN payment directly (AC3)', () => {
    expect(() => nextStatus('UNKNOWN', 'HOLD_RELEASED')).toThrow(InvalidPaymentTransitionError);
    expect(() => nextStatus('UNKNOWN', 'SUPPORT_REFUND')).toThrow(InvalidPaymentTransitionError);
  });
});
