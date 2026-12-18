import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma, ReconciliationDifferenceType, ReconciliationResolution } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import {
  PAYMENT_RECONCILIATION_PORT,
  type PaymentReconciliationPort,
} from '../../../shared/interfaces/payment-events.interface.js';
import { planReconciliation } from '../domain/reconciliation-plan.js';
import { parseSettlementCsv, SettlementFileError } from '../domain/settlement-file.js';

export interface RunReconciliationCommand {
  actorUserId: string;
  billerCode: string;
  day: string;
  settlementCsv: string;
}

const reportInclude = {
  differences: { orderBy: [{ type: 'asc' }, { paymentReference: 'asc' }] },
} satisfies Prisma.ReconciliationReportInclude;

type ReportWithDifferences = Prisma.ReconciliationReportGetPayload<{
  include: typeof reportInclude;
}>;

@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(PAYMENT_RECONCILIATION_PORT)
    private readonly payments?: PaymentReconciliationPort,
  ) {}

  async run(command: RunReconciliationCommand): Promise<Record<string, unknown>> {
    if (!this.payments) {
      throw new ServiceUnavailableException({
        code: 'PAYMENTS_UNAVAILABLE',
        message: 'Payment processing is not available for reconciliation',
      });
    }
    const businessDay = parseDay(command.day);
    let rows;
    try {
      rows = parseSettlementCsv(command.settlementCsv);
    } catch (error) {
      if (error instanceof SettlementFileError) {
        throw new BadRequestException({ code: 'INVALID_SETTLEMENT_FILE', message: error.message });
      }
      throw error;
    }

    const payments = await this.payments.listPaymentsForBillerDay(command.billerCode, command.day);
    const plan = planReconciliation(payments, rows);

    const differences: Prisma.ReconciliationDifferenceCreateWithoutReportInput[] =
      plan.differences.map((difference) => ({
        ...difference,
        type: difference.type,
        resolution: ReconciliationResolution.NEEDS_REVIEW,
      }));
    let unknownConfirmed = 0;
    let unknownFailed = 0;
    for (const action of plan.actions) {
      const type =
        action.action === 'CONFIRM'
          ? ReconciliationDifferenceType.UNKNOWN_CONFIRMED
          : ReconciliationDifferenceType.UNKNOWN_FAILED;
      let resolution: ReconciliationResolution = ReconciliationResolution.AUTO_RESOLVED;
      let note = action.reason;
      try {
        if (action.action === 'CONFIRM') {
          await this.payments.confirmFromSettlement(
            action.paymentReference,
            action.billerReference ?? `SETTLEMENT-${command.billerCode}-${command.day}`,
          );
          unknownConfirmed += 1;
        } else {
          await this.payments.failFromSettlement(action.paymentReference, action.reason);
          unknownFailed += 1;
        }
      } catch (error) {
        resolution = ReconciliationResolution.ACTION_FAILED;
        note = `${action.reason}; automatic update failed: ${error instanceof Error ? error.message : String(error)}`;
        this.logger.error(`Settlement ${action.action} for ${action.paymentReference} failed`);
      }
      differences.push({
        type,
        resolution,
        paymentReference: action.paymentReference,
        paylinkStatus: 'UNKNOWN',
        paylinkAmount: action.paylinkAmount,
        billerStatus: action.billerStatus,
        billerAmount: action.billerAmount,
        note: note.slice(0, 500),
      });
    }

    const count = (type: string): number =>
      plan.differences.filter((difference) => difference.type === type).length;
    const report = await this.prisma.reconciliationReport.create({
      data: {
        billerCode: command.billerCode,
        businessDay,
        runByUserId: command.actorUserId,
        settlementRowCount: rows.length,
        paylinkPaymentCount: payments.length,
        matchedCount: plan.matched.length + unknownConfirmed,
        missingAtBillerCount: count('MISSING_AT_BILLER'),
        missingAtPaylinkCount: count('MISSING_AT_PAYLINK'),
        amountMismatchCount: count('AMOUNT_MISMATCH'),
        statusMismatchCount: count('STATUS_MISMATCH'),
        unknownConfirmedCount: unknownConfirmed,
        unknownFailedCount: unknownFailed,
        differences: { create: differences },
      },
      include: reportInclude,
    });
    await this.prisma.auditLog.create({
      data: {
        actorUserId: command.actorUserId,
        action: 'RECONCILIATION_RUN',
        entityType: 'RECONCILIATION_REPORT',
        entityId: report.id,
        reason: `Settlement file for ${command.billerCode} ${command.day}`,
        after: { unknownConfirmed, unknownFailed, differences: differences.length },
      },
    });
    return toView(report);
  }

  async listReports(limit = 50): Promise<Array<Record<string, unknown>>> {
    const reports = await this.prisma.reconciliationReport.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return reports.map((report) => toSummary(report));
  }

  async getReport(id: string): Promise<Record<string, unknown>> {
    const report = await this.prisma.reconciliationReport.findUnique({
      where: { id },
      include: reportInclude,
    });
    if (!report) {
      throw new NotFoundException({
        code: 'RECONCILIATION_REPORT_NOT_FOUND',
        message: 'Reconciliation report not found',
      });
    }
    return toView(report);
  }
}

function parseDay(day: string): Date {
  const date = new Date(`${day}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== day) {
    throw new BadRequestException({
      code: 'INVALID_DAY',
      message: 'day must be a valid YYYY-MM-DD date',
    });
  }
  return date;
}

function toSummary(report: Prisma.ReconciliationReportGetPayload<object>): Record<string, unknown> {
  return {
    reportId: report.id,
    billerCode: report.billerCode,
    day: report.businessDay.toISOString().slice(0, 10),
    runByUserId: report.runByUserId,
    settlementRowCount: report.settlementRowCount,
    paylinkPaymentCount: report.paylinkPaymentCount,
    counts: {
      matched: report.matchedCount,
      missingAtBiller: report.missingAtBillerCount,
      missingAtPaylink: report.missingAtPaylinkCount,
      amountMismatches: report.amountMismatchCount,
      statusMismatches: report.statusMismatchCount,
      unknownConfirmed: report.unknownConfirmedCount,
      unknownFailed: report.unknownFailedCount,
    },
    createdAt: report.createdAt.toISOString(),
  };
}

function toView(report: ReportWithDifferences): Record<string, unknown> {
  return {
    ...toSummary(report),
    differences: report.differences.map((difference) => ({
      differenceId: difference.id,
      paymentReference: difference.paymentReference,
      type: difference.type,
      resolution: difference.resolution,
      paylinkStatus: difference.paylinkStatus,
      paylinkAmount: difference.paylinkAmount?.toFixed(2) ?? null,
      billerStatus: difference.billerStatus,
      billerAmount: difference.billerAmount?.toFixed(2) ?? null,
      note: difference.note,
    })),
  };
}
