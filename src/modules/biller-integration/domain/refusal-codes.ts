/** Normalized refusal codes shared by all biller adapters. */
export type RefusalCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'ACCOUNT_CLOSED'
  | 'AMOUNT_MISMATCH'
  | 'INVALID_MOBILE_NUMBER'
  | 'INVALID_REQUEST'
  | 'REFUSED_BY_BILLER'
  | 'UNKNOWN_BILLER';

export interface Refusal {
  refusalCode: RefusalCode;
  refusalReason: string;
}

const AQUACO_CODES: Readonly<Record<string, Refusal>> = {
  E100: {
    refusalCode: 'ACCOUNT_NOT_FOUND',
    refusalReason: 'The water account number was not found',
  },
  E101: { refusalCode: 'ACCOUNT_CLOSED', refusalReason: 'The water account is closed' },
  E205: {
    refusalCode: 'AMOUNT_MISMATCH',
    refusalReason: 'The amount does not match the water bill',
  },
  E301: { refusalCode: 'REFUSED_BY_BILLER', refusalReason: 'AquaCo refused the payment' },
  E900: { refusalCode: 'INVALID_REQUEST', refusalReason: 'AquaCo could not read the request' },
};

const ELECTROCO_CODES: Readonly<Record<string, Refusal>> = {
  METER_NOT_FOUND: {
    refusalCode: 'ACCOUNT_NOT_FOUND',
    refusalReason: 'The electricity meter number was not found',
  },
  AMOUNT_MISMATCH: {
    refusalCode: 'AMOUNT_MISMATCH',
    refusalReason: 'The amount does not match the electricity bill',
  },
  PAYMENT_REJECTED: {
    refusalCode: 'REFUSED_BY_BILLER',
    refusalReason: 'ElectroCo refused the payment',
  },
  INVALID_REQUEST: {
    refusalCode: 'INVALID_REQUEST',
    refusalReason: 'ElectroCo could not read the request',
  },
};

const TOPUPNET_CODES: Readonly<Record<string, Refusal>> = {
  TN_REFUSED: {
    refusalCode: 'REFUSED_BY_BILLER',
    refusalReason: 'The mobile operator refused the top-up',
  },
  TN_INVALID_MSISDN: {
    refusalCode: 'INVALID_MOBILE_NUMBER',
    refusalReason: 'The mobile number is not active',
  },
  TN_BAD_REQUEST: {
    refusalCode: 'INVALID_REQUEST',
    refusalReason: 'TopUpNet could not read the request',
  },
};

export function mapAquaCoResultCode(code: string): Refusal {
  return (
    AQUACO_CODES[code] ?? {
      refusalCode: 'REFUSED_BY_BILLER',
      refusalReason: `AquaCo refused the payment (code ${code})`,
    }
  );
}

export function mapElectroCoError(code: string | undefined): Refusal {
  return (
    (code ? ELECTROCO_CODES[code] : undefined) ?? {
      refusalCode: 'REFUSED_BY_BILLER',
      refusalReason: 'ElectroCo refused the payment',
    }
  );
}

export function mapTopUpNetError(code: string | undefined, message?: string): Refusal {
  const known = code ? TOPUPNET_CODES[code] : undefined;
  if (known) return known;
  return {
    refusalCode: 'REFUSED_BY_BILLER',
    refusalReason: message
      ? `TopUpNet refused the top-up: ${message}`
      : 'TopUpNet refused the top-up',
  };
}
