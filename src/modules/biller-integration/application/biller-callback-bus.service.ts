import { Injectable, Logger } from '@nestjs/common';
import type {
  BillerCallbackEvent,
  BillerCallbackStream,
} from '../../../shared/interfaces/biller-gateway.interface.js';

type Listener = (event: BillerCallbackEvent) => Promise<void> | void;

/** In-process Observer for verified, de-duplicated biller callbacks. */
@Injectable()
export class BillerCallbackBus implements BillerCallbackStream {
  private readonly logger = new Logger(BillerCallbackBus.name);
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Delivers to every listener; one failing listener does not stop the others. */
  async publish(event: BillerCallbackEvent): Promise<void> {
    await Promise.all(
      [...this.listeners].map(async (listener) => {
        try {
          await listener(event);
        } catch (error) {
          this.logger.error(
            `Callback listener failed for ${event.billerCode}/${event.paymentReference}`,
            error instanceof Error ? error.stack : String(error),
          );
        }
      }),
    );
  }
}
