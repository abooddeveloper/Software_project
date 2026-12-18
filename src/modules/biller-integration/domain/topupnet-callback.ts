import { mapTopUpNetError } from './refusal-codes.js';

export interface NormalizedCallback {
  paymentReference: string;
  outcome: 'CONFIRMED' | 'REFUSED';
  billerReference?: string;
  refusalCode?: string;
  refusalReason?: string;
}

/** Parses TopUpNet's callback body; returns undefined when it is not a valid final result. */
export function parseTopUpNetCallback(rawBody: Buffer): NormalizedCallback | undefined {
  let body: unknown;
  try {
    body = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return undefined;
  }
  if (typeof body !== 'object' || body === null) return undefined;
  const { reference, transactionId, status, errorCode, errorMessage } = body as Record<
    string,
    unknown
  >;
  if (typeof reference !== 'string' || reference.length === 0 || reference.length > 80) {
    return undefined;
  }
  const billerReference = typeof transactionId === 'string' ? transactionId : undefined;

  if (status === 'success') {
    return { paymentReference: reference, outcome: 'CONFIRMED', billerReference };
  }
  if (status === 'failed') {
    const refusal = mapTopUpNetError(
      typeof errorCode === 'string' ? errorCode : undefined,
      typeof errorMessage === 'string' ? errorMessage : undefined,
    );
    return { paymentReference: reference, outcome: 'REFUSED', billerReference, ...refusal };
  }
  return undefined;
}
