import {
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { BillerCategory, UserRole } from '@prisma/client';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { BillerCatalogService } from '../../biller-catalog/application/biller-catalog.service.js';
import { FeeService } from '../application/fee.service.js';
import type { FeeRuleConfig } from '../domain/fee-calculator.js';
import {
  CreatePromotionDto,
  FeeQuoteQueryDto,
  UpdateFeeRuleDto,
  UpdateSettingDto,
} from './dto/fees.dto.js';

@ApiTags('fees')
@ApiBearerAuth()
@Controller('fees')
@UseGuards(JwtAuthGuard)
export class FeesController {
  constructor(
    private readonly fees: FeeService,
    private readonly catalog: BillerCatalogService,
  ) {}

  @Get('quote')
  @ApiOperation({ summary: 'Show the fee and total for an amount on a biller service' })
  async quote(@Query() query: FeeQuoteQueryDto) {
    const service = await this.catalog.findServiceForPayment(query.serviceId);
    if (!service || !service.billerActive || !service.serviceActive) {
      throw new NotFoundException({ code: 'SERVICE_NOT_FOUND', message: 'Service not found' });
    }
    return this.fees.quote({
      category: service.category,
      billerId: service.billerId,
      amount: query.amount,
    });
  }
}

@ApiTags('admin: fees and limits')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminFeesController {
  constructor(private readonly fees: FeeService) {}

  @Get('fee-rules')
  @ApiOperation({ summary: 'List fee rules per biller category' })
  listRules() {
    return this.fees.listFeeRules();
  }

  @Put('fee-rules/:category')
  @ApiOperation({ summary: 'Change a fee rule at runtime (validated and audited)' })
  updateRule(
    @CurrentUser() user: AuthenticatedUser,
    @Param('category', new ParseEnumPipe(BillerCategory)) category: BillerCategory,
    @Body() body: UpdateFeeRuleDto,
  ) {
    return this.fees.updateFeeRule(user.userId, category, body.rule as unknown as FeeRuleConfig);
  }

  @Get('promotions')
  @ApiOperation({ summary: 'List promotions' })
  listPromotions() {
    return this.fees.listPromotions();
  }

  @Post('promotions')
  @ApiOperation({ summary: 'Create a zero-fee promotion for one biller (one active per biller)' })
  createPromotion(@CurrentUser() user: AuthenticatedUser, @Body() body: CreatePromotionDto) {
    return this.fees.createPromotion(user.userId, body);
  }

  @Delete('promotions/:promotionId')
  @ApiOperation({ summary: 'End a promotion' })
  deactivatePromotion(
    @CurrentUser() user: AuthenticatedUser,
    @Param('promotionId', new ParseUUIDPipe()) promotionId: string,
  ) {
    return this.fees.deactivatePromotion(user.userId, promotionId);
  }

  @Get('settings')
  @ApiOperation({ summary: 'List business settings (limits, commission, velocity, timeouts)' })
  listSettings() {
    return this.fees.listSettings();
  }

  @Put('settings/:key')
  @ApiOperation({ summary: 'Change a business setting at runtime (audited)' })
  updateSetting(
    @CurrentUser() user: AuthenticatedUser,
    @Param('key') key: string,
    @Body() body: UpdateSettingDto,
  ) {
    return this.fees.updateSetting(user.userId, key, body.value);
  }
}
