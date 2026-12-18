import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { defineConfig } from 'prisma/config';

// Prisma config disables the CLI's implicit .env loading. Keep local commands
// convenient while allowing CI/Compose to inject environment variables.
if (existsSync('.env')) {
  loadEnvFile();
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'node prisma/seed.mjs',
  },
});
