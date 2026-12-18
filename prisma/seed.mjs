import { randomBytes, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';
import {
  AccountStatus,
  CurrencyCode,
  LedgerAccountCategory,
  PrismaClient,
  UserRole,
  VerificationLevel,
} from '@prisma/client';

const scrypt = promisify(scryptCallback);
const prisma = new PrismaClient();

async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const derivedKey = await scrypt(password, salt, 64);
  return `scrypt$${salt}$${Buffer.from(derivedKey).toString('hex')}`;
}

const userSeeds = [
  {
    name: 'PayLink Demo Customer',
    phone: '01012340001',
    role: UserRole.CUSTOMER,
    verificationLevel: VerificationLevel.BASIC,
  },
  {
    name: 'PayLink Demo Agent',
    phone: '01012340002',
    role: UserRole.AGENT,
    verificationLevel: VerificationLevel.VERIFIED,
  },
  {
    name: 'PayLink Demo Admin',
    phone: '01012340003',
    role: UserRole.ADMIN,
    verificationLevel: VerificationLevel.VERIFIED,
  },
  {
    name: 'PayLink Demo Support',
    phone: '01012340004',
    role: UserRole.SUPPORT,
    verificationLevel: VerificationLevel.VERIFIED,
  },
];

const systemAccounts = [
  {
    category: LedgerAccountCategory.SYSTEM_FUNDING,
    externalReference: 'GENERAL',
    name: 'General funding',
  },
  {
    category: LedgerAccountCategory.SYSTEM_CLEARING,
    externalReference: 'SIMULATED_CARD_GATEWAY',
    name: 'Simulated card clearing',
  },
  {
    category: LedgerAccountCategory.BILLER_PAYABLE,
    externalReference: 'DEMO_BILLER',
    name: 'Demo biller payable',
  },
  {
    category: LedgerAccountCategory.FEE_REVENUE,
    externalReference: 'PAYLINK',
    name: 'PayLink fee revenue',
  },
  {
    category: LedgerAccountCategory.AGENT_COMMISSION_PAYABLE,
    externalReference: 'PAYLINK',
    name: 'Agent commission payable',
  },
];

async function main() {
  const seedPassword = process.env.DEV_SEED_PASSWORD;
  if (!seedPassword || seedPassword.length < 12) {
    throw new Error(
      'Set DEV_SEED_PASSWORD to a development password of at least 12 characters before seeding.',
    );
  }
  const passwordHash = await hashPassword(seedPassword);

  await prisma.$transaction(async (tx) => {
    const users = [];
    for (const seed of userSeeds) {
      const user = await tx.user.upsert({
        where: { phone: seed.phone },
        create: {
          ...seed,
          passwordHash,
          status: AccountStatus.ACTIVE,
        },
        update: {
          name: seed.name,
          role: seed.role,
          verificationLevel: seed.verificationLevel,
        },
      });
      users.push(user);
    }

    for (const user of users.filter(
      ({ role }) => role === UserRole.CUSTOMER || role === UserRole.AGENT,
    )) {
      const wallet = await tx.wallet.upsert({
        where: { userId: user.id },
        create: { userId: user.id },
        update: {},
      });
      const categories =
        user.role === UserRole.CUSTOMER
          ? [LedgerAccountCategory.CUSTOMER_AVAILABLE, LedgerAccountCategory.CUSTOMER_HELD]
          : [LedgerAccountCategory.AGENT_AVAILABLE, LedgerAccountCategory.AGENT_HELD];

      for (const category of categories) {
        const code = `wallet:${wallet.id}:${category.toLowerCase()}`;
        await tx.ledgerAccount.upsert({
          where: { code },
          create: {
            code,
            name: `${user.role} ${category.toLowerCase().replaceAll('_', ' ')}`,
            category,
            currency: CurrencyCode.EGP,
            walletId: wallet.id,
            isSystem: false,
          },
          update: {},
        });
      }
    }

    for (const account of systemAccounts) {
      const code = `system:${account.category.toLowerCase()}:${account.externalReference.toLowerCase()}`;
      await tx.ledgerAccount.upsert({
        where: { code },
        create: {
          ...account,
          code,
          currency: CurrencyCode.EGP,
          isSystem: true,
        },
        update: { name: account.name },
      });
    }
  });
}

main()
  .catch((error) => {
    console.error('Development seed failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
