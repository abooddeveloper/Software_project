import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { WalletProvisioningService } from '../../wallet/application/wallet-provisioning.service.js';
import { RegistrationService } from './registration.service.js';

describe('RegistrationService', () => {
  const userId = '956d5f68-89cd-4c4d-8a12-548cd302981d';
  const walletId = 'b7caadfd-475f-4e91-bf3d-478f9d6938f8';
  let service: RegistrationService;
  let tx: {
    user: { findUnique: jest.Mock; create: jest.Mock };
    wallet: { create: jest.Mock };
    ledgerAccount: { createMany: jest.Mock };
    auditLog: { create: jest.Mock };
  };
  let prisma: { $transaction: jest.Mock };

  beforeEach(() => {
    tx = {
      user: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockImplementation(({ data }) =>
          Promise.resolve({
            id: userId,
            ...data,
            role: UserRole.CUSTOMER,
            verificationLevel: VerificationLevel.BASIC,
            status: AccountStatus.ACTIVE,
            createdAt: new Date('2026-12-17T00:00:00.000Z'),
            updatedAt: new Date('2026-12-17T00:00:00.000Z'),
          }),
        ),
      },
      wallet: { create: jest.fn().mockResolvedValue({ id: walletId }) },
      ledgerAccount: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
      auditLog: { create: jest.fn().mockResolvedValue({}) },
    };
    prisma = { $transaction: jest.fn((work: (context: unknown) => unknown) => work(tx)) };
    const accounts = new AccountsService({} as PrismaService);
    const walletProvisioning = new WalletProvisioningService({
      provisionForWallet: jest.fn().mockResolvedValue(undefined),
    } as never);
    service = new RegistrationService(
      prisma as unknown as PrismaService,
      accounts,
      walletProvisioning,
    );
  });

  it('creates a BASIC customer and provisions wallet ledger accounts within one transaction', async () => {
    const result = await service.register({
      name: 'Amina Hassan',
      email: ' AMINA@Example.com ',
      password: 'correct horse battery staple',
    });

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(tx.user.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          name: 'Amina Hassan',
          email: 'amina@example.com',
          phone: null,
          role: UserRole.CUSTOMER,
          verificationLevel: VerificationLevel.BASIC,
          status: AccountStatus.ACTIVE,
        }),
      }),
    );
    const createCall = tx.user.create.mock.calls[0]?.[0] as { data: { passwordHash: string } };
    const created = createCall.data;
    expect(created.passwordHash).not.toBe('correct horse battery staple');
    expect(created.passwordHash).toMatch(/^\$argon2id\$/);
    expect(result).toMatchObject({ walletId, user: { userId, verificationLevel: 'BASIC' } });
    expect(JSON.stringify(result)).not.toContain('passwordHash');
    expect(JSON.stringify(result)).not.toContain(created.passwordHash);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          actorUserId: userId,
          action: 'USER_REGISTERED',
          entityType: 'USER',
          entityId: userId,
          after: expect.objectContaining({ walletId, role: UserRole.CUSTOMER }),
        }),
      }),
    );
    expect(JSON.stringify(tx.auditLog.create.mock.calls)).not.toContain(created.passwordHash);
  });

  it('rejects duplicate normalized email before creating an account', async () => {
    tx.user.findUnique.mockResolvedValue({ id: userId });
    await expect(
      service.register({
        name: 'Amina',
        email: 'AMINA@example.com',
        password: 'correct horse battery staple',
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'EMAIL_ALREADY_REGISTERED' }),
    });
    expect(tx.user.create).not.toHaveBeenCalled();
    expect(tx.wallet.create).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
