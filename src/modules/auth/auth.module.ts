import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AccountsModule } from '../accounts/accounts.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import { AuthService } from './application/auth.service.js';
import { RegistrationService } from './application/registration.service.js';
import { JwtStrategy } from './infrastructure/jwt.strategy.js';
import { AuthController } from './presentation/auth.controller.js';

@Module({
  imports: [
    AccountsModule,
    WalletModule,
    PassportModule,
    JwtModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        signOptions: {
          expiresIn: config.get<string>(
            'JWT_ACCESS_TTL',
            '15m',
          ) as `${number}${'s' | 'm' | 'h' | 'd'}`,
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, RegistrationService, JwtStrategy],
  exports: [AuthService],
})
export class AuthModule {}
