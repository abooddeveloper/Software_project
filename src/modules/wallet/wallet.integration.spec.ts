import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';
import request from 'supertest';
import { ApiExceptionFilter } from '../../shared/exceptions/api-exception.filter.js';
import { ActiveAccountGuard, JwtAuthGuard } from '../../shared/guards/index.js';
import { AccountsService } from '../accounts/application/accounts.service.js';
import { JwtStrategy } from '../auth/infrastructure/jwt.strategy.js';
import { WalletController } from './presentation/wallet.controller.js';
import { WALLET_SERVICE } from '../../shared/interfaces/wallet-public-service.interface.js';

const secret = 'wallet-http-integration-secret-at-least-32';

describe('Wallet HTTP integration', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const accounts = { findPrincipalById: jest.fn() };
  const wallet = {
    getBalance: jest.fn(),
    getTransactionHistory: jest.fn(),
    topUp: jest.fn(),
  };
  const principal = {
    userId: 'c2f5c767-42ee-4c47-95f2-fbab6daae487',
    email: 'customer@example.com',
    name: 'Customer',
    role: UserRole.CUSTOMER,
    verificationLevel: VerificationLevel.BASIC,
    status: AccountStatus.ACTIVE,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret })],
      controllers: [WalletController],
      providers: [
        JwtStrategy,
        JwtAuthGuard,
        ActiveAccountGuard,
        { provide: ConfigService, useValue: { getOrThrow: () => secret } },
        { provide: AccountsService, useValue: accounts },
        { provide: WALLET_SERVICE, useValue: wallet },
      ],
    }).compile();
    app = module.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
    );
    app.useGlobalFilters(new ApiExceptionFilter());
    await app.init();
    jwt = module.get(JwtService);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    accounts.findPrincipalById.mockResolvedValue(principal);
    wallet.getBalance.mockResolvedValue({
      walletId: 'wallet-1',
      userId: principal.userId,
      available: { amount: '30.00', currency: 'EGP' },
      held: { amount: '5.00', currency: 'EGP' },
      total: { amount: '35.00', currency: 'EGP' },
      currency: 'EGP',
      asOf: new Date().toISOString(),
    });
    wallet.getTransactionHistory.mockResolvedValue({ items: [], nextCursor: null });
    wallet.topUp.mockResolvedValue({
      topUpId: '8a75d87a-33bd-4f83-a5b3-8e567b152e4f',
      walletId: 'wallet-1',
      userId: principal.userId,
      method: 'SIMULATED_CARD',
      businessReference: 'TOPUP:test',
      ledgerTransactionId: 'ledger-1',
      amount: { amount: '25.00', currency: 'EGP' },
      status: 'POSTED',
      available: { amount: '55.00', currency: 'EGP' },
      held: { amount: '5.00', currency: 'EGP' },
      total: { amount: '60.00', currency: 'EGP' },
      currency: 'EGP',
      createdAt: new Date().toISOString(),
    });
  });

  afterAll(async () => app.close());

  async function token(): Promise<string> {
    return jwt.signAsync({ sub: principal.userId, role: principal.role });
  }

  it('serves only the authenticated user wallet even when a different userId is queried', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/wallet?userId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          available: { amount: '30.00' },
          held: { amount: '5.00' },
          total: { amount: '35.00' },
          currency: 'EGP',
        }),
      );
    expect(wallet.getBalance).toHaveBeenCalledWith(principal.userId);
  });

  it('passes validated history pagination, date, type and sort filters to the wallet service', async () => {
    await request(app.getHttpServer())
      .get(
        '/api/v1/wallet/transactions?limit=10&type=TOP_UP_CARD&sort=asc&from=2026-12-01T00:00:00.000Z',
      )
      .set('Authorization', `Bearer ${await token()}`)
      .expect(200)
      .expect({ items: [], nextCursor: null });
    expect(wallet.getTransactionHistory).toHaveBeenCalledWith(
      principal.userId,
      expect.objectContaining({ limit: 10, type: 'TOP_UP_CARD', sort: 'asc' }),
    );
  });

  it('validates top-up request DTOs before dispatching', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/wallet/topups')
      .set('Authorization', `Bearer ${await token()}`)
      .send({ method: 'SIMULATED_CARD', amount: '1.001', idempotencyKey: 'bad', cardToken: 'tok' })
      .expect(400);
    expect(wallet.topUp).not.toHaveBeenCalled();
  });

  it('dispatches a valid top-up command with the authenticated principal', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/wallet/topups')
      .set('Authorization', `Bearer ${await token()}`)
      .send({
        method: 'SIMULATED_CARD',
        amount: '25.00',
        idempotencyKey: 'http-idem-1',
        cardToken: 'tok_simulated',
      })
      .expect(201)
      .expect(({ body }) =>
        expect(body).toMatchObject({ status: 'POSTED', amount: { amount: '25.00' } }),
      );
    expect(wallet.topUp).toHaveBeenCalledWith(
      expect.objectContaining({ actorUserId: principal.userId, actorRole: UserRole.CUSTOMER }),
    );
  });

  it('rejects a card top-up request that tries to name another customer', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/wallet/topups')
      .set('Authorization', `Bearer ${await token()}`)
      .send({
        method: 'SIMULATED_CARD',
        amount: '10.00',
        idempotencyKey: 'other-customer-card-topup',
        cardToken: 'tok_simulated',
        customerUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      })
      .expect(400);
    expect(wallet.topUp).not.toHaveBeenCalled();
  });

  it('blocks invalid JWTs and blocked account wallet operations', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/wallet')
      .set('Authorization', 'Bearer invalid')
      .expect(401);
    accounts.findPrincipalById.mockResolvedValueOnce({
      ...principal,
      status: AccountStatus.BLOCKED,
    });
    await request(app.getHttpServer())
      .get('/api/v1/wallet')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('ACCOUNT_BLOCKED'));
  });
});
