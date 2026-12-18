import { Module } from '@nestjs/common';
import {
  BILLER_CALLBACK_STREAM,
  BILLER_GATEWAY,
} from '../../shared/interfaces/biller-gateway.interface.js';
import { BILLER_ADAPTERS, BillerAdapterRegistry } from './application/biller-adapter.registry.js';
import { BillerCallbackBus } from './application/biller-callback-bus.service.js';
import { BILLER_CALLBACK_REPOSITORY } from './application/biller-callback.repository.port.js';
import { BillerGatewayService } from './application/biller-gateway.service.js';
import { BILLER_TIMEOUT_PROVIDER } from './application/biller-timeout.port.js';
import { TopUpNetCallbackService } from './application/topupnet-callback.service.js';
import { AquaCoAdapter } from './infrastructure/adapters/aquaco.adapter.js';
import { ElectroCoAdapter } from './infrastructure/adapters/electroco.adapter.js';
import { TopUpNetAdapter } from './infrastructure/adapters/topupnet.adapter.js';
import { BusinessSettingsBillerTimeoutProvider } from './infrastructure/business-settings-biller-timeout.provider.js';
import { PrismaBillerCallbackRepository } from './infrastructure/prisma-biller-callback.repository.js';
import { TopUpNetCallbackController } from './presentation/topupnet-callback.controller.js';

/** To add a biller: write a BillerAdapter and append it here. Nothing else changes. */
const ADAPTERS = [ElectroCoAdapter, AquaCoAdapter, TopUpNetAdapter];

@Module({
  controllers: [TopUpNetCallbackController],
  providers: [
    ...ADAPTERS,
    {
      provide: BILLER_ADAPTERS,
      useFactory: (...adapters: unknown[]) => adapters,
      inject: ADAPTERS,
    },
    BillerAdapterRegistry,
    { provide: BILLER_TIMEOUT_PROVIDER, useClass: BusinessSettingsBillerTimeoutProvider },
    { provide: BILLER_CALLBACK_REPOSITORY, useClass: PrismaBillerCallbackRepository },
    BillerGatewayService,
    BillerCallbackBus,
    TopUpNetCallbackService,
    { provide: BILLER_GATEWAY, useExisting: BillerGatewayService },
    { provide: BILLER_CALLBACK_STREAM, useExisting: BillerCallbackBus },
  ],
  exports: [BILLER_GATEWAY, BILLER_CALLBACK_STREAM],
})
export class BillerIntegrationModule {}
