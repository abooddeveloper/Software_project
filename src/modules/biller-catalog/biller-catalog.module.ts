import { Module } from '@nestjs/common';
import { BillerCatalogService } from './application/biller-catalog.service.js';
import { AdminBillersController, BillersController } from './presentation/billers.controller.js';

@Module({
  controllers: [BillersController, AdminBillersController],
  providers: [BillerCatalogService],
  exports: [BillerCatalogService],
})
export class BillerCatalogModule {}
