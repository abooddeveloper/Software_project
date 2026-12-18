import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { CurrentUser } from '../../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../../shared/decorators/roles.decorator.js';
import { ActiveAccountGuard } from '../../../shared/guards/active-account.guard.js';
import { JwtAuthGuard } from '../../../shared/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../../shared/guards/roles.guard.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { BillerCatalogService } from '../application/biller-catalog.service.js';
import {
  CreateBillerDto,
  CreateServiceDto,
  UpdateBillerDto,
  UpdateServiceDto,
} from './dto/biller.dto.js';

@ApiTags('billers')
@ApiBearerAuth()
@Controller('billers')
@UseGuards(JwtAuthGuard)
export class BillersController {
  constructor(private readonly catalog: BillerCatalogService) {}

  @Get()
  @ApiOperation({ summary: 'List active billers with their services and required input fields' })
  list() {
    return this.catalog.listActiveBillers();
  }

  @Get(':billerId')
  @ApiOperation({ summary: 'Get an active biller with its services and input fields' })
  get(@Param('billerId', new ParseUUIDPipe()) billerId: string) {
    return this.catalog.getActiveBiller(billerId);
  }
}

@ApiTags('admin: billers')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(JwtAuthGuard, ActiveAccountGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminBillersController {
  constructor(private readonly catalog: BillerCatalogService) {}

  @Get('billers')
  @ApiOperation({ summary: 'List all billers, including disabled ones' })
  list() {
    return this.catalog.listAllBillers();
  }

  @Post('billers')
  @ApiOperation({ summary: 'Add a biller (audited)' })
  create(@CurrentUser() user: AuthenticatedUser, @Body() body: CreateBillerDto) {
    return this.catalog.createBiller(user.userId, body);
  }

  @Patch('billers/:billerId')
  @ApiOperation({ summary: 'Edit or disable a biller (audited with before/after values)' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('billerId', new ParseUUIDPipe()) billerId: string,
    @Body() body: UpdateBillerDto,
  ) {
    return this.catalog.updateBiller(user.userId, billerId, body);
  }

  @Post('billers/:billerId/services')
  @ApiOperation({ summary: 'Add a service with its input fields and amount range' })
  createService(
    @CurrentUser() user: AuthenticatedUser,
    @Param('billerId', new ParseUUIDPipe()) billerId: string,
    @Body() body: CreateServiceDto,
  ) {
    return this.catalog.createService(user.userId, billerId, body);
  }

  @Patch('services/:serviceId')
  @ApiOperation({ summary: 'Edit or disable a service' })
  updateService(
    @CurrentUser() user: AuthenticatedUser,
    @Param('serviceId', new ParseUUIDPipe()) serviceId: string,
    @Body() body: UpdateServiceDto,
  ) {
    return this.catalog.updateService(user.userId, serviceId, body);
  }
}
