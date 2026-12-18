import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import type { PrismaService } from '../../../shared/database/prisma.service.js';
import { PrismaBillerCallbackRepository } from './prisma-biller-callback.repository.js';
import { BusinessSettingsBillerTimeoutProvider } from './business-settings-biller-timeout.provider.js';

const testDatabaseUrl =
  process.env.BILLER_TEST_DATABASE_URL ?? process.env.LEDGER_TEST_DATABASE_URL;
const postgresDescribe = testDatabaseUrl ? describe : describe.skip;

postgresDescribe('Biller Integration PostgreSQL integration', () => {
  let schemaName: string;
  let db: PrismaClient;

  function adminClient(): PrismaClient {
    const adminUrl = new URL(testDatabaseUrl as string);
    adminUrl.searchParams.set('schema', 'public');
    return new PrismaClient({ datasources: { db: { url: adminUrl.toString() } } });
  }

  beforeAll(async () => {
    schemaName = `biller_it_${randomUUID().replaceAll('-', '')}`;
    const admin = adminClient();
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schemaName}"`);
    await admin.$disconnect();
    const schemaUrl = new URL(testDatabaseUrl as string);
    schemaUrl.searchParams.set('schema', schemaName);
    execFileSync(
      process.execPath,
      [
        resolve('node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--schema',
        'prisma/schema.prisma',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: schemaUrl.toString() },
        stdio: 'pipe',
      },
    );
    db = new PrismaClient({ datasources: { db: { url: schemaUrl.toString() } } });
    await db.$connect();
  }, 60_000);

  afterAll(async () => {
    if (db) await db.$disconnect();
    const admin = adminClient();
    await admin.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    await admin.$disconnect();
  });

  it('stores a callback once per (biller, reference, outcome)', async () => {
    const repository = new PrismaBillerCallbackRepository(db as unknown as PrismaService);
    const record = {
      billerCode: 'TOPUPNET',
      paymentReference: 'PL-DB-1',
      outcome: 'CONFIRMED' as const,
      billerReference: 'TN-1',
      payload: { status: 'success' },
    };

    await expect(repository.recordIfNew(record)).resolves.toBe(true);
    await expect(repository.recordIfNew({ ...record, payload: { again: true } })).resolves.toBe(
      false,
    );
    await expect(repository.recordIfNew({ ...record, outcome: 'REFUSED' })).resolves.toBe(true);
    await expect(db.billerCallback.count({ where: { paymentReference: 'PL-DB-1' } })).resolves.toBe(
      2,
    );
  });

  it('reads the biller timeout from business_settings, with an env override', async () => {
    const prisma = db as unknown as PrismaService;
    const fromDb = new BusinessSettingsBillerTimeoutProvider(prisma, new ConfigService({}));
    await expect(fromDb.getTimeoutMs()).resolves.toBe(10_000);

    await db.businessSetting.update({
      where: { key: 'BILLER_TIMEOUT_SECONDS' },
      data: { value: '7' },
    });
    await expect(fromDb.getTimeoutMs()).resolves.toBe(7_000);

    const overridden = new BusinessSettingsBillerTimeoutProvider(
      prisma,
      new ConfigService({ BILLER_TIMEOUT_MS: '250' }),
    );
    await expect(overridden.getTimeoutMs()).resolves.toBe(250);
  });
});
