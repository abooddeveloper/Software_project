import { Decimal } from 'decimal.js';

/** Fraud-related business rules, loaded from the business_settings table. */
export interface FraudSettings {
  dailyLimitBasic: Decimal;
  dailyLimitVerified: Decimal;
  minAmount: Decimal;
  maxAmount: Decimal;
  velocityMaxPayments: number;
  velocityWindowSeconds: number;
  velocityBlockMinutes: number;
}

export const FRAUD_SETTING_KEYS = [
  'DAILY_LIMIT_BASIC',
  'DAILY_LIMIT_VERIFIED',
  'PAYMENT_MIN_AMOUNT',
  'PAYMENT_MAX_AMOUNT',
  'VELOCITY_MAX_PAYMENTS',
  'VELOCITY_WINDOW_SECONDS',
  'VELOCITY_BLOCK_MINUTES',
] as const;

export function parseFraudSettings(rows: Array<{ key: string; value: string }>): FraudSettings {
  const values = new Map(rows.map((row) => [row.key, row.value.trim()]));
  const read = (key: (typeof FRAUD_SETTING_KEYS)[number]): string => {
    const value = values.get(key);
    if (value === undefined || value === '') {
      throw new Error(`Business setting ${key} is missing`);
    }
    return value;
  };
  const money = (key: (typeof FRAUD_SETTING_KEYS)[number]): Decimal => {
    const raw = read(key);
    if (!/^\d+(\.\d{1,2})?$/.test(raw)) {
      throw new Error(`Business setting ${key} must be a non-negative amount`);
    }
    return new Decimal(raw);
  };
  const positiveInt = (key: (typeof FRAUD_SETTING_KEYS)[number]): number => {
    const raw = read(key);
    if (!/^[1-9]\d*$/.test(raw)) {
      throw new Error(`Business setting ${key} must be a positive integer`);
    }
    return Number(raw);
  };
  return {
    dailyLimitBasic: money('DAILY_LIMIT_BASIC'),
    dailyLimitVerified: money('DAILY_LIMIT_VERIFIED'),
    minAmount: money('PAYMENT_MIN_AMOUNT'),
    maxAmount: money('PAYMENT_MAX_AMOUNT'),
    velocityMaxPayments: positiveInt('VELOCITY_MAX_PAYMENTS'),
    velocityWindowSeconds: positiveInt('VELOCITY_WINDOW_SECONDS'),
    velocityBlockMinutes: positiveInt('VELOCITY_BLOCK_MINUTES'),
  };
}
