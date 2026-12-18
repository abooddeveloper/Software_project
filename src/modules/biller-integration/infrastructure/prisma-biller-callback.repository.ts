import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../shared/database/prisma.service.js';
import type {
  BillerCallbackRecord,
  BillerCallbackRepository,
} from '../application/biller-callback.repository.port.js';

@Injectable()
export class PrismaBillerCallbackRepository implements BillerCallbackRepository {
  constructor(private readonly prisma: PrismaService) {}

  async recordIfNew(record: BillerCallbackRecord): Promise<boolean> {
    try {
      await this.prisma.billerCallback.create({
        data: {
          billerCode: record.billerCode,
          paymentReference: record.paymentReference,
          outcome: record.outcome,
          billerReference: record.billerReference ?? null,
          payload: record.payload as Prisma.InputJsonValue,
        },
      });
      return true;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        return false;
      }
      throw error;
    }
  }
}
