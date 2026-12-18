import type {
  BillInquiryRequest,
  BillInquiryResult,
  BillerPaymentRequest,
  BillerPaymentResult,
  BillerStatusResult,
} from '../../../shared/interfaces/biller-gateway.interface.js';

/** Per-call context given to an adapter; the signal is aborted when the biller timeout passes. */
export interface BillerCallContext {
  signal: AbortSignal;
}

/**
 * One adapter per biller (Adapter pattern). Each adapter hides its biller's protocol and
 * returns the normalized shapes of the BillerGateway contract. Adapters throw
 * BillerUnavailableError (or let network errors propagate) when the biller gives no usable
 * answer; the gateway turns those into NO_ANSWER / UNAVAILABLE.
 */
export interface BillerAdapter {
  readonly billerCode: string;
  inquire(request: BillInquiryRequest, context: BillerCallContext): Promise<BillInquiryResult>;
  pay(request: BillerPaymentRequest, context: BillerCallContext): Promise<BillerPaymentResult>;
  queryStatus(paymentReference: string, context: BillerCallContext): Promise<BillerStatusResult>;
}

/** The biller was unreachable, answered 5xx, or answered something we cannot interpret. */
export class BillerUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BillerUnavailableError';
  }
}
