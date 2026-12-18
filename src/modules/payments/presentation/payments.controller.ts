import { Body, Controller, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { PaymentsService } from '../application/payments.service.js';
import {
  DailyTotalsQueryDto,
  InquiryDto,
  ListPaymentsQueryDto,
  PayDto,
  RefundDto,
  SupportSearchQueryDto,
} from './dto/payment.dto.js';

@ApiTags('payments')
@ApiBearerAuth()
@Controller('payments')
@UseGuards(JwtAuthGuard, ActiveAccountGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Post('inquiry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Look up a bill and see amount, fee and total before paying' })
  inquire(@Body() body: InquiryDto) {
    return this.payments.inquire(body);
  }

  @Post()
  @ApiOperation({ summary: 'Pay a bill from the wallet (idempotent by idempotencyKey)' })
  pay(@CurrentUser() user: AuthenticatedUser, @Body() body: PayDto) {
    return this.payments.pay(user, body);
  }

  @Get()
  @ApiOperation({ summary: 'List my payments, newest first' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: ListPaymentsQueryDto) {
    return this.payments.listMine(user.userId, query.limit);
  }

  @Get(':reference')
  @ApiOperation({ summary: 'Get one of my payments (receipt)' })
  get(@CurrentUser() user: AuthenticatedUser, @Param('reference') reference: string) {
    return this.payments.getMine(user, reference);
  }
}

@ApiTags('support: payments')
@ApiBearerAuth()
@Controller('support/payments')
@UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
@Roles(UserRole.SUPPORT, UserRole.ADMIN)
export class SupportPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @ApiOperation({ summary: 'Search payments by status, biller or payer' })
  search(@Query() query: SupportSearchQueryDto) {
    return this.payments.searchForSupport(query);
  }

  @Get(':reference')
  @ApiOperation({ summary: 'Find a payment by reference with its full status history' })
  get(@Param('reference') reference: string) {
    return this.payments.getForSupport(reference);
  }

  @Post(':reference/refund')
  @Roles(UserRole.SUPPORT)
  @ApiOperation({ summary: 'Approve a refund of a completed payment (support only)' })
  refund(
    @CurrentUser() user: AuthenticatedUser,
    @Param('reference') reference: string,
    @Body() body: RefundDto,
  ) {
    return this.payments.refundCompleted(user, reference, body.reason);
  }
}

@ApiTags('admin: reports')
@ApiBearerAuth()
@Controller('admin/reports')
@UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminReportsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('daily-totals')
  @ApiOperation({ summary: 'Payment counts, amounts, fees and commissions per biller and status' })
  dailyTotals(@Query() query: DailyTotalsQueryDto) {
    return this.payments.dailyTotals(query.day);
  }
}
