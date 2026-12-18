import { Injectable, Logger } from '@nestjs/common';

export const SMS_PROVIDER = Symbol('SMS_PROVIDER');
export const PUSH_PROVIDER = Symbol('PUSH_PROVIDER');

export interface SmsProvider {
  send(phone: string, message: string): Promise<void>;
}

export interface PushProvider {
  send(userId: string, message: string): Promise<void>;
}

/**
 * Mock SMS gateway: logs instead of sending. Fails at random with probability
 * MOCK_SMS_FAIL_RATE (0 to 1), or whenever the failure hook returns true (tests, demos).
 */
@Injectable()
export class MockSmsProvider implements SmsProvider {
  private readonly logger = new Logger('MockSmsProvider');
  private failureHook: ((phone: string, message: string) => boolean) | null = null;
  random: () => number = Math.random;

  setFailureHook(hook: ((phone: string, message: string) => boolean) | null): void {
    this.failureHook = hook;
  }

  failRate(): number {
    const rate = Number(process.env.MOCK_SMS_FAIL_RATE ?? 0);
    return Number.isFinite(rate) ? Math.min(Math.max(rate, 0), 1) : 0;
  }

  send(phone: string, message: string): Promise<void> {
    const forced = this.failureHook?.(phone, message) ?? false;
    if (forced || this.random() < this.failRate()) {
      return Promise.reject(new Error('Mock SMS provider unavailable'));
    }
    this.logger.log(`SMS to ${maskPhone(phone)}: ${message}`);
    return Promise.resolve();
  }
}

/** Mock push gateway: logs the message for the user's devices. */
@Injectable()
export class MockPushProvider implements PushProvider {
  private readonly logger = new Logger('MockPushProvider');

  send(userId: string, message: string): Promise<void> {
    this.logger.log(`Push to user ${userId}: ${message}`);
    return Promise.resolve();
  }
}

function maskPhone(phone: string): string {
  return phone.length > 4 ? `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}` : '****';
}
