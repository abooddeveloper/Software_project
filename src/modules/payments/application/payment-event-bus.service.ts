import { Injectable, Logger } from '@nestjs/common';
import type {
  PaymentEventStream,
  PaymentStatusChangedEvent,
} from '../../../shared/interfaces/payment-events.interface.js';

/** Observer: in-process publisher of committed payment state changes. */
@Injectable()
export class PaymentEventBus implements PaymentEventStream {
  private readonly logger = new Logger(PaymentEventBus.name);
  private readonly listeners = new Set<
    (event: PaymentStatusChangedEvent) => Promise<void> | void
  >();

  subscribe(listener: (event: PaymentStatusChangedEvent) => Promise<void> | void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  publish(event: PaymentStatusChangedEvent): void {
    for (const listener of this.listeners) {
      // A failing subscriber (e.g. notifications) must never affect the payment itself.
      Promise.resolve()
        .then(() => listener(event))
        .catch((error: unknown) =>
          this.logger.error(
            `Payment event listener failed for ${event.payload.paymentReference}`,
            error instanceof Error ? error.stack : undefined,
          ),
        );
    }
  }
}
