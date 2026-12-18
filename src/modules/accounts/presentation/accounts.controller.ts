import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { AccountStatus, UserRole } from '@prisma/client';
import type { Request } from 'express';
import { AccountsService } from '../application/accounts.service.js';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { UpdateAccountStatusDto } from './dto/update-account-status.dto.js';

@ApiTags('accounts')
@Controller('accounts')
export class AccountsController {
  constructor(private readonly accounts: AccountsService) {}

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Return the authenticated account profile' })
  @ApiResponse({
    status: 200,
    description: 'Safe account profile; password hash is never returned',
  })
  getMe(@CurrentUser() user: AuthenticatedUser): Promise<Record<string, unknown>> {
    return this.accounts.getMe(user.userId);
  }

  @Patch(':userId/status')
  @UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.SUPPORT)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Block or unblock an account with an audited reason' })
  @ApiResponse({ status: 200, description: 'Updated safe account profile' })
  setStatus(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe({ version: '4' })) targetUserId: string,
    @Body() body: UpdateAccountStatusDto,
    @Req() request: Request,
  ): Promise<Record<string, unknown>> {
    return this.accounts.setStatus(
      actor,
      targetUserId,
      body.status as AccountStatus,
      body.reason.trim(),
      request.header('x-request-id'),
    );
  }
}
