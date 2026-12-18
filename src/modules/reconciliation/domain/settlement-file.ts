import { Decimal } from 'decimal.js';

export type SettlementStatus = 'PAID' | 'NOT_FOUND';

export interface SettlementRow {
  line: number;
  paymentReference: string;
  amount: Decimal;
  status: SettlementStatus;
  billerReference?: string;
}

export class SettlementFileError extends Error {
  constructor(
    message: string,
    readonly line?: number,
  ) {
    super(line ? `Line ${line}: ${message}` : message);
  }
}

const REQUIRED_HEADER = ['paymentReference', 'amount', 'status'];
const MAX_ROWS = 50_000;

/**
 * Parses a biller settlement CSV: `paymentReference,amount,status[,billerReference]`,
 * status PAID or NOT_FOUND, amounts as exact decimals with up to 2 places.
 */
export function parseSettlementCsv(csv: string): SettlementRow[] {
  const lines = csv
    .split(/\r?\n/)
    .map((text, index) => ({ text: text.trim(), line: index + 1 }))
    .filter((entry) => entry.text !== '');
  if (lines.length === 0) throw new SettlementFileError('The settlement file is empty');
  const header = lines[0].text.split(',').map((cell) => cell.trim());
  const hasBillerReference = header.length === 4 && header[3] === 'billerReference';
  if (
    REQUIRED_HEADER.some((name, index) => header[index] !== name) ||
    (header.length !== 3 && !hasBillerReference)
  ) {
    throw new SettlementFileError(
      `Header must be "${REQUIRED_HEADER.join(',')}" (optionally followed by ",billerReference")`,
      lines[0].line,
    );
  }
  if (lines.length - 1 > MAX_ROWS) {
    throw new SettlementFileError(`At most ${MAX_ROWS} rows are allowed`);
  }
  const seen = new Set<string>();
  return lines.slice(1).map(({ text, line }) => {
    const cells = text.split(',').map((cell) => cell.trim());
    if (cells.length !== header.length) {
      throw new SettlementFileError(`Expected ${header.length} columns`, line);
    }
    const [paymentReference, amount, status, billerReference] = cells;
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(paymentReference)) {
      throw new SettlementFileError('Invalid payment reference', line);
    }
    if (seen.has(paymentReference)) {
      throw new SettlementFileError(`Duplicate payment reference ${paymentReference}`, line);
    }
    seen.add(paymentReference);
    if (!/^\d{1,12}(\.\d{1,2})?$/.test(amount)) {
      throw new SettlementFileError('Amount must be a decimal with up to 2 places', line);
    }
    if (status !== 'PAID' && status !== 'NOT_FOUND') {
      throw new SettlementFileError('Status must be PAID or NOT_FOUND', line);
    }
    return {
      line,
      paymentReference,
      amount: new Decimal(amount),
      status,
      ...(billerReference ? { billerReference } : {}),
    };
  });
}
