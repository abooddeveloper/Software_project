import { Module } from '@nestjs/common';
import { AccountsController } from './presentation/accounts.controller.js';
import { AccountsService } from './application/accounts.service.js';

@Module({
  controllers: [AccountsController],
  providers: [AccountsService],
  exports: [AccountsService],
})
export class AccountsModule {}
