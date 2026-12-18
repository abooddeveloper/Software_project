import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { TopUpNetCallbackService } from './topupnet-callback.service.js';
import { BillerCallbackBus } from './biller-callback-bus.service.js';
import type {
  BillerCallbackRecord,
  BillerCallbackRepository,
} from './biller-callback.repository.port.js';
import type { BillerCallbackEvent } from '../../../shared/interfaces/biller-gateway.interface.js';

const SECRET = 'unit-test-topupnet-secret';

class InMemoryCallbackRepository implements BillerCallbackRepository {
  readonly records: BillerCallbackRecord[] = [];
  async recordIfNew(record: BillerCallbackRecord): Promise<boolean> {
    const exists = this.records.some(
      (r) =>
        r.billerCode === record.billerCode &&
        r.paymentReference === record.paymentReference &&
        r.outcome === record.outcome,
    );
    if (!exists) this.records.push(record);
    return !exists;
  }
}

function sign(body: string, secret = SECRET): string {
  return createHmac('sha256', secret).update(body).digest('hex');
}

function setup() {
  const repository = new InMemoryCallbackRepository();
  const bus = new BillerCallbackBus();
  const events: BillerCallbackEvent[] = [];
  bus.subscribe((event) => {
    events.push(event);
  });
  const service = new TopUpNetCallbackService(
    new ConfigService({ TOPUPNET_CALLBACK_SECRET: SECRET }),
    repository,
    bus,
  );
  return { service, repository, events };
}

const success = JSON.stringify({
  reference: 'PL-1',
  transactionId: 'TN-1',
  status: 'success',
  timestamp: '2026-12-18T10:00:00Z',
});

describe('TopUpNetCallbackService', () => {
  it('accepts a correctly signed callback and publishes CONFIRMED', async () => {
    const { service, events, repository } = setup();
    const result = await service.handle(Buffer.from(success), sign(success));

    expect(result).toBe('ACCEPTED');
    expect(repository.records).toHaveLength(1);
    expect(events).toEqual([
      {
        billerCode: 'TOPUPNET',
        paymentReference: 'PL-1',
        outcome: 'CONFIRMED',
        billerReference: 'TN-1',
        receivedAt: expect.any(String) as unknown as string,
      },
    ]);
  });

  it('publishes REFUSED with a mapped reason for a failed callback', async () => {
    const { service, events } = setup();
    const body = JSON.stringify({
      reference: 'PL-2',
      transactionId: 'TN-2',
      status: 'failed',
      errorCode: 'TN_INVALID_MSISDN',
      errorMessage: 'Mobile number is not active',
    });
    await expect(service.handle(Buffer.from(body), sign(body))).resolves.toBe('ACCEPTED');
    expect(events[0]).toMatchObject({
      paymentReference: 'PL-2',
      outcome: 'REFUSED',
      refusalCode: 'INVALID_MOBILE_NUMBER',
    });
  });

  it.each([
    ['a wrong secret', sign(success, 'another-secret-entirely')],
    ['a missing signature', undefined],
    ['a malformed signature', 'zz'],
  ])('rejects a callback with %s and publishes nothing', async (_label, signature) => {
    const { service, events, repository } = setup();
    await expect(service.handle(Buffer.from(success), signature)).resolves.toBe(
      'INVALID_SIGNATURE',
    );
    expect(events).toHaveLength(0);
    expect(repository.records).toHaveLength(0);
  });

  it('rejects a body that was changed after signing', async () => {
    const { service } = setup();
    const signature = sign(success);
    const tampered = success.replace('success', 'failed');
    await expect(service.handle(Buffer.from(tampered), signature)).resolves.toBe(
      'INVALID_SIGNATURE',
    );
  });

  it('rejects a missing raw body', async () => {
    const { service } = setup();
    await expect(service.handle(undefined, sign(success))).resolves.toBe('INVALID_SIGNATURE');
  });

  it('ignores a duplicate callback: stored once, published once', async () => {
    const { service, events, repository } = setup();
    const again = success.replace('10:00:00Z', '10:00:01Z');

    await expect(service.handle(Buffer.from(success), sign(success))).resolves.toBe('ACCEPTED');
    await expect(service.handle(Buffer.from(again), sign(again))).resolves.toBe('DUPLICATE');

    expect(repository.records).toHaveLength(1);
    expect(events).toHaveLength(1);
  });

  it('reports INVALID_PAYLOAD for a signed body it cannot understand', async () => {
    const { service, events } = setup();
    for (const body of ['not json', JSON.stringify({ reference: 'PL-1', status: 'maybe' })]) {
      await expect(service.handle(Buffer.from(body), sign(body))).resolves.toBe('INVALID_PAYLOAD');
    }
    expect(events).toHaveLength(0);
  });
});
