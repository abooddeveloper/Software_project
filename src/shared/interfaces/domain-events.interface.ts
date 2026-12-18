import type { Observable } from 'rxjs';
import type { MoneyDto } from './ledger-public-service.interface.js';
import type { WalletEvent, WalletToppedUpEvent } from './wallet-public-service.interface.js';
import type { UserRoleValue, VerificationLevelValue } from './shared-enums.interface.js';

export interface DomainEvent<TName extends string, TPayload> {
  eventId: string;
  name: TName;
  occurredAt: string;
  payload: TPayload;
}

export type UserRegisteredEvent = DomainEvent<
  'UserRegistered',
  {
    userId: string;
    role: UserRoleValue;
    verificationLevel: VerificationLevelValue;
    walletId: string;
  }
>;

export type PaymentCompletedEvent = DomainEvent<
  'PaymentCompleted',
  { paymentReference: string; customerUserId: string; amount: MoneyDto; fee: MoneyDto }
>;

export type PaymentFailedEvent = DomainEvent<
  'PaymentFailed',
  { paymentReference: string; customerUserId: string; reasonCode: string }
>;

export type PayLinkDomainEvent =
  | UserRegisteredEvent
  | WalletToppedUpEvent
  | Exclude<WalletEvent, WalletToppedUpEvent>
  | PaymentCompletedEvent
  | PaymentFailedEvent;

/** Shared consumption contract. A future durable broker adapter may implement this shape. */
export interface PayLinkEventStream {
  readonly events$: Observable<PayLinkDomainEvent>;
}

export const PAYLINK_EVENT_STREAM = Symbol('PAYLINK_EVENT_STREAM');
