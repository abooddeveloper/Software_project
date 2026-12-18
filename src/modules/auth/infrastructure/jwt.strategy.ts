import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AccountsService } from '../../accounts/application/accounts.service.js';

interface JwtPayload {
  sub: string;
  role?: string;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    config: ConfigService,
    private readonly accounts: AccountsService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
      algorithms: ['HS256'],
    });
  }

  async validate(payload: JwtPayload) {
    if (!payload?.sub)
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: 'Invalid access token' });
    const user = await this.accounts.findPrincipalById(payload.sub);
    if (!user)
      throw new UnauthorizedException({ code: 'INVALID_TOKEN', message: 'Invalid access token' });
    return user;
  }
}
