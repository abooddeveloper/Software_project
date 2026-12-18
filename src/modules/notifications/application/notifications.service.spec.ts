import { NotificationChannel, NotificationStatus, Prisma } from '@prisma/client';
import { Subject } from 'rxjs';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import type {
  PaymentEventStream,
  PaymentStatusChangedEvent,
  PaymentStatusValue,
} from '../../../shared/interfaces/payment-events.interface.js';
import type {
  WalletEvent,
  WalletEventStream,
} from '../../../shared/interfaces/wallet-public-service.interface.js';
import { MockPushProvider, MockSmsProvider } from './notification-providers.js';
import { NotificationObserver } from './notification-observer.service.js';
import { NotificationsService } from './notifications.service.js';

const templates = [
  [
    'PAYMENT_COMPLETED',
    'SMS',
    'Done {{biller}} {{amount}} fee {{fee}} total {{total}} ref {{reference}}',
  ],
  ['PAYMENT_COMPLETED', 'PUSH', 'Push done {{reference}}'],
  [
    'PAYMENT_FAILED',
    'SMS',
    'Failed {{biller}} {{amount}}: {{reason}}. Money returned. {{reference}}',
  ],
  ['PAYMENT_FAILED', 'PUSH', 'Push failed {{reference}}'],
  ['PAYMENT_REFUNDED', 'SMS', 'Refunded {{total}} {{reference}}'],
  ['PAYMENT_REFUNDED', 'PUSH', 'Push refunded {{reference}}'],
  ['PAYMENT_UNKNOWN', 'SMS', 'Processing {{total}}, money held not lost {{reference}}'],
  ['PAYMENT_UNKNOWN', 'PUSH', 'Push processing {{reference}}'],
  ['PAYMENT_REJECTED', 'SMS', 'Rejected {{amount}}: {{reason}} {{reference}}'],
  ['PAYMENT_REJECTED', 'PUSH', 'Push rejected {{reference}}'],
  ['WALLET_TOPPED_UP', 'SMS', 'Topped up {{amount}} {{reference}}'],
  ['WALLET_TOPPED_UP', 'PUSH', 'Push topped up {{amount}}'],
].map(([code, channel, body]) => ({ code, channel, body, isActive: true }));

type Row = {
  id: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  attempts: number;
  lastError: string | null;
  sentAt: Date | null;
  sourceEventId: string;
  message: string;
  recipientUserId: string;
  recipientAddress: string | null;
  paymentReference: string | null;
  templateCode: string;
};

function fakePrisma(maxRetries = '3') {
  const rows: Row[] = [];
  const prisma = {
    rows,
    notificationTemplate: {
      findMany: jest.fn(({ where }: { where: { code: string } }) =>
        Promise.resolve(templates.filter((t) => t.code === where.code)),
      ),
    },
    businessSetting: {
      findUnique: jest.fn(() =>
        Promise.resolve({ key: 'NOTIFICATION_MAX_RETRIES', value: maxRetries }),
      ),
    },
    user: { findUnique: jest.fn(() => Promise.resolve({ phone: '+201000000001' })) },
    notification: {
      create: jest.fn(
        ({ data }: { data: Omit<Row, 'id' | 'attempts' | 'lastError' | 'sentAt'> }) => {
          if (
            rows.some((r) => r.sourceEventId === data.sourceEventId && r.channel === data.channel)
          ) {
            return Promise.reject(
              new Prisma.PrismaClientKnownRequestError('duplicate', {
                code: 'P2002',
                clientVersion: 'test',
              }),
            );
          }
          const row: Row = {
            ...data,
            id: `n${rows.length + 1}`,
            attempts: 0,
            lastError: null,
            sentAt: null,
          };
          rows.push(row);
          return Promise.resolve(row);
        },
      ),
      update: jest.fn(({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
        const row = rows.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        return Promise.resolve(row);
      }),
      findMany: jest.fn(() =>
        Promise.resolve(
          rows.map((r) => ({
            ...r,
            businessReference: null,
            createdAt: new Date('2026-12-18T10:00:00Z'),
          })),
        ),
      ),
    },
  };
  return prisma;
}

function paymentEvent(
  toStatus: PaymentStatusValue,
  extra: Partial<PaymentStatusChangedEvent['payload']> = {},
): PaymentStatusChangedEvent {
  return {
    eventId: `evt-${toStatus}`,
    name: 'PaymentStatusChanged',
    occurredAt: '2026-12-18T10:00:00.000Z',
    payload: {
      paymentReference: 'PAY-20261218-0001',
      payerUserId: '6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11',
      billerCode: 'ELECTROCO',
      billerName: 'ElectroCo',
      amount: '100.00',
      fee: '2.50',
      total: '102.50',
      fromStatus: 'SENT_TO_BILLER',
      toStatus,
      ...extra,
    },
  };
}

function setup(maxRetries = '3') {
  const prisma = fakePrisma(maxRetries);
  const sms = new MockSmsProvider();
  sms.random = () => 1;
  const push = new MockPushProvider();
  const smsSend = jest.spyOn(sms, 'send');
  const pushSend = jest.spyOn(push, 'send');
  const service = new NotificationsService(prisma as unknown as PrismaService, sms, push);
  service.retryDelay = jest.fn(() => Promise.resolve());
  return { prisma, sms, push, smsSend, pushSend, service };
}

describe('NotificationsService (US-26)', () => {
  it('sends an SMS and a push with biller, amount, fee, total and reference on COMPLETED', async () => {
    const { prisma, service, smsSend, pushSend } = setup();
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(smsSend).toHaveBeenCalledWith(
      '+201000000001',
      'Done ElectroCo 100.00 fee 2.50 total 102.50 ref PAY-20261218-0001',
    );
    expect(pushSend).toHaveBeenCalledWith(
      '6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11',
      'Push done PAY-20261218-0001',
    );
    expect(prisma.rows.map((r) => [r.channel, r.status, r.attempts])).toEqual([
      ['SMS', 'DELIVERED', 1],
      ['PUSH', 'DELIVERED', 1],
    ]);
  });

  it.each([
    ['FAILED', 'Failed ElectroCo 100.00: Biller refused. Money returned. PAY-20261218-0001'],
    ['REFUNDED', 'Refunded 102.50 PAY-20261218-0001'],
    ['UNKNOWN', 'Processing 102.50, money held not lost PAY-20261218-0001'],
    ['REJECTED', 'Rejected 100.00: Biller refused PAY-20261218-0001'],
  ] as const)('notifies on %s from the template', async (status, text) => {
    const { service, smsSend, pushSend } = setup();
    await service.handlePaymentEvent(
      paymentEvent(status, { reasonCode: 'BILLER_REJECTED', reasonMessage: 'Biller refused' }),
    );
    expect(smsSend).toHaveBeenCalledWith('+201000000001', text);
    expect(pushSend).toHaveBeenCalledTimes(1);
  });

  it('falls back to the reason code when there is no reason message', async () => {
    const { service, smsSend } = setup();
    await service.handlePaymentEvent(
      paymentEvent('REJECTED', { reasonCode: 'DAILY_LIMIT_EXCEEDED' }),
    );
    expect(smsSend).toHaveBeenCalledWith(
      '+201000000001',
      'Rejected 100.00: DAILY_LIMIT_EXCEEDED PAY-20261218-0001',
    );
  });

  it('ignores intermediate statuses', async () => {
    const { service, prisma } = setup();
    await service.handlePaymentEvent(paymentEvent('FUNDS_HELD'));
    await service.handlePaymentEvent(paymentEvent('SENT_TO_BILLER'));
    expect(prisma.rows).toHaveLength(0);
  });

  it('sends the SMS to the walk-in customer phone when given', async () => {
    const { service, smsSend, prisma } = setup();
    await service.handlePaymentEvent(paymentEvent('COMPLETED', { notifyPhone: '+201222222222' }));
    expect(smsSend).toHaveBeenCalledWith('+201222222222', expect.any(String));
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it('does not notify twice for a redelivered event', async () => {
    const { service, smsSend } = setup();
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(smsSend).toHaveBeenCalledTimes(1);
  });

  it('marks the SMS UNDELIVERED when the user has no phone', async () => {
    const { service, prisma, smsSend } = setup();
    prisma.user.findUnique.mockResolvedValueOnce({ phone: null } as never);
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(smsSend).not.toHaveBeenCalled();
    expect(prisma.rows[0]).toMatchObject({
      status: 'UNDELIVERED',
      lastError: 'No phone number on file',
    });
  });

  it('notifies the wallet owner of a top-up and ignores other wallet events', async () => {
    const { service, smsSend, prisma } = setup();
    await service.handleWalletEvent({
      eventId: 'evt-topup',
      name: 'WalletToppedUp',
      occurredAt: '2026-12-18T10:00:00.000Z',
      payload: {
        walletId: 'w1',
        ownerUserId: 'u1',
        amount: { amount: '250.00', currency: 'EGP' },
        method: 'SIMULATED_CARD',
        businessReference: 'TOPUP-1',
        ledgerTransactionId: 'l1',
      },
    });
    await service.handleWalletEvent({
      eventId: 'evt-held',
      name: 'FundsHeld',
      occurredAt: '2026-12-18T10:00:00.000Z',
      payload: {
        walletId: 'w1',
        paymentReference: 'PAY-1',
        amount: { amount: '1.00', currency: 'EGP' },
        ledgerTransactionId: 'l2',
      },
    });
    expect(smsSend).toHaveBeenCalledWith('+201000000001', 'Topped up 250.00 TOPUP-1');
    expect(prisma.rows).toHaveLength(2);
  });

  it('lists the current user notifications', async () => {
    const { service, prisma } = setup();
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    const items = await service.listForUser('6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11', 10);
    expect(prisma.notification.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { recipientUserId: '6a0c39f1-3c3b-4f6f-9b9d-2f6c1f0d9a11' },
        take: 10,
      }),
    );
    expect(items[0]).toMatchObject({
      channel: 'SMS',
      status: 'DELIVERED',
      paymentReference: 'PAY-20261218-0001',
    });
  });
});

describe('SMS retries (US-27)', () => {
  it('retries 3 times then marks UNDELIVERED with the last error (AC2)', async () => {
    const { service, sms, smsSend, prisma, pushSend } = setup();
    sms.setFailureHook(() => true);
    await expect(service.handlePaymentEvent(paymentEvent('COMPLETED'))).resolves.toBeUndefined();
    expect(smsSend).toHaveBeenCalledTimes(4);
    expect(service.retryDelay).toHaveBeenCalledTimes(3);
    expect(prisma.rows[0]).toMatchObject({
      channel: 'SMS',
      status: 'UNDELIVERED',
      attempts: 4,
      lastError: 'Mock SMS provider unavailable',
    });
    expect(pushSend).toHaveBeenCalledTimes(1);
  });

  it('stops after the first successful retry and marks SENT (AC3)', async () => {
    const { service, sms, smsSend, prisma } = setup();
    let calls = 0;
    sms.setFailureHook(() => (calls += 1) === 1);
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(smsSend).toHaveBeenCalledTimes(2);
    expect(prisma.rows[0]).toMatchObject({ status: 'DELIVERED', attempts: 2, lastError: null });
  });

  it('reads the retry count from business_settings', async () => {
    const { service, sms, smsSend } = setup('1');
    sms.setFailureHook(() => true);
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(smsSend).toHaveBeenCalledTimes(2);
  });

  it('marks a failed push UNDELIVERED without retrying', async () => {
    const { service, push, prisma } = setup();
    jest.spyOn(push, 'send').mockRejectedValue(new Error('push down'));
    await service.handlePaymentEvent(paymentEvent('COMPLETED'));
    expect(prisma.rows[1]).toMatchObject({
      status: 'UNDELIVERED',
      attempts: 1,
      lastError: 'push down',
    });
  });

  it('never throws to the payment flow when storage fails (AC1)', async () => {
    const { service, prisma } = setup();
    prisma.notification.create.mockRejectedValue(new Error('db down'));
    await expect(service.handlePaymentEvent(paymentEvent('COMPLETED'))).resolves.toBeUndefined();
  });
});

describe('MockSmsProvider', () => {
  afterEach(() => {
    delete process.env.MOCK_SMS_FAIL_RATE;
  });
  it('fails according to MOCK_SMS_FAIL_RATE', async () => {
    const sms = new MockSmsProvider();
    process.env.MOCK_SMS_FAIL_RATE = '1';
    sms.random = () => 0.99;
    await expect(sms.send('+201000000001', 'x')).rejects.toThrow('Mock SMS provider unavailable');
    process.env.MOCK_SMS_FAIL_RATE = '0';
    await expect(sms.send('+201000000001', 'x')).resolves.toBeUndefined();
    process.env.MOCK_SMS_FAIL_RATE = 'garbage';
    expect(sms.failRate()).toBe(0);
  });
});

describe('NotificationObserver', () => {
  it('subscribes to payment and wallet streams and unsubscribes on shutdown', async () => {
    const unsubscribe = jest.fn();
    let listener: ((event: PaymentStatusChangedEvent) => void) | undefined;
    const payments: PaymentEventStream = {
      subscribe: (fn) => {
        listener = fn as (event: PaymentStatusChangedEvent) => void;
        return unsubscribe;
      },
    };
    const walletEvents = new Subject<WalletEvent>();
    const wallet: WalletEventStream = { events$: walletEvents.asObservable() };
    const service = {
      handlePaymentEvent: jest.fn().mockRejectedValue(new Error('boom')),
      handleWalletEvent: jest.fn().mockResolvedValue(undefined),
    };
    const observer = new NotificationObserver(
      service as unknown as NotificationsService,
      payments,
      wallet,
    );
    observer.onModuleInit();
    listener?.(paymentEvent('COMPLETED'));
    walletEvents.next({ eventId: 'e', name: 'FundsHeld' } as WalletEvent);
    await new Promise((resolve) => setImmediate(resolve));
    expect(service.handlePaymentEvent).toHaveBeenCalledTimes(1);
    expect(service.handleWalletEvent).toHaveBeenCalledTimes(1);
    observer.onModuleDestroy();
    expect(unsubscribe).toHaveBeenCalled();
  });

  it('boots without a payment stream', () => {
    const observer = new NotificationObserver({} as NotificationsService);
    expect(() => observer.onModuleInit()).not.toThrow();
    observer.onModuleDestroy();
  });
});
