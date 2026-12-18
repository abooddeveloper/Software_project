import { ForbiddenException } from '@nestjs/common';
import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import { AccountsService } from './accounts.service.js';

describe('AccountsService account status policy', () => {
  const actor: AuthenticatedUser = {
    userId: '956d5f68-89cd-4c4d-8a12-548cd302981d',
    email: 'support@example.com',
    name: 'Support',
    role: UserRole.SUPPORT,
    verificationLevel: VerificationLevel.BASIC,
    status: AccountStatus.ACTIVE,
  };
  const target = {
    id: 'b7caadfd-475f-4e91-bf3d-478f9d6938f8',
    name: 'Customer',
    email: 'customer@example.com',
    phone: null,
    passwordHash: 'never-return-this',
    role: UserRole.CUSTOMER,
    verificationLevel: VerificationLevel.BASIC,
    status: AccountStatus.ACTIVE,
    blockedUntil: null,
    blockReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  const tx = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn() },
    $queryRaw: jest
      .fn()
      .mockResolvedValue([
        { id: actor.userId, role: UserRole.SUPPORT, status: AccountStatus.ACTIVE },
      ]),
  };
  const prisma = { $transaction: jest.fn((work: (txArg: typeof tx) => unknown) => work(tx)) };
  const service = new AccountsService(prisma as unknown as PrismaService);

  beforeEach(() => {
    tx.user.findUnique.mockResolvedValue(target);
    tx.$queryRaw.mockResolvedValue([
      { id: actor.userId, role: UserRole.SUPPORT, status: AccountStatus.ACTIVE },
    ]);
    tx.user.update.mockImplementation(({ data }) => Promise.resolve({ ...target, ...data }));
    tx.auditLog.create.mockResolvedValue({});
  });

  it('allows Support to block a customer and writes the audit record atomically', async () => {
    const result = await service.setStatus(
      actor,
      target.id,
      AccountStatus.BLOCKED,
      'Suspected account abuse',
      'a1dcb62f-1e74-4fc0-8a63-8bd9f5a3b222',
    );
    expect(result).toMatchObject({ status: AccountStatus.BLOCKED });
    expect(JSON.stringify(result)).not.toContain('never-return-this');
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: actor.userId,
          action: 'ACCOUNT_BLOCKED',
          reason: 'Suspected account abuse',
          requestId: 'a1dcb62f-1e74-4fc0-8a63-8bd9f5a3b222',
        }),
      }),
    );
    expect(JSON.stringify(tx.auditLog.create.mock.calls)).toContain('Suspected account abuse');
  });

  it('prevents Support from changing privileged accounts', async () => {
    tx.user.findUnique.mockResolvedValue({ ...target, role: UserRole.ADMIN });
    await expect(
      service.setStatus(actor, target.id, AccountStatus.BLOCKED, 'Reason'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('prevents an operator from changing their own status', async () => {
    await expect(
      service.setStatus(actor, actor.userId, AccountStatus.BLOCKED, 'Reason'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('rejects an account that was blocked after authentication', async () => {
    tx.$queryRaw.mockResolvedValue([
      { id: actor.userId, role: UserRole.SUPPORT, status: AccountStatus.BLOCKED },
    ]);
    await expect(
      service.setStatus(actor, target.id, AccountStatus.BLOCKED, 'Reason'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.user.update).not.toHaveBeenCalled();
  });

  it('does not persist an untrusted request header as an audit request ID', async () => {
    await service.setStatus(actor, target.id, AccountStatus.BLOCKED, 'Reason', 'eyJhbGci.fake.jwt');
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ requestId: undefined }) }),
    );
  });
});

describe('AccountsService.applyVelocityBlock', () => {
  const userId = 'b7caadfd-475f-4e91-bf3d-478f9d6938f8';
  const tx = {
    user: { findUnique: jest.fn(), update: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const prisma = { $transaction: jest.fn((work: (txArg: typeof tx) => unknown) => work(tx)) };
  const service = new AccountsService(prisma as unknown as PrismaService);

  it('sets blocked_until and writes a system audit record', async () => {
    tx.user.findUnique.mockResolvedValue({ blockedUntil: null });
    const until = new Date('2026-12-18T10:10:00.000Z');
    await service.applyVelocityBlock(userId, until, 'Velocity rule');
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: userId },
      data: { blockedUntil: until },
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actorUserId: null,
        action: 'ACCOUNT_VELOCITY_BLOCKED',
        entityId: userId,
        after: { blockedUntil: until.toISOString() },
      }),
    });
  });

  it('fails for an unknown account', async () => {
    tx.user.findUnique.mockResolvedValue(null);
    await expect(service.applyVelocityBlock(userId, new Date(), 'Velocity rule')).rejects.toThrow(
      'Account not found',
    );
  });
});
