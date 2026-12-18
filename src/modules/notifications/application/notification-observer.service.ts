import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import type { Subscription } from 'rxjs';
import {
  PAYMENT_EVENT_STREAM,
  type PaymentEventStream,
  type PaymentStatusChangedEvent,
} from '../../../shared/interfaces/payment-events.interface.js';
import {
  WALLET_EVENT_STREAM,
  type WalletEvent,
  type WalletEventStream,
} from '../../../shared/interfaces/wallet-public-service.interface.js';
import { NotificationsService } from './notifications.service.js';

/**
 * Observer: listens to payment and wallet events and hands them to NotificationsService.
 * Delivery runs in the background so a slow or failing SMS provider never delays or
 * breaks a payment (US-27 AC1).
 */
@Injectable()
export class NotificationObserver implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationObserver.name);
  private unsubscribePayments: (() => void) | null = null;
  private walletSubscription: Subscription | null = null;

  constructor(
    private readonly notifications: NotificationsService,
    @Optional() @Inject(PAYMENT_EVENT_STREAM) private readonly payments?: PaymentEventStream,
    @Optional() @Inject(WALLET_EVENT_STREAM) private readonly wallet?: WalletEventStream,
  ) {}

  onModuleInit(): void {
    if (this.payments) {
      this.unsubscribePayments = this.payments.subscribe((event) => this.onPaymentEvent(event));
    } else {
      this.logger.warn('No payment event stream registered; payment notifications are off');
    }
    if (this.wallet) {
      this.walletSubscription = this.wallet.events$.subscribe((event) => this.onWalletEvent(event));
    }
  }

  onModuleDestroy(): void {
    this.unsubscribePayments?.();
    this.walletSubscription?.unsubscribe();
  }

  onPaymentEvent(event: PaymentStatusChangedEvent): void {
    void this.notifications
      .handlePaymentEvent(event)
      .catch((error: unknown) =>
        this.logger.error(`Payment event ${event.eventId} not notified: ${String(error)}`),
      );
  }

  onWalletEvent(event: WalletEvent): void {
    void this.notifications
      .handleWalletEvent(event)
      .catch((error: unknown) =>
        this.logger.error(`Wallet event ${event.eventId} not notified: ${String(error)}`),
      );
  }
}
