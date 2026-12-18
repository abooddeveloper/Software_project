/**
 * Contract between Payment Processing and Biller Integration.
 * Payment Processing only sees these normalized shapes; each biller adapter hides
 * its own protocol (REST JSON, SOAP-style XML, asynchronous callbacks).
 */
export const BILLER_GATEWAY = Symbol('BILLER_GATEWAY');
export const BILLER_CALLBACK_STREAM = Symbol('BILLER_CALLBACK_STREAM');

export interface BillInquiryRequest {
  billerCode: string;
  serviceCode: string;
  fields: Readonly<Record<string, string>>;
}

export type BillInquiryResult =
  | { status: 'FOUND'; amount: string; billReference: string; customerName?: string }
  | { status: 'NOT_FOUND'; reason: string }
  | { status: 'UNAVAILABLE'; reason: string };

export interface BillerPaymentRequest {
  billerCode: string;
  serviceCode: string;
  /** Unique PayLink reference; billers use it to detect duplicates. */
  paymentReference: string;
  amount: string;
  fields: Readonly<Record<string, string>>;
}

/**
 * CONFIRMED / REFUSED are final answers. ACCEPTED means an asynchronous biller
 * (TopUpNet) took the request and will call back. NO_ANSWER means timeout or outage.
 */
export type BillerPaymentResult =
  | { outcome: 'CONFIRMED'; billerReference: string }
  | { outcome: 'REFUSED'; refusalCode: string; refusalReason: string }
  | { outcome: 'ACCEPTED'; billerReference?: string }
  | { outcome: 'NO_ANSWER'; reason: string };

export type BillerStatusResult =
  | { outcome: 'CONFIRMED'; billerReference: string }
  | { outcome: 'REFUSED'; refusalCode: string; refusalReason: string }
  | { outcome: 'NOT_FOUND' }
  | { outcome: 'NO_ANSWER'; reason: string };

export interface BillerGateway {
  inquire(request: BillInquiryRequest): Promise<BillInquiryResult>;
  pay(request: BillerPaymentRequest): Promise<BillerPaymentResult>;
  queryStatus(billerCode: string, paymentReference: string): Promise<BillerStatusResult>;
}

/** Published by Biller Integration after a verified, de-duplicated callback. */
export interface BillerCallbackEvent {
  billerCode: string;
  paymentReference: string;
  outcome: 'CONFIRMED' | 'REFUSED';
  billerReference?: string;
  refusalCode?: string;
  refusalReason?: string;
  receivedAt: string;
}

export interface BillerCallbackStream {
  subscribe(listener: (event: BillerCallbackEvent) => Promise<void> | void): () => void;
}
