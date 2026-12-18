export const BILLER_CALLBACK_REPOSITORY = Symbol('BILLER_CALLBACK_REPOSITORY');

export interface BillerCallbackRecord {
  billerCode: string;
  paymentReference: string;
  outcome: 'CONFIRMED' | 'REFUSED';
  billerReference?: string;
  payload: unknown;
}

export interface BillerCallbackRepository {
  /** Stores the callback; returns false when the same (biller, reference, outcome) already exists. */
  recordIfNew(record: BillerCallbackRecord): Promise<boolean>;
}
