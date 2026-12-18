import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import {
  NotificationsService,
  type NotificationView,
} from '../application/notifications.service.js';
import { ListNotificationsQueryDto } from './dto/list-notifications-query.dto.js';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: "List the current user's SMS and push notifications, newest first" })
  @ApiResponse({ status: 200, description: 'Notifications with delivery status and attempts' })
  @ApiResponse({ status: 401, description: 'Missing or invalid token' })
  async list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ListNotificationsQueryDto,
  ): Promise<{ items: NotificationView[] }> {
    return { items: await this.notifications.listForUser(user.userId, query.limit ?? 50) };
  }
}
