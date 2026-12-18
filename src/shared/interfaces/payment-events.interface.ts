/**
 * Contracts Payment Processing exposes to Notifications and Reconciliation.
 * Payment Processing implements them; consumers depend only on these shapes.
 */
export const PAYMENT_EVENT_STREAM = Symbol('PAYMENT_EVENT_STREAM');
export const PAYMENT_RECONCILIATION_PORT = Symbol('PAYMENT_RECONCILIATION_PORT');

export type PaymentStatusValue =
  | 'INITIATED'
  | 'FUNDS_HELD'
  | 'SENT_TO_BILLER'
  | 'COMPLETED'
  | 'FAILED'
  | 'UNKNOWN'
  | 'REJECTED'
  | 'REFUNDED';

/** Published after commit whenever a payment changes state. */
export interface PaymentStatusChangedEvent {
  eventId: string;
  name: 'PaymentStatusChanged';
  occurredAt: string;
  payload: {
    paymentReference: string;
    payerUserId: string;
    agentUserId?: string;
    /** Phone number to receive the SMS receipt (customer's, or the walk-in customer's). */
    notifyPhone?: string;
    billerCode: string;
    billerName: string;
    amount: string;
    fee: string;
    total: string;
    fromStatus: PaymentStatusValue | null;
    toStatus: PaymentStatusValue;
    reasonCode?: string;
    reasonMessage?: string;
  };
}

export interface PaymentEventStream {
  subscribe(listener: (event: PaymentStatusChangedEvent) => Promise<void> | void): () => void;
}

export interface ReconcilablePayment {
  paymentReference: string;
  billerCode: string;
  amount: string;
  status: PaymentStatusValue;
  createdAt: string;
}

/** Used by Reconciliation to read payments and settle UNKNOWN ones from settlement files. */
export interface PaymentReconciliationPort {
  listPaymentsForBillerDay(billerCode: string, day: string): Promise<ReconcilablePayment[]>;
  confirmFromSettlement(paymentReference: string, billerReference: string): Promise<void>;
  failFromSettlement(paymentReference: string, reason: string): Promise<void>;
}
