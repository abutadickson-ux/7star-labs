import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@7star/contracts': path.resolve(__dirname, 'packages/contracts/src/index.ts'),
      '@resvg/resvg-wasm/index_bg.wasm': path.resolve(__dirname, 'tests/helpers/resvgWasmShim.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    testTimeout: 15000,
  },
});
