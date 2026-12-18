import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillerCategory, Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import {
  calculateAgentCommission,
  quoteFee,
  validateFeeRule,
  type FeeQuote,
  type FeeRuleConfig,
} from '../domain/fee-calculator.js';

const DECIMAL_SETTING = /^\d{1,12}(\.\d{1,4})?$/;
const LIST_SETTING = /^\d{1,4}(,\d{1,4})*$/;

/** Fees, promotions and business settings: data the admin edits at runtime (US-21, US-22). */
@Injectable()
export class FeeService {
  constructor(private readonly prisma: PrismaService) {}

  async quote(input: {
    category: BillerCategory;
    billerId: string;
    amount: string;
    at?: Date;
  }): Promise<FeeQuote> {
    const rule = await this.prisma.feeRule.findUnique({ where: { category: input.category } });
    if (!rule) {
      throw new NotFoundException({
        code: 'FEE_RULE_NOT_FOUND',
        message: 'No fee rule for this category',
      });
    }
    const promotionActive = await this.isPromotionActive(input.billerId, input.at ?? new Date());
    return quoteFee({
      amount: input.amount,
      rule: rule.rule as unknown as FeeRuleConfig,
      promotionActive,
    });
  }

  async commissionFor(fee: string): Promise<string> {
    return calculateAgentCommission(fee, await this.getSetting('AGENT_COMMISSION_RATE'));
  }

  async getSetting(key: string): Promise<string> {
    const setting = await this.prisma.businessSetting.findUnique({ where: { key } });
    if (!setting)
      throw new NotFoundException({
        code: 'SETTING_NOT_FOUND',
        message: `Setting ${key} is not configured`,
      });
    return setting.value;
  }

  listSettings() {
    return this.prisma.businessSetting.findMany({ orderBy: { key: 'asc' } });
  }

  async updateSetting(actorUserId: string, key: string, value: string) {
    const clean = value.trim();
    if (!DECIMAL_SETTING.test(clean) && !LIST_SETTING.test(clean)) {
      throw new BadRequestException({
        code: 'INVALID_SETTING_VALUE',
        message: 'Setting values must be non-negative numbers',
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.businessSetting.findUnique({ where: { key } });
      if (!before)
        throw new NotFoundException({
          code: 'SETTING_NOT_FOUND',
          message: `Setting ${key} is not configured`,
        });
      await this.assertSettingConsistency(tx, key, clean);
      const after = await tx.businessSetting.update({
        where: { key },
        data: { value: clean, updatedByUserId: actorUserId },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: 'BUSINESS_SETTING_UPDATED',
          entityType: 'BUSINESS_SETTING',
          reason: `Setting ${key} changed`,
          before: { key, value: before.value },
          after: { key, value: after.value },
        },
      });
      return after;
    });
  }

  async listFeeRules() {
    const rules = await this.prisma.feeRule.findMany({ orderBy: { category: 'asc' } });
    return rules.map((rule) => ({
      category: rule.category,
      rule: rule.rule,
      updatedAt: rule.updatedAt.toISOString(),
    }));
  }

  /** US-22 AC1/AC3/AC4: validated, applied to the next quote, audited. Quoted payments keep their fee. */
  async updateFeeRule(actorUserId: string, category: BillerCategory, rule: FeeRuleConfig) {
    try {
      validateFeeRule(rule);
    } catch (error) {
      throw new BadRequestException({
        code: 'FEE_RULE_INVALID',
        message: (error as Error).message.replace('FEE_RULE_INVALID: ', ''),
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.feeRule.findUnique({ where: { category } });
      const after = await tx.feeRule.upsert({
        where: { category },
        create: {
          category,
          rule: rule as unknown as Prisma.InputJsonValue,
          updatedByUserId: actorUserId,
        },
        update: { rule: rule as unknown as Prisma.InputJsonValue, updatedByUserId: actorUserId },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: 'FEE_RULE_UPDATED',
          entityType: 'FEE_RULE',
          entityId: after.id,
          reason: `Fee rule for ${category} changed`,
          ...(before ? { before: before.rule as Prisma.InputJsonValue } : {}),
          after: after.rule as Prisma.InputJsonValue,
        },
      });
      return {
        category: after.category,
        rule: after.rule,
        updatedAt: after.updatedAt.toISOString(),
      };
    });
  }

  listPromotions() {
    return this.prisma.promotion.findMany({
      include: { biller: { select: { code: true, name: true } } },
      orderBy: { startsAt: 'desc' },
    });
  }

  /** At most one active promotion per biller at any time (requirements Q decision). */
  async createPromotion(
    actorUserId: string,
    input: { billerId: string; startsAt: string; endsAt: string },
  ) {
    const startsAt = new Date(input.startsAt);
    const endsAt = new Date(input.endsAt);
    if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || startsAt >= endsAt) {
      throw new BadRequestException({
        code: 'INVALID_PROMOTION_WINDOW',
        message: 'startsAt must be before endsAt',
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const biller = await tx.biller.findUnique({ where: { id: input.billerId } });
      if (!biller)
        throw new NotFoundException({ code: 'BILLER_NOT_FOUND', message: 'Biller not found' });
      await tx.$queryRaw`SELECT "id" FROM "billers" WHERE "id" = ${input.billerId}::uuid FOR UPDATE`;
      const overlap = await tx.promotion.findFirst({
        where: {
          billerId: input.billerId,
          isActive: true,
          startsAt: { lt: endsAt },
          endsAt: { gt: startsAt },
        },
      });
      if (overlap) {
        throw new ConflictException({
          code: 'PROMOTION_OVERLAP',
          message: 'This biller already has an active promotion in that window',
        });
      }
      const promotion = await tx.promotion.create({
        data: { billerId: input.billerId, startsAt, endsAt, createdByUserId: actorUserId },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: 'PROMOTION_CREATED',
          entityType: 'PROMOTION',
          entityId: promotion.id,
          reason: `Zero-fee promotion for ${biller.code}`,
          after: {
            billerId: biller.id,
            startsAt: startsAt.toISOString(),
            endsAt: endsAt.toISOString(),
          },
        },
      });
      return promotion;
    });
  }

  async deactivatePromotion(actorUserId: string, promotionId: string) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.promotion.findUnique({ where: { id: promotionId } });
      if (!before)
        throw new NotFoundException({
          code: 'PROMOTION_NOT_FOUND',
          message: 'Promotion not found',
        });
      const after = await tx.promotion.update({
        where: { id: promotionId },
        data: { isActive: false },
      });
      await tx.auditLog.create({
        data: {
          actorUserId,
          action: 'PROMOTION_DEACTIVATED',
          entityType: 'PROMOTION',
          entityId: promotionId,
          reason: 'Promotion ended by administrator',
          before: { isActive: before.isActive },
          after: { isActive: after.isActive },
        },
      });
      return after;
    });
  }

  private async isPromotionActive(billerId: string, at: Date): Promise<boolean> {
    const promotion = await this.prisma.promotion.findFirst({
      where: { billerId, isActive: true, startsAt: { lte: at }, endsAt: { gt: at } },
      select: { id: true },
    });
    return promotion !== null;
  }

  private async assertSettingConsistency(
    tx: Prisma.TransactionClient,
    key: string,
    value: string,
  ): Promise<void> {
    const pairs: Record<string, [string, 'min' | 'max']> = {
      PAYMENT_MIN_AMOUNT: ['PAYMENT_MAX_AMOUNT', 'min'],
      PAYMENT_MAX_AMOUNT: ['PAYMENT_MIN_AMOUNT', 'max'],
    };
    const pair = pairs[key];
    if (pair) {
      const other = await tx.businessSetting.findUnique({ where: { key: pair[0] } });
      if (
        other &&
        (pair[1] === 'min'
          ? new Decimal(value).gt(other.value)
          : new Decimal(value).lt(other.value))
      ) {
        throw new BadRequestException({
          code: 'INVALID_SETTING_VALUE',
          message: 'Minimum amount cannot exceed maximum amount',
        });
      }
    }
    if (key === 'AGENT_COMMISSION_RATE' && new Decimal(value).gt(1)) {
      throw new BadRequestException({
        code: 'INVALID_SETTING_VALUE',
        message: 'Commission rate must be between 0 and 1',
      });
    }
  }
}
