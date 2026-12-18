import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  handleRequest<TUser = unknown>(error: unknown, user: TUser): TUser {
    if (error || !user) {
      throw new UnauthorizedException({
        code: 'INVALID_OR_MISSING_TOKEN',
        message: 'A valid access token is required',
      });
    }
    return user;
  }
}
