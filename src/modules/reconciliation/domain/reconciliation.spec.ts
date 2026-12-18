import type { ReconcilablePayment } from '../../../shared/interfaces/payment-events.interface.js';
import { planReconciliation } from './reconciliation-plan.js';
import { parseSettlementCsv } from './settlement-file.js';

function payment(
  paymentReference: string,
  status: ReconcilablePayment['status'],
  amount = '100.00',
): ReconcilablePayment {
  return {
    paymentReference,
    billerCode: 'ELECTROCO',
    amount,
    status,
    createdAt: '2026-12-17T08:00:00.000Z',
  };
}

describe('parseSettlementCsv', () => {
  it('parses rows with exact decimal amounts', () => {
    const rows = parseSettlementCsv(
      'paymentReference,amount,status\r\nPAY-1,100.10,PAID\n\nPAY-2,5,NOT_FOUND\n',
    );
    expect(rows.map((r) => [r.paymentReference, r.amount.toFixed(2), r.status])).toEqual([
      ['PAY-1', '100.10', 'PAID'],
      ['PAY-2', '5.00', 'NOT_FOUND'],
    ]);
  });
  it('accepts an optional billerReference column', () => {
    const [row] = parseSettlementCsv(
      'paymentReference,amount,status,billerReference\nPAY-1,1.00,PAID,EC-77',
    );
    expect(row.billerReference).toBe('EC-77');
  });
  it.each([
    ['', 'empty'],
    ['ref,amount,status\nPAY-1,1.00,PAID', 'Header'],
    ['paymentReference,amount,status\nPAY-1,1.001,PAID', 'Line 2: Amount'],
    ['paymentReference,amount,status\nPAY-1,-1,PAID', 'Amount'],
    ['paymentReference,amount,status\nPAY-1,1.00,SETTLED', 'Status'],
    ['paymentReference,amount,status\nPAY-1,1.00', 'columns'],
    ['paymentReference,amount,status\nPAY 1,1.00,PAID', 'reference'],
    ['paymentReference,amount,status\nPAY-1,1.00,PAID\nPAY-1,1.00,PAID', 'Line 3: Duplicate'],
  ])('rejects %j', (csv, message) => {
    expect(() => parseSettlementCsv(csv)).toThrow(message);
  });
});

describe('planReconciliation (US-30)', () => {
  const csv = (...lines: string[]) =>
    parseSettlementCsv(['paymentReference,amount,status', ...lines].join('\n'));

  it('matches a COMPLETED payment the biller settled with the same amount', () => {
    const plan = planReconciliation([payment('P1', 'COMPLETED')], csv('P1,100.00,PAID'));
    expect(plan).toEqual({ matched: ['P1'], actions: [], differences: [] });
  });

  it('flags a payment PayLink has as FAILED that the biller lists as PAID (AC1, HC-7)', () => {
    const plan = planReconciliation([payment('P1', 'FAILED')], csv('P1,100.00,PAID'));
    expect(plan.actions).toEqual([]);
    expect(plan.differences).toEqual([
      expect.objectContaining({
        type: 'STATUS_MISMATCH',
        paymentReference: 'P1',
        paylinkStatus: 'FAILED',
      }),
    ]);
  });

  it('confirms an UNKNOWN payment listed as PAID (AC2)', () => {
    const plan = planReconciliation(
      [payment('P1', 'UNKNOWN')],
      parseSettlementCsv('paymentReference,amount,status,billerReference\nP1,100.00,PAID,EC-1'),
    );
    expect(plan.actions).toEqual([
      expect.objectContaining({
        action: 'CONFIRM',
        paymentReference: 'P1',
        billerReference: 'EC-1',
      }),
    ]);
  });

  it('fails an UNKNOWN payment missing from the file or listed NOT_FOUND (AC3)', () => {
    const plan = planReconciliation(
      [payment('P1', 'UNKNOWN'), payment('P2', 'UNKNOWN')],
      csv('P2,100.00,NOT_FOUND'),
    );
    expect(plan.actions.map((a) => [a.action, a.paymentReference])).toEqual([
      ['FAIL', 'P1'],
      ['FAIL', 'P2'],
    ]);
  });

  it('flags a COMPLETED payment missing at the biller, never changing it (AC4)', () => {
    const plan = planReconciliation(
      [payment('P1', 'COMPLETED'), payment('P2', 'COMPLETED')],
      csv('P2,100.00,NOT_FOUND'),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.differences.map((d) => [d.type, d.paymentReference])).toEqual([
      ['MISSING_AT_BILLER', 'P1'],
      ['MISSING_AT_BILLER', 'P2'],
    ]);
  });

  it('flags amount mismatches and does not auto-confirm an UNKNOWN with a different amount (AC4)', () => {
    const plan = planReconciliation(
      [payment('P1', 'COMPLETED'), payment('P2', 'UNKNOWN')],
      csv('P1,99.99,PAID', 'P2,100.01,PAID'),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.differences).toEqual([
      expect.objectContaining({
        type: 'AMOUNT_MISMATCH',
        paymentReference: 'P1',
        billerAmount: '99.99',
        paylinkAmount: '100.00',
      }),
      expect.objectContaining({ type: 'AMOUNT_MISMATCH', paymentReference: 'P2' }),
    ]);
  });

  it('flags biller rows PayLink does not know (missing at PayLink)', () => {
    const plan = planReconciliation([], csv('X9,10.00,PAID', 'X8,10.00,NOT_FOUND'));
    expect(plan.differences).toEqual([
      expect.objectContaining({
        type: 'MISSING_AT_PAYLINK',
        paymentReference: 'X9',
        billerAmount: '10.00',
      }),
    ]);
  });

  it('treats unpaid terminal payments as matched and ignores in-flight ones unless PAID', () => {
    const plan = planReconciliation(
      [
        payment('P1', 'REJECTED'),
        payment('P2', 'REFUNDED'),
        payment('P3', 'SENT_TO_BILLER'),
        payment('P4', 'FUNDS_HELD'),
      ],
      csv('P2,100.00,NOT_FOUND', 'P4,100.00,PAID'),
    );
    expect(plan.matched).toEqual(['P1', 'P2']);
    expect(plan.differences).toEqual([
      expect.objectContaining({ type: 'STATUS_MISMATCH', paymentReference: 'P4' }),
    ]);
  });
});
