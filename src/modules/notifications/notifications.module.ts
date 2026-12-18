import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module.js';
import { WalletModule } from '../wallet/wallet.module.js';
import {
  MockPushProvider,
  MockSmsProvider,
  PUSH_PROVIDER,
  SMS_PROVIDER,
} from './application/notification-providers.js';
import { NotificationObserver } from './application/notification-observer.service.js';
import { NotificationsService } from './application/notifications.service.js';
import { NotificationsController } from './presentation/notifications.controller.js';

@Module({
  imports: [WalletModule, PaymentsModule],
  controllers: [NotificationsController],
  providers: [
    MockSmsProvider,
    MockPushProvider,
    { provide: SMS_PROVIDER, useExisting: MockSmsProvider },
    { provide: PUSH_PROVIDER, useExisting: MockPushProvider },
    NotificationsService,
    NotificationObserver,
  ],
  exports: [NotificationsService],
})
export class NotificationsModule {}
