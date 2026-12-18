import { Injectable, UnauthorizedException } from '@nestjs/common';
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
    email: string;
    password: string;
  }): Promise<Record<string, unknown>> {
    return this.registration.register(input);
  }

  async login(input: { email: string; password: string }): Promise<Record<string, unknown>> {
    const user = await this.accounts.findCredentialsByEmail(input.email.trim().toLowerCase());
    const valid = user
      ? await argon2.verify(user.passwordHash, input.password).catch(() => false)
      : false;
    if (!user || !valid) {
      throw new UnauthorizedException({
        code: 'INVALID_CREDENTIALS',
        message: 'Email or password is incorrect',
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
