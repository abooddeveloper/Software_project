import { BadRequestException } from '@nestjs/common';
import { BillerCatalogService, type ServiceForPayment } from './biller-catalog.service';

const electricity: ServiceForPayment = {
  serviceId: 's1',
  serviceCode: 'ELECTRICITY_BILL',
  serviceName: 'Electricity bill',
  inquiryRequired: true,
  minAmount: '5.00',
  maxAmount: '10000.00',
  inputFields: [
    { name: 'meterNumber', label: 'Meter number', type: 'string', pattern: '^[0-9]{5,12}$' },
  ],
  billerId: 'b1',
  billerCode: 'ELECTROCO',
  billerName: 'ElectroCo',
  category: 'ELECTRICITY',
  billerActive: true,
  serviceActive: true,
};

describe('BillerCatalogService', () => {
  const service = new BillerCatalogService({} as never);

  it('accepts the required input fields declared by the service (US-09 AC2)', () => {
    expect(service.validateFields(electricity, { meterNumber: ' 12345 ' })).toEqual({
      meterNumber: '12345',
    });
  });

  it('rejects a missing or invalid field with the field name', () => {
    expect(() => service.validateFields(electricity, {})).toThrow(BadRequestException);
    expect(() => service.validateFields(electricity, { meterNumber: 'abc' })).toThrow(
      BadRequestException,
    );
  });

  it('only lists active billers to customers (US-09 AC3)', async () => {
    const findMany = jest.fn().mockResolvedValue([]);
    await new BillerCatalogService({ biller: { findMany } } as never).listActiveBillers();
    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isActive: true } }));
  });

  it('records a disable as BILLER_DISABLED with before and after values (US-08 AC4)', async () => {
    const before = {
      id: 'b1',
      code: 'AQUACO',
      name: 'AquaCo',
      category: 'WATER',
      integrationType: 'SOAP_XML',
      isActive: true,
      services: [],
    };
    const tx = {
      biller: {
        findUnique: jest.fn().mockResolvedValue(before),
        update: jest.fn().mockResolvedValue({ ...before, isActive: false }),
      },
      auditLog: { create: jest.fn() },
    };
    const prisma = { $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
    const result = await new BillerCatalogService(prisma as never).updateBiller('admin', 'b1', {
      isActive: false,
    });
    expect(result.isActive).toBe(false);
    expect(tx.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: 'BILLER_DISABLED',
          before: expect.objectContaining({ isActive: true }),
          after: expect.objectContaining({ isActive: false }),
        }),
      }),
    );
  });
});
