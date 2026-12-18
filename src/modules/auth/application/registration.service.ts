import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { WalletProvisioningService } from '../../wallet/application/wallet-provisioning.service.js';

@Injectable()
export class RegistrationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: AccountsService,
    private readonly walletProvisioning: WalletProvisioningService,
  ) {}

  async register(input: {
    name: string;
    email: string;
    password: string;
  }): Promise<Record<string, unknown>> {
    const email = input.email.trim().toLowerCase();
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (await this.accounts.emailExists(tx, email)) {
          throw new ConflictException({
            code: 'EMAIL_ALREADY_REGISTERED',
            message: 'An account with this email already exists',
          });
        }
        const user = await this.accounts.createUser(tx, { name: input.name, email, passwordHash });
        const wallet = await this.walletProvisioning.provisionForUser(tx, user.id, user.role);
        await tx.auditLog.create({
          data: {
            actorUserId: user.id,
            action: 'USER_REGISTERED',
            entityType: 'USER',
            entityId: user.id,
            reason: 'Self-service registration',
            after: {
              role: user.role,
              verificationLevel: user.verificationLevel,
              walletId: wallet.id,
            },
          },
        });
        return { user: this.accounts.safeUser(user), walletId: wallet.id };
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'EMAIL_ALREADY_REGISTERED',
          message: 'An account with this email already exists',
        });
      }
      throw error;
    }
  }
}
