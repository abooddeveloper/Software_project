import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { ReconciliationService } from '../application/reconciliation.service.js';
import { RunReconciliationDto } from './dto/run-reconciliation.dto.js';

@ApiTags('reconciliation')
@ApiBearerAuth()
@Controller('admin/reconciliation')
@UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPPORT)
export class ReconciliationController {
  constructor(private readonly reconciliation: ReconciliationService) {}

  @Post('run')
  @HttpCode(201)
  @ApiOperation({ summary: "Reconcile a biller's settlement file for one Cairo business day" })
  @ApiResponse({ status: 201, description: 'Saved report with counts and differences' })
  @ApiResponse({ status: 400, description: 'INVALID_SETTLEMENT_FILE or INVALID_DAY' })
  @ApiResponse({ status: 403, description: 'Only ADMIN or SUPPORT' })
  @ApiResponse({ status: 503, description: 'PAYMENTS_UNAVAILABLE' })
  run(
    @CurrentUser() actor: AuthenticatedUser,
    @Body() body: RunReconciliationDto,
  ): Promise<Record<string, unknown>> {
    return this.reconciliation.run({ actorUserId: actor.userId, ...body });
  }

  @Get('reports')
  @ApiOperation({ summary: 'List reconciliation reports, newest first' })
  @ApiResponse({ status: 200, description: 'Report summaries with counts' })
  async list(): Promise<{ items: Array<Record<string, unknown>> }> {
    return { items: await this.reconciliation.listReports() };
  }

  @Get('reports/:id')
  @ApiOperation({ summary: 'Get one reconciliation report with its differences' })
  @ApiResponse({ status: 200, description: 'Report with differences' })
  @ApiResponse({ status: 404, description: 'RECONCILIATION_REPORT_NOT_FOUND' })
  get(@Param('id', new ParseUUIDPipe()) id: string): Promise<Record<string, unknown>> {
    return this.reconciliation.getReport(id);
  }
}
