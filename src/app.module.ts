import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AuthModule } from './modules/auth/auth.module.js';
import { AccountsModule } from './modules/accounts/accounts.module.js';
import { WalletModule } from './modules/wallet/wallet.module.js';
import { LedgerModule } from './modules/ledger/ledger.module.js';
import { BillerIntegrationModule } from './modules/biller-integration/biller-integration.module.js';
import { DatabaseModule } from './shared/database/database.module.js';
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
    BillerIntegrationModule,
    HealthModule,
  ],
})
export class AppModule {}
