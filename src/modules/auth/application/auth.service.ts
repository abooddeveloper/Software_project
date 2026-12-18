import { AccountStatus } from '@prisma/client';
import { ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { AccountsService } from '../../accounts/application/accounts.service.js';
import { RegistrationService } from './registration.service.js';

@Injectable()
export class AuthService {
  constructor(
    private readonly accounts: AccountsService,
    private readonly registration: RegistrationService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  register(input: {
    name: string;
    phone: string;
    email?: string;
    password: string;
  }): Promise<Record<string, unknown>> {
    return this.registration.register(input);
  }

  async login(input: {
    phone?: string;
    email?: string;
    password: string;
  }): Promise<Record<string, unknown>> {
    const identifier = input.phone?.trim() || input.email?.trim().toLowerCase();
    if (!identifier) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Phone number or password is incorrect',
      });
    }
    const user = input.phone
      ? await this.accounts.findCredentialsByPhone(identifier)
      : await this.accounts.findCredentialsByEmail(identifier);
    const valid = user
      ? await argon2.verify(user.passwordHash, input.password).catch(() => false)
      : false;
    if (!user || !valid) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Phone number or password is incorrect',
      });
    }
    if (user.status !== AccountStatus.ACTIVE) {
      throw new ForbiddenException({
        code: 'ACCOUNT_BLOCKED',
        message: 'This account is blocked',
      });
    }
    const accessToken = await this.jwt.signAsync({ sub: user.id, role: user.role });
    await this.accounts.recordSuccessfulLogin(user.id);
    return {
      accessToken,
      tokenType: 'Bearer',
      expiresIn: this.config.get<string>('JWT_ACCESS_TTL', '15m'),
      user: this.accounts.safeUser(user),
    };
  }
}
