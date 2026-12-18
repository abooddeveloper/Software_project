import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
  BillInquiryRequest,
  BillInquiryResult,
  BillerGateway,
  BillerPaymentRequest,
  BillerPaymentResult,
  BillerStatusResult,
} from '../../../shared/interfaces/biller-gateway.interface.js';
import type { BillerAdapter, BillerCallContext } from '../domain/biller-adapter.js';
import { BillerAdapterRegistry } from './biller-adapter.registry.js';
import {
  BILLER_TIMEOUT_PROVIDER,
  DEFAULT_BILLER_TIMEOUT_MS,
  type BillerTimeoutProvider,
} from './biller-timeout.port.js';

class BillerTimeoutError extends Error {}

/**
 * Public BillerGateway: routes each call to the biller's adapter, enforces the biller timeout
 * and turns timeouts, connection errors and 5xx answers into NO_ANSWER (inquiry: UNAVAILABLE).
 * Each call is independent, so one slow or failing biller cannot block the others.
 */
@Injectable()
export class BillerGatewayService implements BillerGateway {
  private readonly logger = new Logger(BillerGatewayService.name);

  constructor(
    private readonly registry: BillerAdapterRegistry,
    @Inject(BILLER_TIMEOUT_PROVIDER) private readonly timeouts: BillerTimeoutProvider,
  ) {}

  async inquire(request: BillInquiryRequest): Promise<BillInquiryResult> {
    const adapter = this.registry.find(request.billerCode);
    if (!adapter) return { status: 'NOT_FOUND', reason: `Unknown biller ${request.billerCode}` };
    try {
      return await this.call(adapter, 'inquire', (context) => adapter.inquire(request, context));
    } catch (error) {
      return { status: 'UNAVAILABLE', reason: this.describe(adapter, error) };
    }
  }

  async pay(request: BillerPaymentRequest): Promise<BillerPaymentResult> {
    const adapter = this.registry.find(request.billerCode);
    if (!adapter) {
      return {
        outcome: 'REFUSED',
        refusalCode: 'UNKNOWN_BILLER',
        refusalReason: `Unknown biller ${request.billerCode}`,
      };
    }
    try {
      return await this.call(adapter, 'pay', (context) => adapter.pay(request, context));
    } catch (error) {
      return { outcome: 'NO_ANSWER', reason: this.describe(adapter, error) };
    }
  }

  async queryStatus(billerCode: string, paymentReference: string): Promise<BillerStatusResult> {
    const adapter = this.registry.find(billerCode);
    if (!adapter) return { outcome: 'NOT_FOUND' };
    try {
      return await this.call(adapter, 'queryStatus', (context) =>
        adapter.queryStatus(paymentReference, context),
      );
    } catch (error) {
      return { outcome: 'NO_ANSWER', reason: this.describe(adapter, error) };
    }
  }

  private async call<T>(
    adapter: BillerAdapter,
    operation: string,
    run: (context: BillerCallContext) => Promise<T>,
  ): Promise<T> {
    const timeoutMs = await this.timeoutMs();
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new BillerTimeoutError(`No answer within ${timeoutMs} ms`));
      }, timeoutMs);
    });
    try {
      return await Promise.race([run({ signal: controller.signal }), timedOut]);
    } catch (error) {
      this.logger.warn(
        `${adapter.billerCode} ${operation} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async timeoutMs(): Promise<number> {
    try {
      const value = await this.timeouts.getTimeoutMs();
      return Number.isFinite(value) && value > 0 ? value : DEFAULT_BILLER_TIMEOUT_MS;
    } catch (error) {
      this.logger.warn(`Could not read biller timeout, using default: ${String(error)}`);
      return DEFAULT_BILLER_TIMEOUT_MS;
    }
  }

  private describe(adapter: BillerAdapter, error: unknown): string {
    if (error instanceof BillerTimeoutError) return `${adapter.billerCode}: ${error.message}`;
    return error instanceof Error ? error.message : `${adapter.billerCode} gave no answer`;
  }
}
