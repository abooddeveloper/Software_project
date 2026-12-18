import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccountStatus, Prisma, UserRole, VerificationLevel } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';

export type UserWithCredentials = Prisma.UserGetPayload<Record<string, never>>;

@Injectable()
export class AccountsService {
  constructor(private readonly prisma: PrismaService) {}

  findCredentialsByPhone(phone: string): Promise<UserWithCredentials | null> {
    return this.prisma.user.findUnique({ where: { phone } });
  }

  findCredentialsByEmail(email: string): Promise<UserWithCredentials | null> {
    return this.prisma.user.findUnique({ where: { email } });
  }

  async recordSuccessfulLogin(userId: string): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorUserId: userId,
        action: 'AUTH_LOGIN_SUCCEEDED',
        entityType: 'USER',
        entityId: userId,
        reason: 'Credentials verified',
        after: { outcome: 'SUCCESS' },
      },
    });
  }

  async phoneExists(tx: Prisma.TransactionClient, phone: string): Promise<boolean> {
    return (await tx.user.findUnique({ where: { phone }, select: { id: true } })) !== null;
  }

  async emailExists(tx: Prisma.TransactionClient, email: string): Promise<boolean> {
    return (await tx.user.findUnique({ where: { email }, select: { id: true } })) !== null;
  }

  async lockActiveWalletAccount(
    tx: Prisma.TransactionClient,
    userId: string,
    expectedRole: UserRole,
  ): Promise<void> {
    const [user] = await tx.$queryRaw<Array<{ id: string; role: UserRole; status: AccountStatus }>>(
      Prisma.sql`SELECT "id", "role", "status" FROM "users" WHERE "id" = ${userId}::uuid FOR UPDATE`,
    );
    if (!user) {
      throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND', message: 'Account not found' });
    }
    if (user.role !== expectedRole) {
      throw new ForbiddenException({
        code: 'ROLE_NOT_ALLOWED',
        message: 'Account role is not authorized for this wallet operation',
      });
    }
    if (user.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException({
        code: 'ACCOUNT_BLOCKED',
        message: 'Blocked accounts cannot perform wallet operations',
      });
    }
  }

  findPrincipalById(userId: string): Promise<AuthenticatedUser | null> {
    return this.prisma.user
      .findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          role: true,
          verificationLevel: true,
          status: true,
          phone: true,
        },
      })
      .then(
        (user) =>
          user && {
            userId: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            verificationLevel: user.verificationLevel,
            status: user.status,
            phone: user.phone,
          },
      );
  }

  createUser(
    tx: Prisma.TransactionClient,
    input: { name: string; phone: string; email?: string; passwordHash: string },
  ): Promise<UserWithCredentials> {
    return tx.user.create({
      data: {
        name: input.name.trim(),
        phone: input.phone,
        ...(input.email ? { email: input.email } : {}),
        passwordHash: input.passwordHash,
        role: UserRole.CUSTOMER,
        verificationLevel: VerificationLevel.BASIC,
        status: AccountStatus.ACTIVE,
      },
    });
  }

  async getMe(userId: string): Promise<Record<string, unknown>> {
    const user = await this.findPrincipalById(userId);
    if (!user)
      throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND', message: 'Account not found' });
    return { ...user };
  }

  async setStatus(
    actor: AuthenticatedUser,
    targetUserId: string,
    status: AccountStatus,
    reason: string,
    requestId?: string,
  ): Promise<Record<string, unknown>> {
    if (actor.role !== UserRole.ADMIN && actor.role !== UserRole.SUPPORT) {
      throw new ForbiddenException({
        code: 'ROLE_NOT_ALLOWED',
        message: 'Only administrators and support staff can change account status',
      });
    }
    if (actor.userId === targetUserId) {
      throw new ForbiddenException({
        code: 'SELF_ACCOUNT_STATUS_CHANGE_FORBIDDEN',
        message: 'You cannot change your own account status',
      });
    }
    const cleanReason = reason.trim();
    if (cleanReason.length < 3 || cleanReason.length > 500) {
      throw new BadRequestException({
        code: 'INVALID_STATUS_CHANGE_REASON',
        message: 'A reason between 3 and 500 characters is required',
      });
    }
    return this.prisma.$transaction(async (tx) => {
      const lockIds = [...new Set([actor.userId, targetUserId])].sort();
      const lockedAccounts = await tx.$queryRaw<
        Array<{ id: string; role: UserRole; status: AccountStatus }>
      >(Prisma.sql`
        SELECT "id", "role", "status" FROM "users"
        WHERE "id" IN (${Prisma.join(lockIds.map((id) => Prisma.sql`${id}::uuid`))})
        ORDER BY "id" FOR UPDATE
      `);
      const currentActor = lockedAccounts.find((user) => user.id === actor.userId);
      if (
        !currentActor ||
        currentActor.role !== actor.role ||
        currentActor.status !== AccountStatus.ACTIVE ||
        (currentActor.role !== UserRole.ADMIN && currentActor.role !== UserRole.SUPPORT)
      ) {
        throw new ForbiddenException({
          code: 'ROLE_NOT_ALLOWED',
          message: 'An active administrator or support user is required',
        });
      }
      const target = await tx.user.findUnique({ where: { id: targetUserId } });
      if (!target)
        throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND', message: 'Account not found' });
      if (
        actor.role === UserRole.SUPPORT &&
        target.role !== UserRole.CUSTOMER &&
        target.role !== UserRole.AGENT
      ) {
        throw new ForbiddenException({
          code: 'ROLE_NOT_ALLOWED',
          message: 'Support can only manage customer and agent accounts',
        });
      }
      const updated = await tx.user.update({
        where: { id: targetUserId },
        data: {
          status,
          blockReason: status === AccountStatus.BLOCKED ? cleanReason : null,
          blockedUntil: null,
        },
      });
      await tx.auditLog.create({
        data: {
          actorUserId: actor.userId,
          action: status === AccountStatus.BLOCKED ? 'ACCOUNT_BLOCKED' : 'ACCOUNT_UNBLOCKED',
          entityType: 'USER',
          entityId: updated.id,
          reason: cleanReason,
          requestId: this.safeRequestId(requestId),
          before: { status: target.status, blockReason: target.blockReason },
          after: { status: updated.status, blockReason: updated.blockReason },
        },
      });
      return this.safeUser(updated);
    });
  }

  /**
   * Velocity block set by the fraud checks (US-24): payments and top-ups are refused until
   * `blockedUntil`. Written by the system, so the audit row has no actor.
   */
  async applyVelocityBlock(userId: string, blockedUntil: Date, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const before = await tx.user.findUnique({
        where: { id: userId },
        select: { blockedUntil: true },
      });
      if (!before) {
        throw new NotFoundException({ code: 'ACCOUNT_NOT_FOUND', message: 'Account not found' });
      }
      await tx.user.update({ where: { id: userId }, data: { blockedUntil } });
      await tx.auditLog.create({
        data: {
          actorUserId: null,
          action: 'ACCOUNT_VELOCITY_BLOCKED',
          entityType: 'USER',
          entityId: userId,
          reason: reason.slice(0, 500),
          before: { blockedUntil: before.blockedUntil?.toISOString() ?? null },
          after: { blockedUntil: blockedUntil.toISOString() },
        },
      });
    });
  }

  private safeRequestId(requestId?: string): string | undefined {
    return requestId &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)
      ? requestId
      : undefined;
  }

  safeUser(
    user: Pick<
      UserWithCredentials,
      | 'id'
      | 'name'
      | 'email'
      | 'phone'
      | 'role'
      | 'verificationLevel'
      | 'status'
      | 'createdAt'
      | 'updatedAt'
    >,
  ): Record<string, unknown> {
    return {
      userId: user.id,
      name: user.name,
      email: user.email,
      phone: user.phone,
      role: user.role,
      verificationLevel: user.verificationLevel,
      status: user.status,
      createdAt: user.createdAt.toISOString(),
      updatedAt: user.updatedAt.toISOString(),
    };
  }
}
