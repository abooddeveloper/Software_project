import { Injectable, Logger } from '@nestjs/common';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type {
  FraudCheck,
  FraudCheckContext,
  FraudDecision,
} from '../../../shared/interfaces/fraud.interface.js';
import { startOfCairoDay } from '../domain/business-day.js';
import { buildPaymentChain, buildTopUpChain } from '../domain/fraud-chain.js';
import type { FraudRuleOutcome } from '../domain/fraud-rule.js';
import {
  FRAUD_SETTING_KEYS,
  parseFraudSettings,
  type FraudSettings,
} from '../domain/fraud-settings.js';

@Injectable()
export class FraudService implements FraudCheck {
  private readonly logger = new Logger(FraudService.name);
  private readonly paymentChain = buildPaymentChain();
  private readonly topUpChain = buildTopUpChain();

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
  ) {}

  async evaluatePayment(context: FraudCheckContext): Promise<FraudDecision> {
    const settings = await this.loadSettings();
    const outcome = await this.paymentChain.handle(context, settings);
    if (!outcome.allowed && outcome.velocityBlockUntil) {
      await this.accounts.applyVelocityBlock(
        context.userId,
        outcome.velocityBlockUntil,
        `Velocity rule: more than ${settings.velocityMaxPayments} payments in ${settings.velocityWindowSeconds} seconds`,
      );
      this.logger.warn(
        `Velocity block applied to ${context.userId} until ${outcome.velocityBlockUntil.toISOString()}`,
      );
    }
    return this.toDecision(outcome);
  }

  async evaluateTopUp(
    context: Pick<FraudCheckContext, 'userId' | 'accountStatus' | 'blockedUntil' | 'now'>,
  ): Promise<FraudDecision> {
    const settings = await this.loadSettings();
    const outcome = await this.topUpChain.handle(
      {
        ...context,
        verificationLevel: 'BASIC',
        amount: '0.00',
        dailyTotal: '0.00',
        recentPaymentCount: 0,
      },
      settings,
    );
    return this.toDecision(outcome);
  }

  startOfBusinessDay(now: Date): Date {
    return startOfCairoDay(now);
  }

  async velocityWindowSeconds(): Promise<number> {
    return (await this.loadSettings()).velocityWindowSeconds;
  }

  /** Read on every call so admin changes apply without a restart (US-22). */
  private async loadSettings(): Promise<FraudSettings> {
    const rows = await this.prisma.businessSetting.findMany({
      where: { key: { in: [...FRAUD_SETTING_KEYS] } },
      select: { key: true, value: true },
    });
    return parseFraudSettings(rows);
  }

  private toDecision(outcome: FraudRuleOutcome): FraudDecision {
    if (outcome.allowed) return { allowed: true };
    return { allowed: false, code: outcome.code, message: outcome.message };
  }
}
