import { createHmac } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { TopUpNetCallbackController } from './topupnet-callback.controller.js';
import { TopUpNetCallbackService } from '../application/topupnet-callback.service.js';
import { BillerCallbackBus } from '../application/biller-callback-bus.service.js';
import {
  BILLER_CALLBACK_REPOSITORY,
  type BillerCallbackRecord,
} from '../application/biller-callback.repository.port.js';

const SECRET = 'controller-test-topupnet-secret';

describe('POST /biller-callbacks/topupnet', () => {
  let app: INestApplication;
  const stored = new Set<string>();
  const published = jest.fn();

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [TopUpNetCallbackController],
      providers: [
        TopUpNetCallbackService,
        BillerCallbackBus,
        {
          provide: ConfigService,
          useValue: new ConfigService({ TOPUPNET_CALLBACK_SECRET: SECRET }),
        },
        {
          provide: BILLER_CALLBACK_REPOSITORY,
          useValue: {
            recordIfNew: (record: BillerCallbackRecord) => {
              const key = `${record.billerCode}|${record.paymentReference}|${record.outcome}`;
              if (stored.has(key)) return Promise.resolve(false);
              stored.add(key);
              return Promise.resolve(true);
            },
          },
        },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ rawBody: true, logger: false });
    await app.init();
    app.get(BillerCallbackBus).subscribe(published);
  });

  afterAll(async () => {
    await app.close();
  });

  // Signed exactly as sent: the signature covers the raw bytes, not re-serialized JSON.
  const body = '{"reference":"PL-77", "transactionId":"TN-77","status":"success"}';
  const signature = createHmac('sha256', SECRET).update(body).digest('hex');

  it('returns 200 for a valid callback and 200 again for its duplicate, publishing once', async () => {
    const send = () =>
      request(app.getHttpServer())
        .post('/biller-callbacks/topupnet')
        .set('content-type', 'application/json')
        .set('x-topupnet-signature', signature)
        .send(body);

    await send().expect(200, { status: 'accepted' });
    await send().expect(200, { status: 'duplicate' });
    expect(published).toHaveBeenCalledTimes(1);
  });

  it('returns 401 for an invalid signature', async () => {
    await request(app.getHttpServer())
      .post('/biller-callbacks/topupnet')
      .set('content-type', 'application/json')
      .set('x-topupnet-signature', '0'.repeat(64))
      .send(body)
      .expect(401);
  });
});
