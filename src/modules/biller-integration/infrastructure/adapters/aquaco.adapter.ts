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
import { mapAquaCoResultCode } from '../../domain/refusal-codes.js';
import { baseUrl, send } from './http.js';
import { readTag, soapEnvelope } from './xml.js';

const NAME = 'AquaCo';
const OK = '000';
const TXN_NOT_FOUND = 'E404';

/** AquaCo: SOAP-style XML over HTTP with its own field names (AcctNo, Amt, TxnRef) and codes. */
@Injectable()
export class AquaCoAdapter implements BillerAdapter {
  readonly billerCode = 'AQUACO';
  private readonly url: string;

  constructor(config: ConfigService) {
    this.url = `${baseUrl(config.get<string>('AQUACO_URL'), 'http://localhost:4002')}/soap`;
  }

  async inquire(
    request: BillInquiryRequest,
    context: BillerCallContext,
  ): Promise<BillInquiryResult> {
    const accountNumber = request.fields.accountNumber;
    if (!accountNumber) return { status: 'NOT_FOUND', reason: 'accountNumber is required' };

    const xml = await this.call('BillInquiryRequest', { AcctNo: accountNumber }, context);
    const code = this.resultCode(xml);
    if (code !== OK)
      return { status: 'NOT_FOUND', reason: mapAquaCoResultCode(code).refusalReason };

    const amount = readTag(xml, 'Amt');
    if (!amount) throw new BillerUnavailableError(`${NAME} inquiry answer has no Amt`);
    return {
      status: 'FOUND',
      amount,
      billReference: readTag(xml, 'BillNo') ?? accountNumber,
      customerName: readTag(xml, 'CustName'),
    };
  }

  async pay(
    request: BillerPaymentRequest,
    context: BillerCallContext,
  ): Promise<BillerPaymentResult> {
    const xml = await this.call(
      'PaymentRequest',
      {
        AcctNo: request.fields.accountNumber ?? '',
        Amt: request.amount,
        TxnRef: request.paymentReference,
      },
      context,
    );
    return this.toResult(xml);
  }

  async queryStatus(
    paymentReference: string,
    context: BillerCallContext,
  ): Promise<BillerStatusResult> {
    const xml = await this.call('TxnStatusRequest', { TxnRef: paymentReference }, context);
    if (this.resultCode(xml) === TXN_NOT_FOUND) return { outcome: 'NOT_FOUND' };
    return this.toResult(xml);
  }

  private async call(
    operation: string,
    fields: Record<string, string>,
    context: BillerCallContext,
  ): Promise<string> {
    const answer = await send(NAME, this.url, {
      method: 'POST',
      headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: operation },
      body: soapEnvelope(operation, fields),
      signal: context.signal,
    });
    if (answer.status !== 200) {
      throw new BillerUnavailableError(`${NAME} answered HTTP ${answer.status}`);
    }
    return answer.text;
  }

  private resultCode(xml: string): string {
    const code = readTag(xml, 'ResultCode');
    if (!code) throw new BillerUnavailableError(`${NAME} sent an answer without ResultCode`);
    return code;
  }

  private toResult(
    xml: string,
  ):
    | { outcome: 'CONFIRMED'; billerReference: string }
    | { outcome: 'REFUSED'; refusalCode: string; refusalReason: string } {
    const code = this.resultCode(xml);
    if (code === OK) {
      const confirmation = readTag(xml, 'ConfNo');
      if (!confirmation) throw new BillerUnavailableError(`${NAME} confirmed without ConfNo`);
      return { outcome: 'CONFIRMED', billerReference: confirmation };
    }
    return { outcome: 'REFUSED', ...mapAquaCoResultCode(code) };
  }
}
