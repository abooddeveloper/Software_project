import { Injectable } from '@nestjs/common';
import { LedgerAccountCategory, Prisma, UserRole } from '@prisma/client';

@Injectable()
export class LedgerAccountProvisioningService {
  async provisionForWallet(
    tx: Prisma.TransactionClient,
    walletId: string,
    role: UserRole,
  ): Promise<void> {
    const categories =
      role === UserRole.AGENT
        ? [LedgerAccountCategory.AGENT_AVAILABLE, LedgerAccountCategory.AGENT_HELD]
        : [LedgerAccountCategory.CUSTOMER_AVAILABLE, LedgerAccountCategory.CUSTOMER_HELD];
    await tx.ledgerAccount.createMany({
      data: categories.map((category) => ({
        walletId,
        category,
        currency: 'EGP',
        name: `${role} ${category.toLowerCase().replaceAll('_', ' ')}`,
        code: `WALLET:${walletId}:${category}`,
        isSystem: false,
      })),
    });
  }
}
