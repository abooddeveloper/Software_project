import type { PaymentStatusValue } from '../../../shared/interfaces/payment-events.interface.js';

export type NotificationTemplateCode =
  | 'PAYMENT_COMPLETED'
  | 'PAYMENT_FAILED'
  | 'PAYMENT_REFUNDED'
  | 'PAYMENT_UNKNOWN'
  | 'PAYMENT_REJECTED'
  | 'WALLET_TOPPED_UP';

export type TemplateVariables = Partial<
  Record<'biller' | 'amount' | 'fee' | 'total' | 'reference' | 'reason', string>
>;

/** Payment statuses the customer is told about, and the template used for each. */
export function templateCodeForPaymentStatus(
  status: PaymentStatusValue,
): NotificationTemplateCode | null {
  switch (status) {
    case 'COMPLETED':
      return 'PAYMENT_COMPLETED';
    case 'FAILED':
      return 'PAYMENT_FAILED';
    case 'REFUNDED':
      return 'PAYMENT_REFUNDED';
    case 'UNKNOWN':
      return 'PAYMENT_UNKNOWN';
    case 'REJECTED':
      return 'PAYMENT_REJECTED';
    default:
      return null;
  }
}

/**
 * Fills `{{name}}` placeholders. Unknown or missing values become '-' so a message
 * never shows a raw placeholder to the customer.
 */
export function renderTemplate(body: string, variables: TemplateVariables): string {
  return body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_match, name: string) => {
    const value = variables[name as keyof TemplateVariables];
    return value === undefined || value === '' ? '-' : value;
  });
}
