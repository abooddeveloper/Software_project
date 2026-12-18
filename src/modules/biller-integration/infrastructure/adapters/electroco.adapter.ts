import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
  BillInquiryRequest,
  BillInquiryResult,
  BillerPaymentRequest,
  BillerPaymentResult,
  BillerStatusResult,
} from '../../../../shared/interfaces/biller-gateway.interface.js';
import {
  BillerUnavailableError,
  type BillerAdapter,
  type BillerCallContext,
} from '../../domain/biller-adapter.js';
import { mapElectroCoError } from '../../domain/refusal-codes.js';
import { baseUrl, optionalString, parseJson, send } from './http.js';

const NAME = 'ElectroCo';

/** ElectroCo: synchronous REST JSON API. */
@Injectable()
export class ElectroCoAdapter implements BillerAdapter {
  readonly billerCode = 'ELECTROCO';
  private readonly url: string;

  constructor(config: ConfigService) {
    this.url = baseUrl(config.get<string>('ELECTROCO_URL'), 'http://localhost:4001');
  }

  async inquire(
    request: BillInquiryRequest,
    context: BillerCallContext,
  ): Promise<BillInquiryResult> {
    const meterNumber = request.fields.meterNumber;
    if (!meterNumber) return { status: 'NOT_FOUND', reason: 'meterNumber is required' };

    const answer = await send(NAME, `${this.url}/api/bills/${encodeURIComponent(meterNumber)}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: context.signal,
    });
    if (answer.status === 404) {
      return { status: 'NOT_FOUND', reason: 'The electricity meter number was not found' };
    }
    const body = parseJson(NAME, answer);
    const amount = optionalString(body.amountDue);
    if (answer.status !== 200 || !amount) {
      throw new BillerUnavailableError(`${NAME} inquiry answered HTTP ${answer.status}`);
    }
    return {
      status: 'FOUND',
      amount,
      billReference: optionalString(body.billId) ?? meterNumber,
      customerName: optionalString(body.customerName),
    };
  }

  async pay(
    request: BillerPaymentRequest,
    context: BillerCallContext,
  ): Promise<BillerPaymentResult> {
    const answer = await send(NAME, `${this.url}/api/payments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        paymentReference: request.paymentReference,
        meterNumber: request.fields.meterNumber,
        amount: request.amount,
      }),
      signal: context.signal,
    });
    return this.toResult(answer.status, parseJson(NAME, answer));
  }

  async queryStatus(
    paymentReference: string,
    context: BillerCallContext,
  ): Promise<BillerStatusResult> {
    const answer = await send(
      NAME,
      `${this.url}/api/payments/${encodeURIComponent(paymentReference)}`,
      { method: 'GET', headers: { accept: 'application/json' }, signal: context.signal },
    );
    if (answer.status === 404) return { outcome: 'NOT_FOUND' };
    return this.toResult(answer.status, parseJson(NAME, answer));
  }

  private toResult(
    httpStatus: number,
    body: Record<string, unknown>,
  ):
    | { outcome: 'CONFIRMED'; billerReference: string }
    | { outcome: 'REFUSED'; refusalCode: string; refusalReason: string } {
    const receiptNumber = optionalString(body.receiptNumber);
    if (httpStatus === 200 && body.status === 'PAID' && receiptNumber) {
      return { outcome: 'CONFIRMED', billerReference: receiptNumber };
    }
    if (body.status === 'REJECTED' || httpStatus === 400 || httpStatus === 422) {
      return { outcome: 'REFUSED', ...mapElectroCoError(optionalString(body.errorCode)) };
    }
    throw new BillerUnavailableError(`${NAME} sent an unexpected answer (HTTP ${httpStatus})`);
  }
}
