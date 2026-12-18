import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { verifyHmacSha256 } from '../domain/hmac-signature.js';
import { parseTopUpNetCallback } from '../domain/topupnet-callback.js';
import { BillerCallbackBus } from './biller-callback-bus.service.js';
import {
  BILLER_CALLBACK_REPOSITORY,
  type BillerCallbackRepository,
} from './biller-callback.repository.port.js';

export const DEFAULT_TOPUPNET_CALLBACK_SECRET = 'dev-topupnet-callback-secret';

export type CallbackHandlingResult =
  'ACCEPTED' | 'DUPLICATE' | 'INVALID_SIGNATURE' | 'INVALID_PAYLOAD';

@Injectable()
export class TopUpNetCallbackService {
  private readonly logger = new Logger(TopUpNetCallbackService.name);
  private readonly secret: string;

  constructor(
    config: ConfigService,
    @Inject(BILLER_CALLBACK_REPOSITORY) private readonly repository: BillerCallbackRepository,
    private readonly bus: BillerCallbackBus,
  ) {
    this.secret =
      config.get<string>('TOPUPNET_CALLBACK_SECRET') ?? DEFAULT_TOPUPNET_CALLBACK_SECRET;
  }

  async handle(
    rawBody: Buffer | undefined,
    signature: string | undefined,
  ): Promise<CallbackHandlingResult> {
    if (!rawBody || !verifyHmacSha256(this.secret, rawBody, signature)) {
      this.logger.warn('Rejected TopUpNet callback with an invalid or missing signature');
      return 'INVALID_SIGNATURE';
    }

    const callback = parseTopUpNetCallback(rawBody);
    if (!callback) {
      this.logger.warn('Rejected signed TopUpNet callback with an unreadable body');
      return 'INVALID_PAYLOAD';
    }

    const isNew = await this.repository.recordIfNew({
      billerCode: 'TOPUPNET',
      paymentReference: callback.paymentReference,
      outcome: callback.outcome,
      billerReference: callback.billerReference,
      payload: JSON.parse(rawBody.toString('utf8')) as unknown,
    });
    if (!isNew) {
      this.logger.log(
        `Ignored duplicate TopUpNet callback for ${callback.paymentReference} (${callback.outcome})`,
      );
      return 'DUPLICATE';
    }

    await this.bus.publish({
      billerCode: 'TOPUPNET',
      ...callback,
      receivedAt: new Date().toISOString(),
    });
    return 'ACCEPTED';
  }
}
