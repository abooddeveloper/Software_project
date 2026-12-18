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
import { mapTopUpNetError } from '../../domain/refusal-codes.js';
import { baseUrl, optionalString, parseJson, send } from './http.js';

const NAME = 'TopUpNet';

/** TopUpNet: asynchronous REST JSON. Pay is "accepted"; the result arrives by signed callback. */
@Injectable()
export class TopUpNetAdapter implements BillerAdapter {
  readonly billerCode = 'TOPUPNET';
  private readonly url: string;

  constructor(config: ConfigService) {
    this.url = baseUrl(config.get<string>('TOPUPNET_URL'), 'http://localhost:4003');
  }

  inquire(_request: BillInquiryRequest, _context: BillerCallContext): Promise<BillInquiryResult> {
    return Promise.resolve({
      status: 'NOT_FOUND',
      reason: 'TopUpNet has no bill inquiry; the customer chooses the top-up amount',
    });
  }

  async pay(
    request: BillerPaymentRequest,
    context: BillerCallContext,
  ): Promise<BillerPaymentResult> {
    const answer = await send(NAME, `${this.url}/v1/topups`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        reference: request.paymentReference,
        msisdn: request.fields.mobileNumber,
        amount: request.amount,
      }),
      signal: context.signal,
    });
    const body = parseJson(NAME, answer);
    if ((answer.status === 200 || answer.status === 202) && body.status === 'accepted') {
      return { outcome: 'ACCEPTED', billerReference: optionalString(body.transactionId) };
    }
    if (answer.status === 400 || answer.status === 422 || body.status === 'rejected') {
      return {
        outcome: 'REFUSED',
        ...mapTopUpNetError(optionalString(body.errorCode), optionalString(body.errorMessage)),
      };
    }
    throw new BillerUnavailableError(`${NAME} sent an unexpected answer (HTTP ${answer.status})`);
  }

  async queryStatus(
    paymentReference: string,
    context: BillerCallContext,
  ): Promise<BillerStatusResult> {
    const answer = await send(
      NAME,
      `${this.url}/v1/topups/${encodeURIComponent(paymentReference)}`,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: context.signal,
      },
    );
    if (answer.status === 404) return { outcome: 'NOT_FOUND' };
    const body = parseJson(NAME, answer);
    if (answer.status === 200 && body.status === 'success') {
      return {
        outcome: 'CONFIRMED',
        billerReference: optionalString(body.transactionId) ?? paymentReference,
      };
    }
    if (answer.status === 200 && body.status === 'failed') {
      return {
        outcome: 'REFUSED',
        ...mapTopUpNetError(optionalString(body.errorCode), optionalString(body.errorMessage)),
      };
    }
    if (answer.status === 200 && body.status === 'pending') {
      return { outcome: 'NO_ANSWER', reason: 'TopUpNet is still processing the top-up' };
    }
    throw new BillerUnavailableError(`${NAME} sent an unexpected answer (HTTP ${answer.status})`);
  }
}
