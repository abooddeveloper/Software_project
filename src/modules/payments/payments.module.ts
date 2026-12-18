import { Module } from '@nestjs/common';
import {
  PAYMENT_EVENT_STREAM,
  PAYMENT_RECONCILIATION_PORT,
} from '../../shared/interfaces/payment-events.interface.js';
import { BillerCatalogModule } from '../biller-catalog/biller-catalog.module.js';
import { BillerIntegrationModule } from '../biller-integration/biller-integration.module.js';
import { FraudModule } from '../fraud/fraud.module.js';
import { FeesModule } from '../fees/fees.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import { PaymentEventBus } from './application/payment-event-bus.service.js';
import { PaymentsService } from './application/payments.service.js';
import {
  AdminReportsController,
  PaymentsController,
  SupportPaymentsController,
} from './presentation/payments.controller.js';

@Module({
  imports: [WalletModule, BillerCatalogModule, FeesModule, FraudModule, BillerIntegrationModule],
  controllers: [PaymentsController, SupportPaymentsController, AdminReportsController],
  providers: [
    PaymentEventBus,
    PaymentsService,
    { provide: PAYMENT_EVENT_STREAM, useExisting: PaymentEventBus },
    { provide: PAYMENT_RECONCILIATION_PORT, useExisting: PaymentsService },
  ],
  exports: [PAYMENT_EVENT_STREAM, PAYMENT_RECONCILIATION_PORT],
})
export class PaymentsModule {}
