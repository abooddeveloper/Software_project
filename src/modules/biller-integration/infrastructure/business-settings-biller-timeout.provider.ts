import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import {
  DEFAULT_BILLER_TIMEOUT_MS,
  type BillerTimeoutProvider,
} from '../application/biller-timeout.port.js';

const SETTING_KEY = 'BILLER_TIMEOUT_SECONDS';

/**
 * Reads BILLER_TIMEOUT_SECONDS from business_settings on every call, so an admin change applies
 * without a restart. BILLER_TIMEOUT_MS (env) overrides it, mainly for tests.
 */
@Injectable()
export class BusinessSettingsBillerTimeoutProvider implements BillerTimeoutProvider {
  private readonly overrideMs?: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    const override = Number(config.get<string | number>('BILLER_TIMEOUT_MS'));
    this.overrideMs = Number.isFinite(override) && override > 0 ? override : undefined;
  }

  async getTimeoutMs(): Promise<number> {
    if (this.overrideMs) return this.overrideMs;
    const setting = await this.prisma.businessSetting.findUnique({ where: { key: SETTING_KEY } });
    const seconds = Number(setting?.value);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : DEFAULT_BILLER_TIMEOUT_MS;
  }
}
