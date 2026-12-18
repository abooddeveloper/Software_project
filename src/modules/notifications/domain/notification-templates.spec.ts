import { renderTemplate, templateCodeForPaymentStatus } from './notification-templates.js';

describe('notification templates', () => {
  it('renders biller, amount, fee, total, reference and reason', () => {
    const text = renderTemplate(
      'Paid {{biller}} {{amount}} + {{fee}} = {{total}} ({{ reference }}) {{reason}}',
      {
        biller: 'ElectroCo',
        amount: '100.00',
        fee: '2.50',
        total: '102.50',
        reference: 'PAY-1',
        reason: 'ok',
      },
    );
    expect(text).toBe('Paid ElectroCo 100.00 + 2.50 = 102.50 (PAY-1) ok');
  });

  it('never leaks a raw placeholder', () => {
    expect(renderTemplate('Reason: {{reason}} {{unknown}}', {})).toBe('Reason: - -');
  });

  it.each([
    ['COMPLETED', 'PAYMENT_COMPLETED'],
    ['FAILED', 'PAYMENT_FAILED'],
    ['REFUNDED', 'PAYMENT_REFUNDED'],
    ['UNKNOWN', 'PAYMENT_UNKNOWN'],
    ['REJECTED', 'PAYMENT_REJECTED'],
    ['FUNDS_HELD', null],
    ['SENT_TO_BILLER', null],
    ['INITIATED', null],
  ] as const)('maps %s to %s', (status, code) => {
    expect(templateCodeForPaymentStatus(status)).toBe(code);
  });
});
