import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Payment, PaymentChannel, Prisma, UserRole } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type { AuthenticatedUser } from '../../../shared/interfaces/authenticated-user.interface.js';
import {
  BILLER_CALLBACK_STREAM,
  BILLER_GATEWAY,
  type BillerCallbackEvent,
  type BillerCallbackStream,
  type BillerGateway,
} from '../../../shared/interfaces/biller-gateway.interface.js';
import { FRAUD_CHECK, type FraudCheck } from '../../../shared/interfaces/fraud.interface.js';
import type {
  PaymentReconciliationPort,
  PaymentStatusValue,
  ReconcilablePayment,
} from '../../../shared/interfaces/payment-events.interface.js';
import {
  WALLET_SERVICE,
  type WalletService,
} from '../../../shared/interfaces/wallet-public-service.interface.js';
import {
  BillerCatalogService,
  type ServiceForPayment,
} from '../../biller-catalog/application/biller-catalog.service.js';
import { FeeService } from '../../fees/application/fee.service.js';
import {
  InvalidPaymentTransitionError,
  nextStatus,
  type PaymentEventName,
} from '../domain/payment-state.js';
import { PaymentEventBus } from './payment-event-bus.service.js';

const COUNTED_STATUSES: PaymentStatusValue[] = [
  'FUNDS_HELD',
  'SENT_TO_BILLER',
  'UNKNOWN',
  'COMPLETED',
];
const SYSTEM_ACTOR = 'system:payment-processing';

export interface PayCommand {
  serviceId: string;
  fields: Record<string, string>;
  amount: string;
  idempotencyKey: string;
  customerPhone?: string;
}

@Injectable()
export class PaymentsService implements PaymentReconciliationPort, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentsService.name);
  private timer?: NodeJS.Timeout;
  private unsubscribe?: () => void;

  constructor(
    private readonly prisma: PrismaService,
    private readonly catalog: BillerCatalogService,
    private readonly fees: FeeService,
    private readonly events: PaymentEventBus,
    @Inject(WALLET_SERVICE) private readonly wallet: WalletService,
    @Optional() @Inject(BILLER_GATEWAY) private readonly billers?: BillerGateway,
    @Optional() @Inject(FRAUD_CHECK) private readonly fraud?: FraudCheck,
    @Optional() @Inject(BILLER_CALLBACK_STREAM) private readonly callbacks?: BillerCallbackStream,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.callbacks?.subscribe((event) => this.handleCallback(event));
    const interval = Number(process.env.PAYMENT_SCHEDULER_INTERVAL_MS ?? 15000);
    if (interval > 0 && process.env.NODE_ENV !== 'test') {
      this.timer = setInterval(() => void this.runScheduledWork(), interval);
      this.timer.unref();
    }
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.unsubscribe?.();
  }

  /** US-10: bill amount from the biller, fee and total, before paying. */
  async inquire(input: { serviceId: string; fields: Record<string, string>; amount?: string }) {
    const service = await this.activeService(input.serviceId);
    const fields = this.catalog.validateFields(service, input.fields);
    let amount = input.amount;
    let billReference: string | undefined;
    if (service.inquiryRequired) {
      const result = await this.gateway().inquire({
        billerCode: service.billerCode,
        serviceCode: service.serviceCode,
        fields,
      });
      if (result.status === 'NOT_FOUND') {
        throw new NotFoundException({
          code: 'BILL_NOT_FOUND',
          message: 'No bill was found for these details',
        });
      }
      if (result.status === 'UNAVAILABLE') {
        throw new ServiceUnavailableException({
          code: 'BILLER_UNAVAILABLE',
          message: `${service.billerName} did not answer, please try again later`,
        });
      }
      amount = result.amount;
      billReference = result.billReference;
    }
    if (!amount) {
      throw new BadRequestException({
        code: 'AMOUNT_REQUIRED',
        message: 'Enter the amount to pay',
      });
    }
    const quote = await this.fees.quote({
      category: service.category,
      billerId: service.billerId,
      amount,
    });
    return {
      biller: { code: service.billerCode, name: service.billerName },
      service: { serviceId: service.serviceId, name: service.serviceName },
      billReference,
      ...quote,
    };
  }

  /** US-11, US-12, US-14, US-16: pay a bill from the payer's wallet. */
  async pay(user: AuthenticatedUser, command: PayCommand) {
    if (user.role !== UserRole.CUSTOMER && user.role !== UserRole.AGENT) {
      throw new ForbiddenException({
        code: 'ROLE_NOT_ALLOWED',
        message: 'Only customers and agents can pay bills',
      });
    }
    const idempotencyKey = command.idempotencyKey?.trim();
    if (!idempotencyKey) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'An idempotency key is required',
      });
    }
    const requestHash = this.hash({
      serviceId: command.serviceId,
      fields: command.fields,
      amount: new Decimal(command.amount).toFixed(2),
      customerPhone: command.customerPhone ?? null,
    });

    const existing = await this.prisma.payment.findUnique({
      where: { payerUserId_idempotencyKey: { payerUserId: user.userId, idempotencyKey } },
    });
    if (existing) return this.replay(existing, requestHash);

    const service = await this.activeService(command.serviceId);
    const fields = this.catalog.validateFields(service, command.fields);
    const amount = new Decimal(command.amount);
    if (amount.lt(service.minAmount) || amount.gt(service.maxAmount)) {
      throw new UnprocessableEntityException({
        code: amount.lt(service.minAmount) ? 'AMOUNT_BELOW_MINIMUM' : 'AMOUNT_ABOVE_MAXIMUM',
        message: `Amount must be between ${service.minAmount} and ${service.maxAmount} EGP`,
      });
    }
    if (service.inquiryRequired) {
      const inquiry = await this.inquire({ serviceId: service.serviceId, fields });
      if (!new Decimal(inquiry.amount).eq(amount)) {
        throw new UnprocessableEntityException({
          code: 'AMOUNT_MISMATCH',
          message: `The bill amount is ${inquiry.amount} EGP`,
          details: { billAmount: inquiry.amount },
        });
      }
    }
    // The fee is fixed at quote time; a later fee change does not affect this payment (US-22 AC2).
    const quote = await this.fees.quote({
      category: service.category,
      billerId: service.billerId,
      amount: amount.toFixed(2),
    });
    const isAgent = user.role === UserRole.AGENT;
    const commission = isAgent ? await this.fees.commissionFor(quote.fee) : '0.00';

    let payment: Payment;
    try {
      payment = await this.prisma.$transaction(async (tx) => {
        const created = await tx.payment.create({
          data: {
            reference: this.newReference(),
            payerUserId: user.userId,
            channel: isAgent ? PaymentChannel.AGENT : PaymentChannel.APP,
            customerPhone: isAgent ? command.customerPhone : (user.phone ?? undefined),
            billerId: service.billerId,
            billerCode: service.billerCode,
            billerName: service.billerName,
            serviceId: service.serviceId,
            serviceCode: service.serviceCode,
            fields,
            amount: quote.amount,
            fee: quote.fee,
            total: quote.total,
            commission,
            promotionApplied: quote.promotionApplied,
            idempotencyKey,
            requestHash,
          },
        });
        await tx.paymentStatusHistory.create({
          data: {
            paymentId: created.id,
            toStatus: 'INITIATED',
            event: 'PAYMENT_REQUESTED',
            actor: `user:${user.userId}`,
          },
        });
        return created;
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const raced = await this.prisma.payment.findUnique({
          where: { payerUserId_idempotencyKey: { payerUserId: user.userId, idempotencyKey } },
        });
        if (raced) return this.replay(raced, requestHash);
      }
      throw error;
    }
    this.publish(payment, null);

    // Fraud checks (Chain of Responsibility in the Fraud module).
    const decision = await this.evaluateFraud(user, payment);
    if (!decision.allowed) {
      payment = await this.transition(payment, 'REJECT', `user:${user.userId}`, {
        failureCode: decision.code,
        failureMessage: decision.message,
      });
      return this.toResponse(payment);
    }

    try {
      payment = await this.advance(payment, `user:${user.userId}`);
    } catch (error) {
      // An unexpected failure part-way (e.g. a database timeout) must not leave the payment
      // stuck: the scheduler resumes it from its last committed state (see recoverStuckPayments).
      this.logger.error(
        `Payment ${payment.reference} interrupted; it will be resumed`,
        error instanceof Error ? error.stack : undefined,
      );
      payment = await this.prisma.payment.findUniqueOrThrow({ where: { id: payment.id } });
    }
    return this.toResponse(payment);
  }

  /**
   * Moves a payment forward from INITIATED or FUNDS_HELD. Every step is idempotent
   * (hold and biller calls are keyed by the payment reference), so it is safe to resume.
   */
  private async advance(payment: Payment, actor: string): Promise<Payment> {
    if (payment.status === 'INITIATED') {
      // Hold amount + fee before any call to the biller (US-14 AC1). Wallet serializes per wallet (HC-4).
      try {
        await this.wallet.holdFunds({
          actorUserId: payment.payerUserId,
          userId: payment.payerUserId,
          amount: { amount: payment.total.toFixed(2), currency: 'EGP' },
          paymentReference: payment.reference,
          description: `Hold for ${payment.billerName} payment ${payment.reference}`,
          idempotencyKey: `HOLD:${payment.reference}`,
        });
      } catch (error) {
        const code = this.errorCode(error);
        if (code === 'INSUFFICIENT_FUNDS' || code === 'ACCOUNT_BLOCKED') {
          return this.transition(payment, 'REJECT', actor, {
            failureCode: code,
            failureMessage:
              code === 'INSUFFICIENT_FUNDS'
                ? 'Not enough available balance'
                : 'This account is blocked',
          });
        }
        throw error;
      }
      payment = await this.transition(payment, 'FUNDS_HELD_OK', SYSTEM_ACTOR);
    }
    if (payment.status === 'FUNDS_HELD') {
      payment = await this.transition(payment, 'SEND_TO_BILLER', SYSTEM_ACTOR);
      return this.sendToBiller(payment);
    }
    return payment;
  }

  /**
   * Payments interrupted by an unexpected error are resumed: INITIATED/FUNDS_HELD continue
   * idempotently, and SENT_TO_BILLER without a callback deadline becomes UNKNOWN so the
   * re-query schedule (or reconciliation) settles it. INITIATED payments go through the fraud
   * checks again before resuming, because the interruption may have happened before them.
   */
  async recoverStuckPayments(now = new Date()): Promise<void> {
    const staleBefore = new Date(now.getTime() - 2 * 60_000);
    const stuck = await this.prisma.payment.findMany({
      where: {
        updatedAt: { lt: staleBefore },
        OR: [
          { status: { in: ['INITIATED', 'FUNDS_HELD'] } },
          { status: 'SENT_TO_BILLER', callbackDeadline: null },
        ],
      },
      take: 50,
    });
    for (const payment of stuck) {
      try {
        if (payment.status === 'SENT_TO_BILLER') {
          await this.markUnknown(
            payment,
            'Processing was interrupted; checking with the biller',
            now,
          );
        } else if (payment.status === 'INITIATED') {
          const decision = await this.evaluateFraud(
            { userId: payment.payerUserId } as AuthenticatedUser,
            payment,
          );
          if (!decision.allowed) {
            await this.transition(payment, 'REJECT', 'system:recovery', {
              failureCode: decision.code,
              failureMessage: decision.message,
            });
          } else {
            await this.advance(payment, 'system:recovery');
          }
        } else {
          await this.advance(payment, 'system:recovery');
        }
      } catch (error) {
        this.logger.error(
          `Could not resume payment ${payment.reference}`,
          error instanceof Error ? error.stack : undefined,
        );
      }
    }
  }

  async listMine(userId: string, limit = 20) {
    const payments = await this.prisma.payment.findMany({
      where: { payerUserId: userId },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 100),
    });
    return payments.map((payment) => this.toResponse(payment));
  }

  async getMine(user: AuthenticatedUser, reference: string) {
    const payment = await this.findByReference(reference);
    if (payment.payerUserId !== user.userId) {
      throw new ForbiddenException({
        code: 'PAYMENT_NOT_OWNED',
        message: 'This payment belongs to another account',
      });
    }
    return this.toResponse(payment);
  }

  /** US-28: support finds any payment by reference with its full history. */
  async getForSupport(reference: string) {
    const payment = await this.prisma.payment.findUnique({
      where: { reference },
      include: { history: { orderBy: { createdAt: 'asc' } } },
    });
    if (!payment)
      throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    return {
      ...this.toResponse(payment),
      payerUserId: payment.payerUserId,
      fields: payment.fields,
      requeryCount: payment.requeryCount,
      history: payment.history.map((entry) => ({
        fromStatus: entry.fromStatus,
        toStatus: entry.toStatus,
        event: entry.event,
        actor: entry.actor,
        note: entry.note,
        at: entry.createdAt.toISOString(),
      })),
    };
  }

  async searchForSupport(query: {
    status?: PaymentStatusValue;
    billerCode?: string;
    payerUserId?: string;
    limit?: number;
  }) {
    const payments = await this.prisma.payment.findMany({
      where: {
        ...(query.status ? { status: query.status } : {}),
        ...(query.billerCode ? { billerCode: query.billerCode } : {}),
        ...(query.payerUserId ? { payerUserId: query.payerUserId } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: Math.min(query.limit ?? 50, 200),
    });
    return payments.map((payment) => this.toResponse(payment));
  }

  /** US-31: support-approved refund of a completed payment. */
  async refundCompleted(actor: AuthenticatedUser, reference: string, reason: string) {
    let payment = await this.findByReference(reference);
    if (payment.status !== 'COMPLETED') {
      throw new ConflictException({
        code: 'PAYMENT_NOT_COMPLETED',
        message: 'Only a completed payment can be refunded',
      });
    }
    await this.wallet.refundCompletedPayment({
      paymentReference: payment.reference,
      amount: { amount: payment.total.toFixed(2), currency: 'EGP' },
      supportApproverUserId: actor.userId,
      approvalReference: `SUPPORT:${payment.reference}`,
      reason,
      idempotencyKey: `REFUND:${payment.reference}`,
    });
    payment = await this.transition(
      payment,
      'SUPPORT_REFUND',
      `support:${actor.userId}`,
      {},
      reason,
    );
    return this.toResponse(payment);
  }

  /** US-32: admin daily totals (Africa/Cairo day). */
  async dailyTotals(day?: string) {
    const start = day ? new Date(`${day}T00:00:00+02:00`) : this.startOfCairoDay(new Date());
    if (Number.isNaN(start.getTime())) {
      throw new BadRequestException({ code: 'INVALID_DAY', message: 'day must be YYYY-MM-DD' });
    }
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const rows = await this.prisma.payment.groupBy({
      by: ['billerCode', 'status'],
      where: { createdAt: { gte: start, lt: end } },
      _count: { _all: true },
      _sum: { amount: true, fee: true, commission: true },
    });
    return {
      day: day ?? start.toISOString().slice(0, 10),
      rows: rows.map((row) => ({
        billerCode: row.billerCode,
        status: row.status,
        count: row._count._all,
        amount: (row._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
        fees: (row._sum.fee ?? new Prisma.Decimal(0)).toFixed(2),
        commissions: (row._sum.commission ?? new Prisma.Decimal(0)).toFixed(2),
      })),
    };
  }

  // ---- Reconciliation port -------------------------------------------------------------

  async listPaymentsForBillerDay(billerCode: string, day: string): Promise<ReconcilablePayment[]> {
    const start = new Date(`${day}T00:00:00+02:00`);
    const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
    const payments = await this.prisma.payment.findMany({
      where: { billerCode, createdAt: { gte: start, lt: end } },
      orderBy: { createdAt: 'asc' },
    });
    return payments.map((payment) => ({
      paymentReference: payment.reference,
      billerCode: payment.billerCode,
      amount: payment.amount.toFixed(2),
      status: payment.status,
      createdAt: payment.createdAt.toISOString(),
    }));
  }

  async confirmFromSettlement(paymentReference: string, billerReference: string): Promise<void> {
    const payment = await this.findByReference(paymentReference);
    if (payment.status !== 'UNKNOWN' && payment.status !== 'SENT_TO_BILLER') return;
    await this.complete(payment, billerReference, 'system:reconciliation');
  }

  async failFromSettlement(paymentReference: string, reason: string): Promise<void> {
    const payment = await this.findByReference(paymentReference);
    if (payment.status !== 'UNKNOWN' && payment.status !== 'SENT_TO_BILLER') return;
    await this.fail(payment, 'NOT_IN_SETTLEMENT', reason, 'system:reconciliation');
  }

  // ---- Biller outcomes -----------------------------------------------------------------

  /** US-18: verified, de-duplicated TopUpNet callbacks. Duplicates leave the payment unchanged. */
  async handleCallback(event: BillerCallbackEvent): Promise<void> {
    const payment = await this.prisma.payment.findUnique({
      where: { reference: event.paymentReference },
    });
    if (!payment || payment.billerCode !== event.billerCode) {
      this.logger.warn(`Callback for unknown payment ${event.paymentReference}`);
      return;
    }
    if (payment.status !== 'SENT_TO_BILLER' && payment.status !== 'UNKNOWN') {
      this.logger.log(
        `Duplicate or late callback ignored for ${payment.reference} (${payment.status})`,
      );
      return;
    }
    if (event.outcome === 'CONFIRMED') {
      await this.complete(
        payment,
        event.billerReference ?? event.paymentReference,
        `biller:${event.billerCode}`,
      );
    } else {
      await this.fail(
        payment,
        event.refusalCode ?? 'BILLER_REFUSED',
        event.refusalReason ?? 'The biller refused the payment',
        `biller:${event.billerCode}`,
      );
    }
  }

  /** US-15 and US-18 AC5: callback deadlines and the 1/5/15-minute re-query schedule. */
  async runScheduledWork(now = new Date()): Promise<void> {
    try {
      const expired = await this.prisma.payment.findMany({
        where: { status: 'SENT_TO_BILLER', callbackDeadline: { lte: now } },
        take: 50,
      });
      for (const payment of expired) {
        await this.markUnknown(payment, 'No callback before the deadline', now);
      }
      const due = await this.prisma.payment.findMany({
        where: { status: 'UNKNOWN', nextRequeryAt: { lte: now } },
        take: 50,
      });
      for (const payment of due) await this.requery(payment, now);
      await this.recoverStuckPayments(now);
    } catch (error) {
      this.logger.error(
        'Scheduled payment work failed',
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async requery(payment: Payment, now: Date): Promise<void> {
    const status = await this.gateway().queryStatus(payment.billerCode, payment.reference);
    if (status.outcome === 'CONFIRMED') {
      await this.complete(payment, status.billerReference, 'system:requery');
      return;
    }
    if (status.outcome === 'REFUSED') {
      await this.fail(payment, status.refusalCode, status.refusalReason, 'system:requery');
      return;
    }
    // No definite answer: schedule the next re-query or wait for reconciliation (US-15 AC4).
    const count = payment.requeryCount + 1;
    const schedule = await this.requerySchedule();
    const since = payment.unknownSince ?? now;
    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        requeryCount: count,
        nextRequeryAt:
          count < schedule.length ? new Date(since.getTime() + schedule[count] * 60_000) : null,
      },
    });
  }

  private async sendToBiller(payment: Payment): Promise<Payment> {
    const result = await this.gateway().pay({
      billerCode: payment.billerCode,
      serviceCode: payment.serviceCode,
      paymentReference: payment.reference,
      amount: payment.amount.toFixed(2),
      fields: payment.fields as Record<string, string>,
    });
    switch (result.outcome) {
      case 'CONFIRMED':
        return this.complete(payment, result.billerReference, `biller:${payment.billerCode}`);
      case 'REFUSED':
        return this.fail(
          payment,
          result.refusalCode,
          result.refusalReason,
          `biller:${payment.billerCode}`,
        );
      case 'ACCEPTED': {
        const minutes = Number(
          await this.fees.getSetting('CALLBACK_WAIT_MINUTES').catch(() => '30'),
        );
        return this.prisma.payment.update({
          where: { id: payment.id },
          data: {
            billerReference: result.billerReference,
            callbackDeadline: new Date(Date.now() + minutes * 60_000),
          },
        });
      }
      case 'NO_ANSWER':
        return this.markUnknown(payment, result.reason, new Date());
    }
  }

  /** US-14 AC3: the hold becomes the final charge; fee and commission are split exactly. */
  private async complete(
    payment: Payment,
    billerReference: string,
    actor: string,
  ): Promise<Payment> {
    const feeRevenue = new Decimal(payment.fee.toFixed(2)).minus(payment.commission.toFixed(2));
    await this.wallet.captureHold({
      paymentReference: payment.reference,
      billerReference: payment.billerCode,
      actorUserId: payment.payerUserId,
      idempotencyKey: `CAPTURE:${payment.reference}`,
      allocations: {
        billerPayable: { amount: payment.amount.toFixed(2), currency: 'EGP' },
        feeRevenue: { amount: feeRevenue.toFixed(2), currency: 'EGP' },
        agentCommissionPayable: { amount: payment.commission.toFixed(2), currency: 'EGP' },
      },
    });
    const completed = await this.transition(payment, 'BILLER_CONFIRMED', actor, {
      billerReference,
      nextRequeryAt: null,
      callbackDeadline: null,
    });
    if (
      payment.channel === PaymentChannel.AGENT &&
      new Decimal(payment.commission.toFixed(2)).gt(0)
    ) {
      await this.wallet.creditAgentCommission({
        agentUserId: payment.payerUserId,
        paymentReference: payment.reference,
        amount: { amount: payment.commission.toFixed(2), currency: 'EGP' },
      });
    }
    return completed;
  }

  /** US-14 AC2: FAILED, then the hold is released and the payment is REFUNDED. */
  private async fail(
    payment: Payment,
    code: string,
    message: string,
    actor: string,
  ): Promise<Payment> {
    const failed = await this.transition(payment, 'BILLER_REFUSED', actor, {
      failureCode: code,
      failureMessage: message,
      nextRequeryAt: null,
      callbackDeadline: null,
    });
    await this.wallet.releaseHold({
      paymentReference: payment.reference,
      reason: message,
      actorUserId: payment.payerUserId,
      idempotencyKey: `RELEASE:${payment.reference}`,
    });
    return this.transition(failed, 'HOLD_RELEASED', SYSTEM_ACTOR);
  }

  private async markUnknown(payment: Payment, reason: string, now: Date): Promise<Payment> {
    const schedule = await this.requerySchedule();
    return this.transition(
      payment,
      'BILLER_NO_ANSWER',
      SYSTEM_ACTOR,
      {
        unknownSince: now,
        requeryCount: 0,
        nextRequeryAt: new Date(now.getTime() + schedule[0] * 60_000),
        callbackDeadline: null,
      },
      reason,
    );
  }

  /** Applies one state-machine event atomically with its status-history row, then publishes. */
  private async transition(
    payment: Payment,
    event: PaymentEventName,
    actor: string,
    data: Prisma.PaymentUpdateInput = {},
    note?: string,
  ): Promise<Payment> {
    let to: PaymentStatusValue;
    try {
      to = nextStatus(payment.status, event);
    } catch (error) {
      if (error instanceof InvalidPaymentTransitionError) {
        this.logger.warn(
          `Refused transition ${payment.status} --${event}--> for ${payment.reference}`,
        );
        throw new ConflictException({ code: 'INVALID_PAYMENT_TRANSITION', message: error.message });
      }
      throw error;
    }
    const updated = await this.prisma.$transaction(async (tx) => {
      // Optimistic check on the current status prevents two workers moving the same payment.
      const result = await tx.payment.updateMany({
        where: { id: payment.id, status: payment.status },
        data: { ...(data as Prisma.PaymentUpdateManyMutationInput), status: to },
      });
      if (result.count !== 1) {
        throw new ConflictException({
          code: 'PAYMENT_STATE_CHANGED',
          message: 'The payment changed concurrently',
        });
      }
      await tx.paymentStatusHistory.create({
        data: {
          paymentId: payment.id,
          fromStatus: payment.status,
          toStatus: to,
          event,
          actor,
          note,
        },
      });
      return tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    });
    this.publish(updated, payment.status);
    return updated;
  }

  private publish(payment: Payment, fromStatus: PaymentStatusValue | null): void {
    this.events.publish({
      eventId: randomUUID(),
      name: 'PaymentStatusChanged',
      occurredAt: new Date().toISOString(),
      payload: {
        paymentReference: payment.reference,
        payerUserId: payment.payerUserId,
        ...(payment.channel === PaymentChannel.AGENT ? { agentUserId: payment.payerUserId } : {}),
        ...(payment.customerPhone ? { notifyPhone: payment.customerPhone } : {}),
        billerCode: payment.billerCode,
        billerName: payment.billerName,
        amount: payment.amount.toFixed(2),
        fee: payment.fee.toFixed(2),
        total: payment.total.toFixed(2),
        fromStatus,
        toStatus: payment.status,
        ...(payment.failureCode ? { reasonCode: payment.failureCode } : {}),
        ...(payment.failureMessage ? { reasonMessage: payment.failureMessage } : {}),
      },
    });
  }

  private async evaluateFraud(user: AuthenticatedUser, payment: Payment) {
    if (!this.fraud) return { allowed: true as const };
    const now = new Date();
    const windowSeconds = await this.fraud.velocityWindowSeconds();
    const [daily, recent, account] = await Promise.all([
      this.prisma.payment.aggregate({
        where: {
          payerUserId: user.userId,
          id: { not: payment.id },
          status: { in: COUNTED_STATUSES },
          createdAt: { gte: this.fraud.startOfBusinessDay(now) },
        },
        _sum: { amount: true },
      }),
      this.prisma.payment.count({
        where: {
          payerUserId: user.userId,
          id: { not: payment.id },
          createdAt: { gte: new Date(now.getTime() - windowSeconds * 1000) },
        },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: user.userId },
        select: { status: true, blockedUntil: true, verificationLevel: true },
      }),
    ]);
    return this.fraud.evaluatePayment({
      userId: user.userId,
      verificationLevel: account.verificationLevel,
      accountStatus: account.status,
      blockedUntil: account.blockedUntil,
      amount: payment.amount.toFixed(2),
      dailyTotal: (daily._sum.amount ?? new Prisma.Decimal(0)).toFixed(2),
      recentPaymentCount: recent,
      now,
    });
  }

  /** US-12: same key + same request returns the original; same key + different request is refused. */
  private replay(existing: Payment, requestHash: string) {
    if (existing.requestHash !== requestHash) {
      throw new UnprocessableEntityException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'This idempotency key was already used for a different payment',
      });
    }
    return { ...this.toResponse(existing), replayed: true };
  }

  private async activeService(serviceId: string): Promise<ServiceForPayment> {
    const service = await this.catalog.findServiceForPayment(serviceId);
    if (!service)
      throw new NotFoundException({ code: 'SERVICE_NOT_FOUND', message: 'Service not found' });
    if (!service.billerActive || !service.serviceActive) {
      throw new UnprocessableEntityException({
        code: 'BILLER_DISABLED',
        message: `${service.billerName} is not available`,
      });
    }
    return service;
  }

  private gateway(): BillerGateway {
    if (!this.billers) {
      throw new ServiceUnavailableException({
        code: 'BILLER_INTEGRATION_UNAVAILABLE',
        message: 'Biller integration is not configured',
      });
    }
    return this.billers;
  }

  private async findByReference(reference: string): Promise<Payment> {
    const payment = await this.prisma.payment.findUnique({ where: { reference } });
    if (!payment)
      throw new NotFoundException({ code: 'PAYMENT_NOT_FOUND', message: 'Payment not found' });
    return payment;
  }

  private async requerySchedule(): Promise<number[]> {
    const value = await this.fees.getSetting('UNKNOWN_REQUERY_MINUTES').catch(() => '1,5,15');
    return value.split(',').map(Number);
  }

  private startOfCairoDay(now: Date): Date {
    const cairo = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    return new Date(`${cairo.toISOString().slice(0, 10)}T00:00:00+02:00`);
  }

  private newReference(): string {
    return `PL-${Date.now().toString(36).toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
  }

  private hash(value: unknown): string {
    return createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  private errorCode(error: unknown): string | undefined {
    if (error instanceof HttpException) {
      const body = error.getResponse();
      if (typeof body === 'object' && body && 'code' in body)
        return String((body as { code: unknown }).code);
      if (error.getStatus() === HttpStatus.FORBIDDEN) return 'ACCOUNT_BLOCKED';
    }
    return undefined;
  }

  toResponse(payment: Payment) {
    return {
      paymentReference: payment.reference,
      status: payment.status,
      channel: payment.channel,
      biller: { code: payment.billerCode, name: payment.billerName },
      amount: payment.amount.toFixed(2),
      fee: payment.fee.toFixed(2),
      total: payment.total.toFixed(2),
      commission: payment.commission.toFixed(2),
      promotionApplied: payment.promotionApplied,
      billerReference: payment.billerReference,
      failureCode: payment.failureCode,
      failureMessage: payment.failureMessage,
      createdAt: payment.createdAt.toISOString(),
      updatedAt: payment.updatedAt.toISOString(),
    };
  }
}
