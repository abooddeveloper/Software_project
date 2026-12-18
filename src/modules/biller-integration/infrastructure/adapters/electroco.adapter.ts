import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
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
import { baseUrl, optionalString, parseJson, send, type HttpAnswer } from './http.js';

const NAME = 'ElectroCo';
const DEFAULT_SIGNING_SECRET = 'dev-electroco-signing-secret';
const PIASTERS_PER_EGP = 100;

/** Converts an EGP decimal string (e.g. "350.00") to integer piasters, exactly. */
export function egpToPiasters(amount: string): number {
  let value: Decimal;
  try {
    value = new Decimal(amount);
  } catch {
    throw new Error(`Invalid EGP amount: ${amount}`);
  }
  const piasters = value.times(PIASTERS_PER_EGP);
  if (!piasters.isInteger() || !piasters.abs().lte(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`EGP amount ${amount} is not a whole number of piasters`);
  }
  return piasters.toNumber();
}

/** Converts integer piasters to an EGP decimal string with two places; undefined if invalid. */
export function piastersToEgp(piasters: unknown): string | undefined {
  if (typeof piasters !== 'number' || !Number.isSafeInteger(piasters) || piasters < 0) {
    return undefined;
  }
  return new Decimal(piasters).dividedBy(PIASTERS_PER_EGP).toFixed(2);
}

/** ElectroCo: synchronous REST JSON API, version 2 (amounts in piasters, signed requests). */
@Injectable()
export class ElectroCoAdapter implements BillerAdapter {
  readonly billerCode = 'ELECTROCO';
  private readonly url: string;
  private readonly signingSecret: string;

  constructor(config: ConfigService) {
    this.url = baseUrl(config.get<string>('ELECTROCO_URL'), 'http://localhost:4001');
    this.signingSecret = config.get<string>('ELECTROCO_SIGNING_SECRET') || DEFAULT_SIGNING_SECRET;
  }

  async inquire(
    request: BillInquiryRequest,
    context: BillerCallContext,
  ): Promise<BillInquiryResult> {
    const meterNumber = request.fields.meterNumber;
    if (!meterNumber) return { status: 'NOT_FOUND', reason: 'meterNumber is required' };

    const answer = await this.call('GET', `/v2/bills/${encodeURIComponent(meterNumber)}`, context);
    if (answer.status === 404) {
      return { status: 'NOT_FOUND', reason: 'The electricity meter number was not found' };
    }
    const body = parseJson(NAME, answer);
    const amount = piastersToEgp(body.dueAmountPiasters);
    if (answer.status !== 200 || !amount) {
      throw new BillerUnavailableError(`${NAME} inquiry answered HTTP ${answer.status}`);
    }
    return {
      status: 'FOUND',
      amount,
      billReference: optionalString(body.billId) ?? meterNumber,
      customerName: optionalString(body.holderName),
    };
  }

  async pay(
    request: BillerPaymentRequest,
    context: BillerCallContext,
  ): Promise<BillerPaymentResult> {
    const body = JSON.stringify({
      txnRef: request.paymentReference,
      meterNo: request.fields.meterNumber,
      amountPiasters: egpToPiasters(request.amount),
    });
    const answer = await this.call('POST', '/v2/payments', context, body);
    return this.toResult(answer.status, parseJson(NAME, answer));
  }

  async queryStatus(
    paymentReference: string,
    context: BillerCallContext,
  ): Promise<BillerStatusResult> {
    const answer = await this.call(
      'GET',
      `/v2/payments/${encodeURIComponent(paymentReference)}`,
      context,
    );
    if (answer.status === 404) return { outcome: 'NOT_FOUND' };
    return this.toResult(answer.status, parseJson(NAME, answer));
  }

  /** Sends a request signed with HMAC-SHA256 over `${timestamp}.${body}` (body "" for GET). */
  private call(
    method: 'GET' | 'POST',
    path: string,
    context: BillerCallContext,
    body?: string,
  ): Promise<HttpAnswer> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = createHmac('sha256', this.signingSecret)
      .update(`${timestamp}.${body ?? ''}`)
      .digest('hex');
    const headers: Record<string, string> = {
      accept: 'application/json',
      'x-electroco-timestamp': timestamp,
      'x-electroco-signature': signature,
    };
    if (body !== undefined) headers['content-type'] = 'application/json';
    return send(NAME, `${this.url}${path}`, { method, headers, body, signal: context.signal });
  }

  private toResult(
    httpStatus: number,
    body: Record<string, unknown>,
  ):
    | { outcome: 'CONFIRMED'; billerReference: string }
    | { outcome: 'REFUSED'; refusalCode: string; refusalReason: string } {
    // Tolerant reader: v2 uses state/confirmationId/rejectCode; the v1 names are still
    // accepted so an answer from a not-yet-upgraded ElectroCo is not misread.
    const state = body.state ?? body.status;
    const confirmationId =
      optionalString(body.confirmationId) ?? optionalString(body.receiptNumber);
    if (httpStatus === 200 && state === 'PAID' && confirmationId) {
      return { outcome: 'CONFIRMED', billerReference: confirmationId };
    }
    if (state === 'REJECTED' || httpStatus === 400 || httpStatus === 422) {
      const code = optionalString(body.rejectCode) ?? optionalString(body.errorCode);
      return { outcome: 'REFUSED', ...mapElectroCoError(code) };
    }
    throw new BillerUnavailableError(`${NAME} sent an unexpected answer (HTTP ${httpStatus})`);
  }
}
