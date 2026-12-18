import { Controller, Get, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AccountStatus, UserRole, VerificationLevel } from '@prisma/client';
import type { INestApplication } from '@nestjs/common';
import { ConflictException, UnauthorizedException, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { CurrentUser } from '../../shared/decorators/current-user.decorator.js';
import { Roles } from '../../shared/decorators/roles.decorator.js';
import { ApiExceptionFilter } from '../../shared/exceptions/api-exception.filter.js';
import { ActiveAccountGuard, JwtAuthGuard, RolesGuard } from '../../shared/guards/index.js';
import type { AuthenticatedUser } from '../../shared/interfaces/authenticated-user.interface.js';
import { AccountsService } from '../accounts/application/accounts.service.js';
import { AccountsController } from '../accounts/presentation/accounts.controller.js';
import { AuthService } from './application/auth.service.js';
import { AuthController } from './presentation/auth.controller.js';
import { JwtStrategy } from './infrastructure/jwt.strategy.js';

const secret = 'integration-test-secret-with-minimum-length';

@Controller('auth-test')
class AuthTestController {
  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Get('admin')
  @UseGuards(JwtAuthGuard, RolesGuard)
  @Roles(UserRole.ADMIN)
  admin(@CurrentUser() user: AuthenticatedUser) {
    return user;
  }

  @Get('wallet')
  @UseGuards(JwtAuthGuard, ActiveAccountGuard)
  wallet() {
    return { allowed: true };
  }
}

describe('JWT and account access integration', () => {
  let app: INestApplication;
  let jwt: JwtService;
  const accounts = {
    findPrincipalById: jest.fn(),
    getMe: jest.fn(),
    setStatus: jest.fn(),
  };
  const auth = { register: jest.fn(), login: jest.fn() };
  const principal: AuthenticatedUser = {
    userId: '956d5f68-89cd-4c4d-8a12-548cd302981d',
    email: 'customer@example.com',
    name: 'Test Customer',
    role: UserRole.CUSTOMER,
    verificationLevel: VerificationLevel.BASIC,
    status: AccountStatus.ACTIVE,
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      imports: [PassportModule, JwtModule.register({ secret, signOptions: { expiresIn: '15m' } })],
      controllers: [AuthTestController, AuthController, AccountsController],
      providers: [
        JwtStrategy,
        JwtAuthGuard,
        RolesGuard,
        ActiveAccountGuard,
        { provide: ConfigService, useValue: { getOrThrow: () => secret } },
        { provide: AccountsService, useValue: accounts },
        { provide: AuthService, useValue: auth },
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
    accounts.findPrincipalById.mockResolvedValue(principal);
    accounts.getMe.mockResolvedValue({ ...principal });
    auth.register.mockResolvedValue({
      user: { ...principal },
      walletId: 'b7caadfd-475f-4e91-bf3d-478f9d6938f8',
    });
    auth.login.mockResolvedValue({
      accessToken: 'signed-token',
      tokenType: 'Bearer',
      expiresIn: '15m',
    });
  });

  afterAll(async () => app.close());

  async function token(): Promise<string> {
    return jwt.signAsync({ sub: principal.userId, role: principal.role });
  }

  it('authenticates a valid JWT and provides the current account profile', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/auth-test/me')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ userId: principal.userId, role: 'CUSTOMER' }),
      );
  });

  it('accepts registration through the documented HTTP endpoint', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        name: 'Amina Hassan',
        email: 'amina@example.com',
        password: 'correct horse battery staple',
      })
      .expect(201)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          user: { verificationLevel: 'BASIC' },
          walletId: expect.any(String),
        }),
      );
    expect(auth.register).toHaveBeenCalledWith({
      name: 'Amina Hassan',
      email: 'amina@example.com',
      password: 'correct horse battery staple',
    });
  });

  it('returns the shared duplicate-email error envelope from registration', async () => {
    auth.register.mockRejectedValueOnce(
      new ConflictException({
        code: 'EMAIL_ALREADY_REGISTERED',
        message: 'An account with this email already exists',
      }),
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({
        name: 'Amina Hassan',
        email: 'amina@example.com',
        password: 'correct horse battery staple',
      })
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'EMAIL_ALREADY_REGISTERED',
          statusCode: 409,
          path: '/api/v1/auth/register',
        }),
      );
  });

  it('validates registration DTO input before the application service', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/register')
      .send({ name: '', email: 'invalid', password: 'short', extra: true })
      .expect(400);
    expect(auth.register).not.toHaveBeenCalled();
  });

  it('returns a generic invalid-credentials error from the login endpoint', async () => {
    auth.login.mockRejectedValueOnce(
      new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Email or password is incorrect',
      }),
    );
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'unknown@example.com', password: 'wrong-password' })
      .expect(401)
      .expect(({ body }) => expect(body.code).toBe('INVALID_CREDENTIALS'));
  });

  it('returns the bearer token from a successful login endpoint', async () => {
    await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email: 'customer@example.com', password: 'correct horse battery staple' })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ accessToken: 'signed-token', tokenType: 'Bearer' }),
      );
  });

  it('returns the account profile through GET /accounts/me with a valid JWT', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/accounts/me')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ userId: principal.userId, verificationLevel: 'BASIC' }),
      );
    expect(accounts.getMe).toHaveBeenCalledWith(principal.userId);
  });

  it('rejects an invalid token', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/auth-test/me')
      .set('Authorization', 'Bearer not-a-valid-token')
      .expect(401)
      .expect(({ body }) => expect(body.code).toBe('INVALID_OR_MISSING_TOKEN'));
  });

  it('enforces roles for protected routes', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/auth-test/admin')
      .set('Authorization', `Bearer ${await token()}`)
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('ROLE_NOT_ALLOWED'));
  });

  it('rejects blocked account wallet operations while leaving profile access available', async () => {
    accounts.findPrincipalById.mockResolvedValue({ ...principal, status: AccountStatus.BLOCKED });
    const bearer = `Bearer ${await token()}`;
    await request(app.getHttpServer())
      .get('/api/v1/auth-test/me')
      .set('Authorization', bearer)
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/v1/auth-test/wallet')
      .set('Authorization', bearer)
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('ACCOUNT_BLOCKED'));
  });
});
