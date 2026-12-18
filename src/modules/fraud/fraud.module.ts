import { Module } from '@nestjs/common';
import { AccountsModule } from '../accounts/accounts.module.js';
import { FRAUD_CHECK } from '../../shared/interfaces/fraud.interface.js';
import { FraudService } from './application/fraud.service.js';

@Module({
  imports: [AccountsModule],
  providers: [FraudService, { provide: FRAUD_CHECK, useExisting: FraudService }],
  exports: [FRAUD_CHECK],
})
export class FraudModule {}
