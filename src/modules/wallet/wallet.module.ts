import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { WalletEventBus } from './application/wallet-event-bus.service.js';
import { WalletProvisioningService } from './application/wallet-provisioning.service.js';
import { SimulatedCardTopUpProvider } from './application/simulated-card-top-up.provider.js';
import { WalletService } from './application/wallet.service.js';
import {
  WALLET_EVENT_STREAM,
  WALLET_SERVICE,
} from '../../shared/interfaces/wallet-public-service.interface.js';
import { WalletController } from './presentation/wallet.controller.js';

@Module({
  imports: [LedgerModule, AccountsModule],
  controllers: [WalletController],
  providers: [
    WalletProvisioningService,
    WalletEventBus,
    SimulatedCardTopUpProvider,
    WalletService,
    { provide: WALLET_SERVICE, useExisting: WalletService },
    { provide: WALLET_EVENT_STREAM, useExisting: WalletEventBus },
  ],
  exports: [WalletProvisioningService, WalletEventBus, WALLET_SERVICE, WALLET_EVENT_STREAM],
})
export class WalletModule {}
