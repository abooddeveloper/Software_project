import { createHmac } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { ElectroCoAdapter, egpToPiasters, piastersToEgp } from './electroco.adapter.js';
import { BillerUnavailableError } from '../../domain/biller-adapter.js';
import { context, jsonResponse } from './test-fetch.helpers.js';

const SECRET = 'spec-electroco-signing-secret';

function headersOf(init: RequestInit): Record<string, string> {
  return init.headers as Record<string, string>;
}

/** Recomputes the v2 signature: HMAC-SHA256 of `${timestamp}.${body}` with the shared secret. */
function expectSigned(init: RequestInit, body: string): void {
  const headers = headersOf(init);
  const timestamp = headers['x-electroco-timestamp'];
  expect(timestamp).toMatch(/^\d+$/);
  const expected = createHmac('sha256', SECRET).update(`${timestamp}.${body}`).digest('hex');
  expect(headers['x-electroco-signature']).toBe(expected);
}

describe('ElectroCoAdapter (REST JSON, API v2)', () => {
  const adapter = new ElectroCoAdapter(
    new ConfigService({ ELECTROCO_URL: 'http://electro.test', ELECTROCO_SIGNING_SECRET: SECRET }),
  );
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => fetchMock.mockRestore());

  it('has the ELECTROCO biller code', () => {
    expect(adapter.billerCode).toBe('ELECTROCO');
  });

  describe('EGP <-> piasters conversion', () => {
    it.each([
      ['350.00', 35000],
      ['1200.50', 120050],
      ['75.25', 7525],
      ['0.01', 1],
      ['0.29', 29],
      ['1.1', 110],
      ['9999.99', 999999],
    ])('converts %s EGP to %i piasters exactly', (egp, piasters) => {
      expect(egpToPiasters(egp)).toBe(piasters);
    });

    it('rejects amounts with fractions of a piaster or invalid input', () => {
      expect(() => egpToPiasters('1.005')).toThrow();
      expect(() => egpToPiasters('abc')).toThrow();
    });

    it.each([
      [35000, '350.00'],
      [120050, '1200.50'],
      [7525, '75.25'],
      [1, '0.01'],
      [29, '0.29'],
    ])('converts %i piasters to %s EGP', (piasters, egp) => {
      expect(piastersToEgp(piasters)).toBe(egp);
    });

    it('returns undefined for non-integer or negative piasters', () => {
      expect(piastersToEgp(350.5)).toBeUndefined();
      expect(piastersToEgp('35000')).toBeUndefined();
      expect(piastersToEgp(-1)).toBeUndefined();
    });
  });

  it('sends a signed v2 inquiry and maps the bill (piasters) to FOUND (EGP)', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        meterNo: '12345',
        billId: 'EB-12345-202612',
        dueAmountPiasters: 35000,
        holderName: 'Ahmed Hassan',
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
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://electro.test/v2/bills/12345');
    expect(init.method).toBe('GET');
    expectSigned(init, '');
  });

  it('treats an inquiry answer without integer piasters as unavailable', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { meterNo: '12345', billId: 'B', dueAmountPiasters: '350.00' }),
    );
    await expect(
      adapter.inquire(
        {
          billerCode: 'ELECTROCO',
          serviceCode: 'ELECTRICITY_BILL',
          fields: { meterNumber: '12345' },
        },
        context(),
      ),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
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

  it('sends a signed v2 payment in piasters and maps PAID to CONFIRMED', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, { state: 'PAID', confirmationId: 'ELC-1', txnRef: 'PL-1' }),
    );

    const result = await adapter.pay(
      {
        billerCode: 'ELECTROCO',
        serviceCode: 'ELECTRICITY_BILL',
        paymentReference: 'PL-1',
        amount: '1200.50',
        fields: { meterNumber: '67890' },
      },
      context(),
    );

    expect(result).toEqual({ outcome: 'CONFIRMED', billerReference: 'ELC-1' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://electro.test/v2/payments');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      txnRef: 'PL-1',
      meterNo: '67890',
      amountPiasters: 120050,
    });
    expect(headersOf(init)['content-type']).toBe('application/json');
    expectSigned(init, init.body as string);
  });

  it('maps a v2 rejection to REFUSED with a clear reason', async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(422, { state: 'REJECTED', rejectCode: 'AMOUNT_MISMATCH', txnRef: 'PL-2' }),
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

  it('treats a rejected signature (401) as unavailable, not as a refusal', async () => {
    fetchMock.mockResolvedValue(jsonResponse(401, { error: 'INVALID_SIGNATURE' }));
    await expect(
      adapter.pay(
        {
          billerCode: 'ELECTROCO',
          serviceCode: 'ELECTRICITY_BILL',
          paymentReference: 'PL-4',
          amount: '350.00',
          fields: { meterNumber: '12345' },
        },
        context(),
      ),
    ).rejects.toBeInstanceOf(BillerUnavailableError);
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

  it('maps signed v2 status queries: PAID -> CONFIRMED, 404 -> NOT_FOUND', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(200, { state: 'PAID', confirmationId: 'ELC-9', txnRef: 'PL-9' }),
    );
    await expect(adapter.queryStatus('PL-9', context())).resolves.toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'ELC-9',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://electro.test/v2/payments/PL-9');
    expectSigned(init, '');

    fetchMock.mockResolvedValueOnce(jsonResponse(404, { error: 'PAYMENT_NOT_FOUND' }));
    await expect(adapter.queryStatus('PL-10', context())).resolves.toEqual({
      outcome: 'NOT_FOUND',
    });
  });

  it('uses the development signing secret when none is configured', async () => {
    const withDefault = new ElectroCoAdapter(
      new ConfigService({ ELECTROCO_URL: 'http://electro.test' }),
    );
    fetchMock.mockResolvedValue(jsonResponse(404, { error: 'PAYMENT_NOT_FOUND' }));
    await withDefault.queryStatus('PL-11', context());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = headersOf(init);
    const expected = createHmac('sha256', 'dev-electroco-signing-secret')
      .update(`${headers['x-electroco-timestamp']}.`)
      .digest('hex');
    expect(headers['x-electroco-signature']).toBe(expected);
  });
});
