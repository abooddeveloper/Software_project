import { Decimal } from 'decimal.js';
import type { ReconcilablePayment } from '../../../shared/interfaces/payment-events.interface.js';
import type { SettlementRow } from './settlement-file.js';

export type DifferenceType =
  'MISSING_AT_BILLER' | 'MISSING_AT_PAYLINK' | 'AMOUNT_MISMATCH' | 'STATUS_MISMATCH';

export interface PlannedDifference {
  type: DifferenceType;
  paymentReference: string;
  paylinkStatus: string | null;
  paylinkAmount: string | null;
  billerStatus: string | null;
  billerAmount: string | null;
  note: string;
}

export interface PlannedSettlementAction {
  action: 'CONFIRM' | 'FAIL';
  paymentReference: string;
  paylinkAmount: string;
  billerStatus: string | null;
  billerAmount: string | null;
  billerReference?: string;
  reason: string;
}

export interface ReconciliationPlan {
  matched: string[];
  actions: PlannedSettlementAction[];
  differences: PlannedDifference[];
}

const IN_FLIGHT = new Set(['INITIATED', 'FUNDS_HELD', 'SENT_TO_BILLER']);

/**
 * Compares PayLink's payments for a biller and day with the biller's settlement rows (US-30).
 * Only UNKNOWN payments are settled automatically; everything else that disagrees is flagged
 * for support (Q-13, Q-16). COMPLETED payments are never changed.
 */
export function planReconciliation(
  payments: ReconcilablePayment[],
  rows: SettlementRow[],
): ReconciliationPlan {
  const plan: ReconciliationPlan = { matched: [], actions: [], differences: [] };
  const rowsByReference = new Map(rows.map((row) => [row.paymentReference, row]));
  const known = new Set<string>();

  for (const payment of payments) {
    known.add(payment.paymentReference);
    const row = rowsByReference.get(payment.paymentReference);
    const ours = new Decimal(payment.amount);
    const base = {
      paymentReference: payment.paymentReference,
      paylinkStatus: payment.status,
      paylinkAmount: ours.toFixed(2),
      billerStatus: row?.status ?? null,
      billerAmount: row ? row.amount.toFixed(2) : null,
    };
    const paidAtBiller = row?.status === 'PAID';

    if (paidAtBiller && !row.amount.equals(ours)) {
      plan.differences.push({
        ...base,
        type: 'AMOUNT_MISMATCH',
        note: `Biller settled ${row.amount.toFixed(2)} but PayLink has ${ours.toFixed(2)} (${payment.status})`,
      });
      continue;
    }

    switch (payment.status) {
      case 'COMPLETED':
        if (paidAtBiller) plan.matched.push(payment.paymentReference);
        else
          plan.differences.push({
            ...base,
            type: 'MISSING_AT_BILLER',
            note: row
              ? 'PayLink completed this payment but the biller reports NOT_FOUND'
              : 'PayLink completed this payment but it is missing from the settlement file',
          });
        break;
      case 'UNKNOWN':
        plan.actions.push(
          paidAtBiller
            ? {
                ...base,
                action: 'CONFIRM',
                paylinkAmount: base.paylinkAmount,
                billerReference: row.billerReference,
                reason: 'Listed as PAID in the biller settlement file',
              }
            : {
                ...base,
                action: 'FAIL',
                paylinkAmount: base.paylinkAmount,
                reason: row
                  ? 'Biller settlement file reports NOT_FOUND'
                  : 'Missing from the biller settlement file covering its date',
              },
        );
        break;
      default:
        if (paidAtBiller) {
          plan.differences.push({
            ...base,
            type: 'STATUS_MISMATCH',
            note: IN_FLIGHT.has(payment.status)
              ? `Biller reports PAID while PayLink still has ${payment.status}`
              : `Biller reports PAID but PayLink has ${payment.status}; review before any money moves`,
          });
        } else if (!IN_FLIGHT.has(payment.status)) {
          plan.matched.push(payment.paymentReference);
        }
    }
  }

  for (const row of rows) {
    if (known.has(row.paymentReference) || row.status !== 'PAID') continue;
    plan.differences.push({
      type: 'MISSING_AT_PAYLINK',
      paymentReference: row.paymentReference,
      paylinkStatus: null,
      paylinkAmount: null,
      billerStatus: row.status,
      billerAmount: row.amount.toFixed(2),
      note: 'The biller settled a payment PayLink has no record of for this biller and day',
    });
  }
  return plan;
}
