/** Stable shared values for modules that should not import Prisma enums. */
export const USER_ROLES = ['CUSTOMER', 'AGENT', 'ADMIN', 'SUPPORT'] as const;
export type UserRoleValue = (typeof USER_ROLES)[number];

export const VERIFICATION_LEVELS = ['BASIC', 'VERIFIED'] as const;
export type VerificationLevelValue = (typeof VERIFICATION_LEVELS)[number];

export const ACCOUNT_STATUSES = ['ACTIVE', 'BLOCKED'] as const;
export type AccountStatusValue = (typeof ACCOUNT_STATUSES)[number];

export const PaymentStatus = {
  INITIATED: 'INITIATED',
  FUNDS_HELD: 'FUNDS_HELD',
  SENT_TO_BILLER: 'SENT_TO_BILLER',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  UNKNOWN: 'UNKNOWN',
  REJECTED: 'REJECTED',
  REFUNDED: 'REFUNDED',
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];
export const PAYMENT_STATUSES = Object.values(PaymentStatus);
