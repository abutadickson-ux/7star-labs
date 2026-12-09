import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@7star/contracts': resolve(__dirname, 'packages/contracts/src/index.ts'),
      '@7star/vault': resolve(__dirname, 'packages/vault/src/index.ts'),
      '@7star/db': resolve(__dirname, 'packages/db/src/index.ts'),
      '@7star/auth': resolve(__dirname, 'packages/auth/src/index.ts'),
      '@7star/payments': resolve(__dirname, 'packages/payments/src/index.ts'),
      '@7star/whatsapp-ai': resolve(__dirname, 'packages/whatsapp-ai/src/index.ts'),
      '@7star/ui': resolve(__dirname, 'packages/ui/src/index.ts'),
    },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
