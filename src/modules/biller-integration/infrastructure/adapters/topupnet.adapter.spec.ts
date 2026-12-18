import { ConfigService } from '@nestjs/config';
import { TopUpNetAdapter } from './topupnet.adapter.js';
import { BillerUnavailableError } from '../../domain/biller-adapter.js';
import { context, jsonResponse } from './test-fetch.helpers.js';

describe('TopUpNetAdapter (asynchronous REST JSON)', () => {
  const adapter = new TopUpNetAdapter(new ConfigService({ TOPUPNET_URL: 'http://topup.test' }));
  let fetchMock: jest.SpyInstance;

  const payment = {
    billerCode: 'TOPUPNET',
    serviceCode: 'MOBILE_TOPUP',
    paymentReference: 'PL-1',
    amount: '50.00',
    fields: { mobileNumber: '01012345678' },
  };

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('does not support inquiry and never calls TopUpNet for it', async () => {
    const result = await adapter.inquire(
      { billerCode: 'TOPUPNET', serviceCode: 'MOBILE_TOPUP', fields: {} },
      context(),
    );
    expect(result.status).toBe('NOT_FOUND');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps "accepted" to ACCEPTED (the result comes later by callback)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(202, { status: 'accepted', transactionId: 'TN-1', reference: 'PL-1' }),
    );
    await expect(adapter.pay(payment, context())).resolves.toEqual({
      outcome: 'ACCEPTED',
      billerReference: 'TN-1',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://topup.test/v1/topups');
    expect(JSON.parse(init.body as string)).toEqual({
      reference: 'PL-1',
      msisdn: '01012345678',
      amount: '50.00',
    });
  });

  it('maps a synchronous rejection (400) to REFUSED', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, { status: 'rejected', errorCode: 'TN_BAD_REQUEST', errorMessage: 'x' }),
    );
    await expect(adapter.pay(payment, context())).resolves.toMatchObject({
      outcome: 'REFUSED',
      refusalCode: 'INVALID_REQUEST',
    });
  });

  it('throws BillerUnavailableError when TopUpNet is down', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, {}));
    await expect(adapter.pay(payment, context())).rejects.toBeInstanceOf(BillerUnavailableError);
  });

  it('maps status queries', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { reference: 'PL-1', transactionId: 'TN-1', status: 'success' }),
    );
    await expect(adapter.queryStatus('PL-1', context())).resolves.toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'TN-1',
    });

    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { reference: 'PL-2', status: 'failed', errorCode: 'TN_INVALID_MSISDN' }),
    );
    await expect(adapter.queryStatus('PL-2', context())).resolves.toMatchObject({
      outcome: 'REFUSED',
      refusalCode: 'INVALID_MOBILE_NUMBER',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse(200, { reference: 'PL-3', status: 'pending' }));
    await expect(adapter.queryStatus('PL-3', context())).resolves.toMatchObject({
      outcome: 'NO_ANSWER',
    });

    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: 'TN_NOT_FOUND' }));
    await expect(adapter.queryStatus('PL-4', context())).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });
  });
});
