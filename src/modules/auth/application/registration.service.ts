import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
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
    phone?: string;
    email?: string;
    password: string;
  }): Promise<Record<string, unknown>> {
    const name = input.name.trim();
    if (!input.phone) {
      throw new BadRequestException({
        code: 'PHONE_REQUIRED',
        message: 'A phone number is required for registration',
      });
    }
    const phone = input.phone.trim();
    if (!name || !/\S/.test(name)) {
      throw new BadRequestException({
        code: 'INVALID_NAME',
        message: 'Name must not be empty or whitespace',
      });
    }
    if (!/^01[0125]\d{8}$/.test(phone)) {
      throw new BadRequestException({
        code: 'INVALID_PHONE',
        message: 'A valid Egyptian phone number is required',
      });
    }
    const email = input.email?.trim().toLowerCase();
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (await this.accounts.phoneExists(tx, phone)) {
          throw new ConflictException({
            code: 'PHONE_ALREADY_REGISTERED',
            message: 'An account with this phone number already exists',
          });
        }
        const user = await this.accounts.createUser(tx, { name, phone, email, passwordHash });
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
          code: 'PHONE_ALREADY_REGISTERED',
          message: 'An account with this phone number already exists',
        });
      }
      throw error;
    }
  }
}
