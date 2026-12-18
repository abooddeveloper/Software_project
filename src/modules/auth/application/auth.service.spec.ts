import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';
import * as argon2 from 'argon2';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { RegistrationService } from './registration.service.js';
import { AuthService } from './auth.service.js';

describe('AuthService', () => {
  const user = {
    id: '956d5f68-89cd-4c4d-8a12-548cd302981d',
    name: 'Amina',
    email: 'amina@example.com',
    phone: null,
    passwordHash: '',
    role: UserRole.CUSTOMER,
    verificationLevel: VerificationLevel.BASIC,
    status: AccountStatus.ACTIVE,
    blockedUntil: null,
    blockReason: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let service: AuthService;
  const accounts = {
    findCredentialsByPhone: jest.fn(),
    findCredentialsByEmail: jest.fn(),
    recordSuccessfulLogin: jest.fn().mockResolvedValue(undefined),
    safeUser: jest.fn((account: typeof user) => ({
      userId: account.id,
      name: account.name,
      email: account.email,
      role: account.role,
      verificationLevel: account.verificationLevel,
      status: account.status,
    })),
  };
  const registration = { register: jest.fn() };
  const jwt = { signAsync: jest.fn().mockResolvedValue('signed-token') };
  const config = { get: jest.fn().mockReturnValue('15m') };

  beforeAll(async () => {
    user.passwordHash = await argon2.hash('correct horse battery staple', {
      type: argon2.argon2id,
    });
  });

  beforeEach(() => {
    accounts.findCredentialsByPhone.mockResolvedValue(user);
    accounts.findCredentialsByEmail.mockResolvedValue(user);
    service = new AuthService(
      accounts as unknown as AccountsService,
      registration as unknown as RegistrationService,
      jwt as never,
      config as never,
    );
  });

  it('authenticates valid credentials and issues a JWT without exposing password hash', async () => {
    const result = await service.login({
      phone: '01012340001',
      password: 'correct horse battery staple',
    });
    expect(accounts.findCredentialsByPhone).toHaveBeenCalledWith('01012340001');
    expect(jwt.signAsync).toHaveBeenCalledWith({ sub: user.id, role: UserRole.CUSTOMER });
    expect(result).toMatchObject({
      accessToken: 'signed-token',
      tokenType: 'Bearer',
      expiresIn: '15m',
    });
    expect(JSON.stringify(result)).not.toContain(user.passwordHash);
    expect(accounts.recordSuccessfulLogin).toHaveBeenCalledWith(user.id);
    expect(JSON.stringify(accounts.recordSuccessfulLogin.mock.calls)).not.toContain(
      user.passwordHash,
    );
    expect(JSON.stringify(accounts.recordSuccessfulLogin.mock.calls)).not.toContain('signed-token');
  });

  it.each([
    ['unknown email', null, 'correct horse battery staple'],
    ['wrong password', user, 'not the password'],
  ])('returns the same invalid credentials error for %s', async (_case, account, password) => {
    accounts.findCredentialsByPhone.mockResolvedValue(account);
    await expect(
      service.login({ phone: '01012340001', password: password as string }),
    ).rejects.toMatchObject({ response: expect.objectContaining({ code: 'INVALID_CREDENTIALS' }) });
    expect(accounts.recordSuccessfulLogin).not.toHaveBeenCalled();
  });
});
