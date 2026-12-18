export const BILLER_TIMEOUT_PROVIDER = Symbol('BILLER_TIMEOUT_PROVIDER');

export const DEFAULT_BILLER_TIMEOUT_MS = 10_000;

/** Supplies the live-biller timeout (business setting BILLER_TIMEOUT_SECONDS). */
export interface BillerTimeoutProvider {
  getTimeoutMs(): Promise<number>;
}
