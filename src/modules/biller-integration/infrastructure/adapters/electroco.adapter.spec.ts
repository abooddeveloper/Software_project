import { ConfigService } from '@nestjs/config';
import { ElectroCoAdapter } from './electroco.adapter.js';
import { BillerUnavailableError } from '../../domain/biller-adapter.js';
import { context, jsonResponse } from './test-fetch.helpers.js';

describe('ElectroCoAdapter (REST JSON)', () => {
  const adapter = new ElectroCoAdapter(new ConfigService({ ELECTROCO_URL: 'http://electro.test' }));
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('has the ELECTROCO biller code', () => {
    expect(adapter.billerCode).toBe('ELECTROCO');
  });

  it('maps a found bill to FOUND', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        meterNumber: '12345',
        billId: 'EB-12345-202612',
        amountDue: '350.00',
        customerName: 'Ahmed Hassan',
      }),
    );

    const result = await adapter.inquire(
      {
        billerCode: 'ELECTROCO',
        serviceCode: 'ELECTRICITY_BILL',
        fields: { meterNumber: '12345' },
      },
      context(),
    );

    expect(result).toEqual({
      status: 'FOUND',
      amount: '350.00',
      billReference: 'EB-12345-202612',
      customerName: 'Ahmed Hassan',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('http://electro.test/api/bills/12345');
  });

  it('maps an unknown meter (404) to NOT_FOUND', async () => {
    fetchMock.mockResolvedValue(jsonResponse(404, { error: 'METER_NOT_FOUND' }));
    const result = await adapter.inquire(
      {
        billerCode: 'ELECTROCO',
        serviceCode: 'ELECTRICITY_BILL',
        fields: { meterNumber: '99999' },
      },
      context(),
    );
    expect(result.status).toBe('NOT_FOUND');
  });

  it('returns NOT_FOUND without calling ElectroCo when the meter number is missing', async () => {
    const result = await adapter.inquire(
      { billerCode: 'ELECTROCO', serviceCode: 'ELECTRICITY_BILL', fields: {} },
      context(),
    );
    expect(result.status).toBe('NOT_FOUND');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends our payment as ElectroCo JSON and maps PAID to CONFIRMED', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { status: 'PAID', receiptNumber: 'ELC-1', paymentReference: 'PL-1' }),
    );

    const result = await adapter.pay(
      {
        billerCode: 'ELECTROCO',
        serviceCode: 'ELECTRICITY_BILL',
        paymentReference: 'PL-1',
        amount: '350.00',
        fields: { meterNumber: '12345' },
      },
      context(),
    );

    expect(result).toEqual({ outcome: 'CONFIRMED', billerReference: 'ELC-1' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://electro.test/api/payments');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      paymentReference: 'PL-1',
      meterNumber: '12345',
      amount: '350.00',
    });
  });

  it('maps a rejection to REFUSED with a clear reason', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(422, { status: 'REJECTED', errorCode: 'AMOUNT_MISMATCH', message: 'x' }),
    );
    const result = await adapter.pay(
      {
        billerCode: 'ELECTROCO',
        serviceCode: 'ELECTRICITY_BILL',
        paymentReference: 'PL-2',
        amount: '10.00',
        fields: { meterNumber: '12345' },
      },
      context(),
    );
    expect(result).toEqual({
      outcome: 'REFUSED',
      refusalCode: 'AMOUNT_MISMATCH',
      refusalReason: expect.stringContaining('amount') as unknown as string,
    });
  });

  it('throws BillerUnavailableError on a 5xx answer', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: 'SERVICE_UNAVAILABLE' }));
    await expect(
      adapter.pay(
        {
          billerCode: 'ELECTROCO',
          serviceCode: 'ELECTRICITY_BILL',
          paymentReference: 'PL-3',
          amount: '350.00',
          fields: { meterNumber: '12345' },
        },
        context(),
      ),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
  });

  it('maps status queries: PAID -> CONFIRMED, 404 -> NOT_FOUND', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { status: 'PAID', receiptNumber: 'ELC-9', paymentReference: 'PL-9' }),
    );
    await expect(adapter.queryStatus('PL-9', context())).resolves.toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'ELC-9',
    });
    expect(fetchMock.mock.calls[0][0]).toBe('http://electro.test/api/payments/PL-9');

    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: 'PAYMENT_NOT_FOUND' }));
    await expect(adapter.queryStatus('PL-10', context())).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });
  });
});
