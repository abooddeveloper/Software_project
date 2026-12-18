import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BillerCategory, BillerIntegrationType, Prisma } from '@prisma/client';
import { Decimal } from 'decimal.js';
import { PrismaService } from '../../../shared/database/prisma.service.js';

export interface BillerInputField {
  name: string;
  label: string;
  type: 'string';
  pattern?: string;
}

export interface ServiceForPayment {
  serviceId: string;
  serviceCode: string;
  serviceName: string;
  inquiryRequired: boolean;
  minAmount: string;
  maxAmount: string;
  inputFields: BillerInputField[];
  billerId: string;
  billerCode: string;
  billerName: string;
  category: BillerCategory;
  billerActive: boolean;
  serviceActive: boolean;
}

const billerWithServices = {
  services: { orderBy: { code: 'asc' } },
} satisfies Prisma.BillerInclude;
type BillerWithServices = Prisma.BillerGetPayload<{ include: typeof billerWithServices }>;

@Injectable()
export class BillerCatalogService {
  constructor(private readonly prisma: PrismaService) {}

  /** US-09: customers only see active billers and active services. */
  async listActiveBillers() {
    const billers = await this.prisma.biller.findMany({
      where: { isActive: true },
      include: { services: { where: { isActive: true }, orderBy: { code: 'asc' } } },
      orderBy: { name: 'asc' },
    });
    return billers.map((biller) => this.toBillerDto(biller));
  }

  async getActiveBiller(billerId: string) {
    const biller = await this.prisma.biller.findFirst({
      where: { id: billerId, isActive: true },
      include: { services: { where: { isActive: true }, orderBy: { code: 'asc' } } },
    });
    if (!biller)
      throw new NotFoundException({ code: 'BILLER_NOT_FOUND', message: 'Biller not found' });
    return this.toBillerDto(biller);
  }

  async listAllBillers() {
    const billers = await this.prisma.biller.findMany({
      include: billerWithServices,
      orderBy: { name: 'asc' },
    });
    return billers.map((biller) => this.toBillerDto(biller));
  }

  async createBiller(
    actorUserId: string,
    input: {
      code: string;
      name: string;
      category: BillerCategory;
      integrationType: BillerIntegrationType;
    },
  ) {
    const code = input.code.trim().toUpperCase();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const biller = await tx.biller.create({
          data: {
            code,
            name: input.name.trim(),
            category: input.category,
            integrationType: input.integrationType,
          },
          include: billerWithServices,
        });
        await this.audit(
          tx,
          actorUserId,
          'BILLER_CREATED',
          'BILLER',
          biller.id,
          null,
          this.snapshot(biller),
        );
        return this.toBillerDto(biller);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'BILLER_CODE_TAKEN',
          message: 'A biller with this code exists',
        });
      }
      throw error;
    }
  }

  /** US-08 AC2/AC4: edit or disable a biller; before and after values are audited. */
  async updateBiller(
    actorUserId: string,
    billerId: string,
    input: {
      name?: string;
      category?: BillerCategory;
      integrationType?: BillerIntegrationType;
      isActive?: boolean;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.biller.findUnique({
        where: { id: billerId },
        include: billerWithServices,
      });
      if (!before)
        throw new NotFoundException({ code: 'BILLER_NOT_FOUND', message: 'Biller not found' });
      const after = await tx.biller.update({
        where: { id: billerId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.category !== undefined ? { category: input.category } : {}),
          ...(input.integrationType !== undefined
            ? { integrationType: input.integrationType }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
        include: billerWithServices,
      });
      const action =
        input.isActive === false && before.isActive
          ? 'BILLER_DISABLED'
          : input.isActive === true && !before.isActive
            ? 'BILLER_ENABLED'
            : 'BILLER_UPDATED';
      await this.audit(
        tx,
        actorUserId,
        action,
        'BILLER',
        billerId,
        this.snapshot(before),
        this.snapshot(after),
      );
      return this.toBillerDto(after);
    });
  }

  async createService(
    actorUserId: string,
    billerId: string,
    input: {
      code: string;
      name: string;
      inquiryRequired: boolean;
      minAmount: string;
      maxAmount: string;
      inputFields: BillerInputField[];
    },
  ) {
    this.assertAmountRange(input.minAmount, input.maxAmount);
    this.assertFields(input.inputFields);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const biller = await tx.biller.findUnique({ where: { id: billerId } });
        if (!biller)
          throw new NotFoundException({ code: 'BILLER_NOT_FOUND', message: 'Biller not found' });
        const service = await tx.billerService.create({
          data: {
            billerId,
            code: input.code.trim().toUpperCase(),
            name: input.name.trim(),
            inquiryRequired: input.inquiryRequired,
            minAmount: input.minAmount,
            maxAmount: input.maxAmount,
            inputFields: input.inputFields as unknown as Prisma.InputJsonValue,
          },
        });
        await this.audit(
          tx,
          actorUserId,
          'BILLER_SERVICE_CREATED',
          'BILLER_SERVICE',
          service.id,
          null,
          this.serviceSnapshot(service),
        );
        return this.toServiceDto(service);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ConflictException({
          code: 'SERVICE_CODE_TAKEN',
          message: 'This biller already has a service with this code',
        });
      }
      throw error;
    }
  }

  async updateService(
    actorUserId: string,
    serviceId: string,
    input: {
      name?: string;
      inquiryRequired?: boolean;
      minAmount?: string;
      maxAmount?: string;
      inputFields?: BillerInputField[];
      isActive?: boolean;
    },
  ) {
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.billerService.findUnique({ where: { id: serviceId } });
      if (!before)
        throw new NotFoundException({ code: 'SERVICE_NOT_FOUND', message: 'Service not found' });
      this.assertAmountRange(
        input.minAmount ?? before.minAmount.toFixed(2),
        input.maxAmount ?? before.maxAmount.toFixed(2),
      );
      if (input.inputFields) this.assertFields(input.inputFields);
      const after = await tx.billerService.update({
        where: { id: serviceId },
        data: {
          ...(input.name !== undefined ? { name: input.name.trim() } : {}),
          ...(input.inquiryRequired !== undefined
            ? { inquiryRequired: input.inquiryRequired }
            : {}),
          ...(input.minAmount !== undefined ? { minAmount: input.minAmount } : {}),
          ...(input.maxAmount !== undefined ? { maxAmount: input.maxAmount } : {}),
          ...(input.inputFields !== undefined
            ? { inputFields: input.inputFields as unknown as Prisma.InputJsonValue }
            : {}),
          ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
        },
      });
      await this.audit(
        tx,
        actorUserId,
        'BILLER_SERVICE_UPDATED',
        'BILLER_SERVICE',
        serviceId,
        this.serviceSnapshot(before),
        this.serviceSnapshot(after),
      );
      return this.toServiceDto(after);
    });
  }

  /** Used by Payment Processing: resolves a service with its biller, active or not. */
  async findServiceForPayment(serviceId: string): Promise<ServiceForPayment | null> {
    const service = await this.prisma.billerService.findUnique({
      where: { id: serviceId },
      include: { biller: true },
    });
    if (!service) return null;
    return {
      serviceId: service.id,
      serviceCode: service.code,
      serviceName: service.name,
      inquiryRequired: service.inquiryRequired,
      minAmount: service.minAmount.toFixed(2),
      maxAmount: service.maxAmount.toFixed(2),
      inputFields: service.inputFields as unknown as BillerInputField[],
      billerId: service.biller.id,
      billerCode: service.biller.code,
      billerName: service.biller.name,
      category: service.biller.category,
      billerActive: service.biller.isActive,
      serviceActive: service.isActive,
    };
  }

  /** Checks customer input against the service's declared fields (US-09 AC2). */
  validateFields(
    service: ServiceForPayment,
    fields: Record<string, unknown>,
  ): Record<string, string> {
    const clean: Record<string, string> = {};
    for (const field of service.inputFields) {
      const value = fields?.[field.name];
      if (typeof value !== 'string' || !value.trim()) {
        throw new BadRequestException({
          code: 'MISSING_FIELD',
          message: `${field.label} is required`,
          details: { field: field.name },
        });
      }
      if (field.pattern && !new RegExp(field.pattern).test(value.trim())) {
        throw new BadRequestException({
          code: 'INVALID_FIELD',
          message: `${field.label} is not valid`,
          details: { field: field.name },
        });
      }
      clean[field.name] = value.trim();
    }
    return clean;
  }

  private assertAmountRange(min: string, max: string): void {
    if (!new Decimal(min).gt(0) || new Decimal(min).gt(max)) {
      throw new BadRequestException({
        code: 'INVALID_AMOUNT_RANGE',
        message: 'Minimum amount must be positive and not greater than the maximum amount',
      });
    }
  }

  private assertFields(fields: BillerInputField[]): void {
    const names = new Set<string>();
    for (const field of fields) {
      if (!/^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(field.name) || names.has(field.name)) {
        throw new BadRequestException({
          code: 'INVALID_INPUT_FIELDS',
          message: 'Field names must be unique identifiers',
        });
      }
      if (field.pattern) {
        try {
          new RegExp(field.pattern);
        } catch {
          throw new BadRequestException({
            code: 'INVALID_INPUT_FIELDS',
            message: `Invalid pattern for ${field.name}`,
          });
        }
      }
      names.add(field.name);
    }
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    action: string,
    entityType: string,
    entityId: string,
    before: Prisma.InputJsonValue | null,
    after: Prisma.InputJsonValue,
  ): Promise<void> {
    await tx.auditLog.create({
      data: {
        actorUserId,
        action,
        entityType,
        entityId,
        reason: 'Catalog change by administrator',
        ...(before ? { before } : {}),
        after,
      },
    });
  }

  private snapshot(biller: {
    code: string;
    name: string;
    category: string;
    integrationType: string;
    isActive: boolean;
  }) {
    return {
      code: biller.code,
      name: biller.name,
      category: biller.category,
      integrationType: biller.integrationType,
      isActive: biller.isActive,
    };
  }

  private serviceSnapshot(service: Prisma.BillerServiceGetPayload<Record<string, never>>) {
    return {
      code: service.code,
      name: service.name,
      inquiryRequired: service.inquiryRequired,
      minAmount: service.minAmount.toFixed(2),
      maxAmount: service.maxAmount.toFixed(2),
      inputFields: service.inputFields as Prisma.InputJsonValue,
      isActive: service.isActive,
    };
  }

  private toServiceDto(service: Prisma.BillerServiceGetPayload<Record<string, never>>) {
    return {
      serviceId: service.id,
      code: service.code,
      name: service.name,
      inquiryRequired: service.inquiryRequired,
      minAmount: service.minAmount.toFixed(2),
      maxAmount: service.maxAmount.toFixed(2),
      inputFields: service.inputFields as unknown as BillerInputField[],
      isActive: service.isActive,
    };
  }

  private toBillerDto(biller: BillerWithServices) {
    return {
      billerId: biller.id,
      code: biller.code,
      name: biller.name,
      category: biller.category,
      integrationType: biller.integrationType,
      isActive: biller.isActive,
      services: biller.services.map((service) => this.toServiceDto(service)),
    };
  }
}
