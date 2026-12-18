import { Inject, Injectable, Logger } from '@nestjs/common';
import { NotificationChannel, NotificationStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type { PaymentStatusChangedEvent } from '../../../shared/interfaces/payment-events.interface.js';
import type { WalletEvent } from '../../../shared/interfaces/wallet-public-service.interface.js';
import {
  renderTemplate,
  templateCodeForPaymentStatus,
  type NotificationTemplateCode,
  type TemplateVariables,
} from '../domain/notification-templates.js';
import {
  PUSH_PROVIDER,
  SMS_PROVIDER,
  type PushProvider,
  type SmsProvider,
} from './notification-providers.js';

interface NotificationRequest {
  sourceEventId: string;
  templateCode: NotificationTemplateCode;
  recipientUserId: string;
  phone: string | null;
  paymentReference?: string;
  businessReference?: string;
  variables: TemplateVariables;
}

export interface NotificationView {
  notificationId: string;
  channel: NotificationChannel;
  status: NotificationStatus;
  templateCode: string;
  paymentReference: string | null;
  businessReference: string | null;
  message: string;
  attempts: number;
  lastError: string | null;
  sentAt: string | null;
  createdAt: string;
}

const DEFAULT_MAX_RETRIES = 3;

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  /** Wait between SMS attempts; replaceable in tests. */
  retryDelay: (attempt: number) => Promise<void> = (attempt) =>
    new Promise((resolve) => setTimeout(resolve, retryBaseDelayMs() * attempt));

  constructor(
    private readonly prisma: PrismaService,
    @Inject(SMS_PROVIDER) private readonly sms: SmsProvider,
    @Inject(PUSH_PROVIDER) private readonly push: PushProvider,
  ) {}

  async handlePaymentEvent(event: PaymentStatusChangedEvent): Promise<void> {
    const { payload } = event;
    const templateCode = templateCodeForPaymentStatus(payload.toStatus);
    if (!templateCode) return;
    const phone = payload.notifyPhone ?? (await this.phoneOf(payload.payerUserId));
    await this.notify({
      sourceEventId: event.eventId,
      templateCode,
      recipientUserId: payload.payerUserId,
      phone,
      paymentReference: payload.paymentReference,
      variables: {
        biller: payload.billerName,
        amount: payload.amount,
        fee: payload.fee,
        total: payload.total,
        reference: payload.paymentReference,
        reason: payload.reasonMessage ?? payload.reasonCode,
      },
    });
  }

  async handleWalletEvent(event: WalletEvent): Promise<void> {
    if (event.name !== 'WalletToppedUp') return;
    const { payload } = event;
    await this.notify({
      sourceEventId: event.eventId,
      templateCode: 'WALLET_TOPPED_UP',
      recipientUserId: payload.ownerUserId,
      phone: await this.phoneOf(payload.ownerUserId),
      businessReference: payload.businessReference,
      variables: { amount: payload.amount.amount, reference: payload.businessReference },
    });
  }

  async listForUser(userId: string, limit = 50): Promise<NotificationView[]> {
    const rows = await this.prisma.notification.findMany({
      where: { recipientUserId: userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((row) => ({
      notificationId: row.id,
      channel: row.channel,
      status: row.status,
      templateCode: row.templateCode,
      paymentReference: row.paymentReference,
      businessReference: row.businessReference,
      message: row.message,
      attempts: row.attempts,
      lastError: row.lastError,
      sentAt: row.sentAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  /** Builds both messages from templates, stores them, then delivers. Never throws. */
  private async notify(request: NotificationRequest): Promise<void> {
    const templates = await this.prisma.notificationTemplate.findMany({
      where: { code: request.templateCode, isActive: true },
    });
    for (const channel of [NotificationChannel.SMS, NotificationChannel.PUSH]) {
      const template = templates.find((candidate) => candidate.channel === channel);
      if (!template) {
        this.logger.error(`No active ${channel} template ${request.templateCode}`);
        continue;
      }
      try {
        await this.createAndDeliver(
          request,
          channel,
          renderTemplate(template.body, request.variables),
        );
      } catch (error) {
        this.logger.error(
          `Notification ${request.templateCode}/${channel} for ${request.sourceEventId} failed: ${errorMessage(error)}`,
        );
      }
    }
  }

  private async createAndDeliver(
    request: NotificationRequest,
    channel: NotificationChannel,
    message: string,
  ): Promise<void> {
    const address = channel === NotificationChannel.SMS ? request.phone : request.recipientUserId;
    let notification;
    try {
      notification = await this.prisma.notification.create({
        data: {
          recipientUserId: request.recipientUserId,
          recipientAddress: address,
          channel,
          status: NotificationStatus.PENDING,
          templateCode: request.templateCode,
          sourceEventId: request.sourceEventId,
          paymentReference: request.paymentReference ?? null,
          businessReference: request.businessReference ?? null,
          message,
        },
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return; // Event redelivered: already notified on this channel.
      }
      throw error;
    }
    if (!address) {
      await this.prisma.notification.update({
        where: { id: notification.id },
        data: { status: NotificationStatus.UNDELIVERED, lastError: 'No phone number on file' },
      });
      return;
    }
    const maxAttempts = channel === NotificationChannel.SMS ? 1 + (await this.maxRetries()) : 1;
    let lastError = '';
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        if (channel === NotificationChannel.SMS) await this.sms.send(address, message);
        else await this.push.send(address, message);
        await this.prisma.notification.update({
          where: { id: notification.id },
          data: {
            status: NotificationStatus.DELIVERED,
            attempts: attempt,
            lastError: null,
            sentAt: new Date(),
          },
        });
        return;
      } catch (error) {
        lastError = errorMessage(error).slice(0, 500);
        await this.prisma.notification.update({
          where: { id: notification.id },
          data: { attempts: attempt, lastError },
        });
        if (attempt < maxAttempts) await this.retryDelay(attempt);
      }
    }
    await this.prisma.notification.update({
      where: { id: notification.id },
      data: { status: NotificationStatus.UNDELIVERED, lastError },
    });
    this.logger.warn(`${channel} notification ${notification.id} undelivered: ${lastError}`);
  }

  private async maxRetries(): Promise<number> {
    const setting = await this.prisma.businessSetting.findUnique({
      where: { key: 'NOTIFICATION_MAX_RETRIES' },
    });
    const value = Number(setting?.value);
    return Number.isInteger(value) && value >= 0 ? value : DEFAULT_MAX_RETRIES;
  }

  private async phoneOf(userId: string): Promise<string | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { phone: true },
    });
    return user?.phone ?? null;
  }
}

function retryBaseDelayMs(): number {
  const value = Number(process.env.NOTIFICATION_RETRY_DELAY_MS ?? 1000);
  return Number.isFinite(value) && value >= 0 ? value : 1000;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
