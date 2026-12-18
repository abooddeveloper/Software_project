import { Injectable } from '@nestjs/common';
import { Subject } from 'rxjs';
import type {
  WalletEvent,
  WalletEventStream,
} from '../../../shared/interfaces/wallet-public-service.interface.js';

@Injectable()
export class WalletEventBus implements WalletEventStream {
  private readonly events = new Subject<WalletEvent>();
  readonly events$ = this.events.asObservable();

  publish(event: WalletEvent): void {
    this.events.next(event);
  }
}
