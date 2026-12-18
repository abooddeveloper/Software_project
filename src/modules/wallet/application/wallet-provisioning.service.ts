import { Injectable } from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { LedgerAccountProvisioningService } from '../../ledger/application/ledger-account-provisioning.service.js';

@Injectable()
export class WalletProvisioningService {
  constructor(private readonly ledgerAccounts: LedgerAccountProvisioningService) {}

  async provisionForUser(
    tx: Prisma.TransactionClient,
    userId: string,
    role: UserRole,
  ): Promise<{ id: string }> {
    const wallet = await tx.wallet.create({ data: { userId } });
    await this.ledgerAccounts.provisionForWallet(tx, wallet.id, role);
    return wallet;
  }
}
