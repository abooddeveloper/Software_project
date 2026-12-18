import { Module } from '@nestjs/common';
import { ReconciliationService } from './application/reconciliation.service.js';
import { ReconciliationController } from './presentation/reconciliation.controller.js';

@Module({
  controllers: [ReconciliationController],
  providers: [ReconciliationService],
})
export class ReconciliationModule {}
