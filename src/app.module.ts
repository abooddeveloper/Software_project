import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './modules/auth/auth.module.js';
import { AccountsModule } from './modules/accounts/accounts.module.js';
import { WalletModule } from './modules/wallet/wallet.module.js';
import { LedgerModule } from './modules/ledger/ledger.module.js';
import { DatabaseModule } from './shared/database/database.module.js';
import { BillerCatalogModule } from './modules/biller-catalog/biller-catalog.module.js';
import { FeesModule } from './modules/fees/fees.module.js';
import { PaymentsModule } from './modules/payments/payments.module.js';
import { HealthModule } from './shared/common/health.module.js';
import { validateEnvironment } from './shared/config/environment.validation.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnvironment }),
    DatabaseModule,
    AuthModule,
    AccountsModule,
    WalletModule,
    LedgerModule,
    BillerCatalogModule,
    FeesModule,
    PaymentsModule,
    HealthModule,
  ],
})
export class AppModule {}
