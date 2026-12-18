import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import type {
  PaymentReconciliationPort,
  ReconcilablePayment,
} from '../../../shared/interfaces/payment-events.interface.js';
import { ReconciliationService } from './reconciliation.service.js';

class FakePaymentPort implements PaymentReconciliationPort {
  confirmed: Array<[string, string]> = [];
  failed: Array<[string, string]> = [];
  failOn = new Set<string>();
  constructor(private readonly payments: ReconcilablePayment[]) {}
  listPaymentsForBillerDay(): Promise<ReconcilablePayment[]> {
    return Promise.resolve(this.payments);
  }
  confirmFromSettlement(reference: string, billerReference: string): Promise<void> {
    if (this.failOn.has(reference)) return Promise.reject(new Error('illegal transition'));
    this.confirmed.push([reference, billerReference]);
    return Promise.resolve();
  }
  failFromSettlement(reference: string, reason: string): Promise<void> {
    this.failed.push([reference, reason]);
    return Promise.resolve();
  }
}

const p = (paymentReference: string, status: ReconcilablePayment['status'], amount = '100.00') => ({
  paymentReference,
  billerCode: 'ELECTROCO',
  amount,
  status,
  createdAt: '2026-12-17T08:00:00.000Z',
});

function fakePrisma() {
  return {
    reconciliationReport: {
      create: jest.fn(
        ({
          data,
        }: {
          data: Record<string, unknown> & {
            differences: { create: Array<Record<string, unknown>> };
          };
        }) =>
          Promise.resolve({
            ...data,
            id: '0f7d7d0e-2b9f-4e0f-9c56-8d1f1d0a0a01',
            createdAt: new Date('2026-12-18T10:00:00Z'),
            differences: data.differences.create.map((d, index) => ({
              ...d,
              id: `d${index}`,
              paylinkAmount: d.paylinkAmount ? new Prisma.Decimal(d.paylinkAmount as string) : null,
              billerAmount: d.billerAmount ? new Prisma.Decimal(d.billerAmount as string) : null,
            })),
          }),
      ),
      findMany: jest.fn(),
      findUnique: jest.fn(),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
  };
}

const actorUserId = '956d5f68-89cd-4c4d-8a12-548cd302981d';
const header = 'paymentReference,amount,status';

describe('ReconciliationService (US-30)', () => {
  it('responds 503 PAYMENTS_UNAVAILABLE without a payment port', async () => {
    const service = new ReconciliationService(fakePrisma() as unknown as PrismaService);
    await expect(
      service.run({
        actorUserId,
        billerCode: 'ELECTROCO',
        day: '2026-12-17',
        settlementCsv: header,
      }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('settles UNKNOWN payments, flags every difference type and saves counts (AC1-AC5)', async () => {
    const port = new FakePaymentPort([
      p('MATCH', 'COMPLETED'),
      p('UNK-PAID', 'UNKNOWN'),
      p('UNK-NOTFOUND', 'UNKNOWN'),
      p('UNK-MISSING', 'UNKNOWN'),
      p('DONE-MISSING', 'COMPLETED'),
      p('DONE-AMOUNT', 'COMPLETED'),
      p('FAILED-PAID', 'FAILED'),
    ]);
    const prisma = fakePrisma();
    const service = new ReconciliationService(prisma as unknown as PrismaService, port);
    const report = await service.run({
      actorUserId,
      billerCode: 'ELECTROCO',
      day: '2026-12-17',
      settlementCsv: [
        header,
        'MATCH,100.00,PAID',
        'UNK-PAID,100.00,PAID',
        'UNK-NOTFOUND,100.00,NOT_FOUND',
        'DONE-AMOUNT,90.00,PAID',
        'FAILED-PAID,100.00,PAID',
        'STRANGER,50.00,PAID',
      ].join('\n'),
    });

    expect(port.confirmed).toEqual([['UNK-PAID', 'SETTLEMENT-ELECTROCO-2026-12-17']]);
    expect(port.failed.map(([ref]) => ref)).toEqual(['UNK-NOTFOUND', 'UNK-MISSING']);
    expect(report).toMatchObject({
      billerCode: 'ELECTROCO',
      day: '2026-12-17',
      counts: {
        matched: 2,
        missingAtBiller: 1,
        missingAtPaylink: 1,
        amountMismatches: 1,
        statusMismatches: 1,
        unknownConfirmed: 1,
        unknownFailed: 2,
      },
    });
    const differences = (
      report.differences as Array<{ type: string; paymentReference: string; resolution: string }>
    ).map((d) => [d.type, d.paymentReference, d.resolution]);
    expect(differences).toEqual(
      expect.arrayContaining([
        ['MISSING_AT_BILLER', 'DONE-MISSING', 'NEEDS_REVIEW'],
        ['AMOUNT_MISMATCH', 'DONE-AMOUNT', 'NEEDS_REVIEW'],
        ['STATUS_MISMATCH', 'FAILED-PAID', 'NEEDS_REVIEW'],
        ['MISSING_AT_PAYLINK', 'STRANGER', 'NEEDS_REVIEW'],
        ['UNKNOWN_CONFIRMED', 'UNK-PAID', 'AUTO_RESOLVED'],
        ['UNKNOWN_FAILED', 'UNK-NOTFOUND', 'AUTO_RESOLVED'],
        ['UNKNOWN_FAILED', 'UNK-MISSING', 'AUTO_RESOLVED'],
      ]),
    );
    expect(differences).toHaveLength(7);
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ action: 'RECONCILIATION_RUN', actorUserId }),
    });
  });

  it('records a failed automatic update for support instead of aborting the run', async () => {
    const port = new FakePaymentPort([p('UNK', 'UNKNOWN')]);
    port.failOn.add('UNK');
    const service = new ReconciliationService(fakePrisma() as unknown as PrismaService, port);
    const report = await service.run({
      actorUserId,
      billerCode: 'ELECTROCO',
      day: '2026-12-17',
      settlementCsv: `${header}\nUNK,100.00,PAID`,
    });
    expect(report).toMatchObject({
      counts: { unknownConfirmed: 0, matched: 0 },
      differences: [
        expect.objectContaining({
          type: 'UNKNOWN_CONFIRMED',
          resolution: 'ACTION_FAILED',
          note: expect.stringContaining('illegal transition'),
        }),
      ],
    });
  });

  it('rejects an invalid settlement file or day with 400', async () => {
    const service = new ReconciliationService(
      fakePrisma() as unknown as PrismaService,
      new FakePaymentPort([]),
    );
    await expect(
      service.run({
        actorUserId,
        billerCode: 'ELECTROCO',
        day: '2026-12-17',
        settlementCsv: 'bad',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.run({
        actorUserId,
        billerCode: 'ELECTROCO',
        day: '2026-02-30',
        settlementCsv: header,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('lists reports and returns one by id, or 404', async () => {
    const prisma = fakePrisma();
    const stored = {
      id: 'r1',
      billerCode: 'AQUACO',
      businessDay: new Date('2026-12-17T00:00:00Z'),
      runByUserId: actorUserId,
      settlementRowCount: 1,
      paylinkPaymentCount: 1,
      matchedCount: 1,
      missingAtBillerCount: 0,
      missingAtPaylinkCount: 0,
      amountMismatchCount: 0,
      statusMismatchCount: 0,
      unknownConfirmedCount: 0,
      unknownFailedCount: 0,
      createdAt: new Date('2026-12-18T10:00:00Z'),
    };
    prisma.reconciliationReport.findMany.mockResolvedValue([stored]);
    prisma.reconciliationReport.findUnique.mockResolvedValueOnce({ ...stored, differences: [] });
    const service = new ReconciliationService(prisma as unknown as PrismaService);
    await expect(service.listReports()).resolves.toEqual([
      expect.objectContaining({
        reportId: 'r1',
        day: '2026-12-17',
        counts: expect.objectContaining({ matched: 1 }),
      }),
    ]);
    await expect(service.getReport('r1')).resolves.toMatchObject({
      reportId: 'r1',
      differences: [],
    });
    prisma.reconciliationReport.findUnique.mockResolvedValueOnce(null);
    await expect(service.getReport('r2')).rejects.toBeInstanceOf(NotFoundException);
  });
});
