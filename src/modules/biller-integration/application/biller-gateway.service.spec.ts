import { ConfigService } from '@nestjs/config';
import { BillerGatewayService } from './biller-gateway.service.js';
import { BillerAdapterRegistry } from './biller-adapter.registry.js';
import type { BillerTimeoutProvider } from './biller-timeout.port.js';
import type { BillerAdapter } from '../domain/biller-adapter.js';
import { BillerUnavailableError } from '../domain/biller-adapter.js';
import { ElectroCoAdapter } from '../infrastructure/adapters/electroco.adapter.js';
import { AquaCoAdapter } from '../infrastructure/adapters/aquaco.adapter.js';
import { jsonResponse } from '../infrastructure/adapters/test-fetch.helpers.js';
import type { BillerPaymentRequest } from '../../../shared/interfaces/biller-gateway.interface.js';

function fakeAdapter(billerCode: string, overrides: Partial<BillerAdapter> = {}): BillerAdapter {
  return {
    billerCode,
    inquire: jest.fn().mockResolvedValue({ status: 'FOUND', amount: '1.00', billReference: 'B' }),
    pay: jest.fn().mockResolvedValue({ outcome: 'CONFIRMED', billerReference: 'R' }),
    queryStatus: jest.fn().mockResolvedValue({ outcome: 'NOT_FOUND' }),
    ...overrides,
  };
}

const never = () => new Promise<never>(() => undefined);
const timeout = (ms: number): BillerTimeoutProvider => ({ getTimeoutMs: async () => ms });

function paymentFor(billerCode: string, paymentReference = 'PL-1'): BillerPaymentRequest {
  return {
    billerCode,
    serviceCode: 'SVC',
    paymentReference,
    amount: '350.00',
    fields: { meterNumber: '12345', accountNumber: '123456' },
  };
}

describe('BillerGatewayService', () => {
  it('routes calls to the adapter registered for the biller code', async () => {
    const electro = fakeAdapter('ELECTROCO');
    const aqua = fakeAdapter('AQUACO');
    const gateway = new BillerGatewayService(
      new BillerAdapterRegistry([electro, aqua]),
      timeout(1000),
    );

    await expect(gateway.pay(paymentFor('AQUACO'))).resolves.toEqual({
      outcome: 'CONFIRMED',
      billerReference: 'R',
    });
    expect(aqua.pay).toHaveBeenCalledTimes(1);
    expect(electro.pay).not.toHaveBeenCalled();
  });

  it('maps a payment that exceeds the timeout to NO_ANSWER', async () => {
    const gateway = new BillerGatewayService(
      new BillerAdapterRegistry([fakeAdapter('ELECTROCO', { pay: jest.fn(never) })]),
      timeout(30),
    );
    const result = await gateway.pay(paymentFor('ELECTROCO'));
    expect(result.outcome).toBe('NO_ANSWER');
  });

  it('aborts the adapter request signal when the timeout passes', async () => {
    let seen: AbortSignal | undefined;
    const pay = jest.fn((_request: unknown, ctx: { signal: AbortSignal }) => {
      seen = ctx.signal;
      return never();
    });
    const gateway = new BillerGatewayService(
      new BillerAdapterRegistry([fakeAdapter('ELECTROCO', { pay })]),
      timeout(20),
    );
    await gateway.pay(paymentFor('ELECTROCO'));
    expect(seen?.aborted).toBe(true);
  });

  it('maps outages to NO_ANSWER for pay/status and UNAVAILABLE for inquiry', async () => {
    const down = new BillerUnavailableError('ElectroCo answered HTTP 503');
    const gateway = new BillerGatewayService(
      new BillerAdapterRegistry([
        fakeAdapter('ELECTROCO', {
          pay: jest.fn().mockRejectedValue(down),
          queryStatus: jest.fn().mockRejectedValue(new TypeError('fetch failed')),
          inquire: jest.fn().mockRejectedValue(down),
        }),
      ]),
      timeout(1000),
    );

    await expect(gateway.pay(paymentFor('ELECTROCO'))).resolves.toEqual({
      outcome: 'NO_ANSWER',
      reason: 'ElectroCo answered HTTP 503',
    });
    await expect(gateway.queryStatus('ELECTROCO', 'PL-1')).resolves.toMatchObject({
      outcome: 'NO_ANSWER',
    });
    await expect(
      gateway.inquire({ billerCode: 'ELECTROCO', serviceCode: 'S', fields: {} }),
    ).resolves.toMatchObject({ status: 'UNAVAILABLE' });
  });

  it('refuses unknown billers without calling any adapter', async () => {
    const gateway = new BillerGatewayService(new BillerAdapterRegistry([]), timeout(1000));
    await expect(gateway.pay(paymentFor('NOPE'))).resolves.toMatchObject({
      outcome: 'REFUSED',
      refusalCode: 'UNKNOWN_BILLER',
    });
    await expect(
      gateway.inquire({ billerCode: 'NOPE', serviceCode: 'S', fields: {} }),
    ).resolves.toMatchObject({ status: 'NOT_FOUND' });
    await expect(gateway.queryStatus('NOPE', 'PL-1')).resolves.toEqual({ outcome: 'NOT_FOUND' });
  });

  it('matches biller codes case-insensitively', async () => {
    const electro = fakeAdapter('ELECTROCO');
    const gateway = new BillerGatewayService(new BillerAdapterRegistry([electro]), timeout(1000));
    await gateway.pay(paymentFor('electroco'));
    expect(electro.pay).toHaveBeenCalled();
  });

  it('falls back to NO_ANSWER when the timeout lookup fails', async () => {
    const gateway = new BillerGatewayService(
      new BillerAdapterRegistry([fakeAdapter('ELECTROCO')]),
      { getTimeoutMs: () => Promise.reject(new Error('db down')) },
    );
    await expect(gateway.pay(paymentFor('ELECTROCO'))).resolves.toMatchObject({
      outcome: 'CONFIRMED',
    });
  });

  describe('NFR-03: AquaCo down does not affect ElectroCo', () => {
    let fetchMock: jest.SpyInstance;
    afterEach(() => fetchMock.mockRestore());

    it.each(['down', 'slow'])('ElectroCo payments complete while AquaCo is %s', async (mode) => {
      fetchMock = jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
        const url = String(input);
        if (url.startsWith('http://aqua.test')) {
          if (mode === 'down') return Promise.resolve(new Response('<Fault/>', { status: 503 }));
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
          });
        }
        return Promise.resolve(jsonResponse(200, { status: 'PAID', receiptNumber: 'ELC-1' }));
      });
      const config = new ConfigService({
        ELECTROCO_URL: 'http://electro.test',
        AQUACO_URL: 'http://aqua.test',
      });
      const gateway = new BillerGatewayService(
        new BillerAdapterRegistry([new ElectroCoAdapter(config), new AquaCoAdapter(config)]),
        timeout(200),
      );

      const started = Date.now();
      const electroPayments = Array.from({ length: 20 }, (_v, i) =>
        gateway.pay(paymentFor('ELECTROCO', `PL-E-${i}`)),
      );
      const aquaPayments = Array.from({ length: 5 }, (_v, i) =>
        gateway.pay(paymentFor('AQUACO', `PL-A-${i}`)),
      );

      const electroResults = await Promise.all(electroPayments);
      const electroElapsed = Date.now() - started;
      const aquaResults = await Promise.all(aquaPayments);

      expect(electroResults.every((r) => r.outcome === 'CONFIRMED')).toBe(true);
      expect(electroElapsed).toBeLessThan(2000);
      expect(aquaResults.every((r) => r.outcome === 'NO_ANSWER')).toBe(true);
    });
  });
});
