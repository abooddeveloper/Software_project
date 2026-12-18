export const FRAUD_CHECK = Symbol('FRAUD_CHECK');
export interface FraudCheckContext {
  userId: string;
  verificationLevel: 'BASIC' | 'VERIFIED';
  accountStatus: 'ACTIVE' | 'BLOCKED';
  blockedUntil: Date | null;
  /** Bill amount being paid (fee excluded). */
  amount: string;
  /** Sum of today's (Africa/Cairo day) payment amounts in FUNDS_HELD, SENT_TO_BILLER, UNKNOWN or COMPLETED, excluding this one. */
  dailyTotal: string;
  /** Payments created by this user in the velocity window, excluding idempotent replays and this one. */
  recentPaymentCount: number;
  now: Date;
}
export type FraudDecision =
  | { allowed: true }
  | {
      allowed: false;
      code:
        | 'ACCOUNT_BLOCKED'
        | 'VELOCITY_LIMIT'
        | 'AMOUNT_BELOW_MINIMUM'
        | 'AMOUNT_ABOVE_MAXIMUM'
        | 'DAILY_LIMIT_EXCEEDED';
      message: string;
    };
export interface FraudCheck {
  evaluatePayment(context: FraudCheckContext): Promise<FraudDecision>;
  /** For top-ups: blocked or velocity-blocked accounts cannot top up. */
  evaluateTopUp(
    context: Pick<FraudCheckContext, 'userId' | 'accountStatus' | 'blockedUntil' | 'now'>,
  ): Promise<FraudDecision>;
  /** Helper for Payment Processing: start of the current Africa/Cairo day as a UTC Date. */
  startOfBusinessDay(now: Date): Date;
  /** Velocity window length from settings, for counting recent payments. */
  velocityWindowSeconds(): Promise<number>;
}
