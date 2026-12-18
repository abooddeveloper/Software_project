import { Module } from '@nestjs/common';
import { LedgerAccountProvisioningService } from './application/ledger-account-provisioning.service.js';
import { PrismaLedgerService } from './application/prisma-ledger.service.js';
import { LEDGER_SERVICE } from '../../shared/interfaces/ledger-public-service.interface.js';

@Module({
  providers: [
    LedgerAccountProvisioningService,
    PrismaLedgerService,
    { provide: LEDGER_SERVICE, useExisting: PrismaLedgerService },
  ],
  exports: [LEDGER_SERVICE, LedgerAccountProvisioningService],
})
export class LedgerModule {}
