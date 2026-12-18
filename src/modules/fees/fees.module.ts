import { Module } from '@nestjs/common';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module.js';
import { FeeService } from './application/fee.service.js';
import { AdminFeesController, FeesController } from './presentation/fees.controller.js';

@Module({
  imports: [BillerCatalogModule],
  controllers: [FeesController, AdminFeesController],
  providers: [FeeService],
  exports: [FeeService],
})
export class FeesModule {}
