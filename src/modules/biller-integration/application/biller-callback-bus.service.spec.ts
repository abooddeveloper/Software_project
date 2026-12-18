import { BillerCallbackBus } from './biller-callback-bus.service.js';
import type { BillerCallbackEvent } from '../../../shared/interfaces/biller-gateway.interface.js';

const event: BillerCallbackEvent = {
  billerCode: 'TOPUPNET',
  paymentReference: 'PL-1',
  outcome: 'CONFIRMED',
  receivedAt: '2026-12-18T10:00:00.000Z',
};

describe('BillerCallbackBus', () => {
  it('delivers events to every subscriber until it unsubscribes', async () => {
    const bus = new BillerCallbackBus();
    const first = jest.fn();
    const second = jest.fn();
    const unsubscribe = bus.subscribe(first);
    bus.subscribe(second);

    await bus.publish(event);
    unsubscribe();
    await bus.publish(event);

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
  });

  it('keeps delivering to other subscribers when one fails', async () => {
    const bus = new BillerCallbackBus();
    const healthy = jest.fn();
    bus.subscribe(() => Promise.reject(new Error('boom')));
    bus.subscribe(healthy);

    await expect(bus.publish(event)).resolves.toBeUndefined();
    expect(healthy).toHaveBeenCalledWith(event);
  });
});
