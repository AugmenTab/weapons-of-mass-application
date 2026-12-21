import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./test/network-guard.ts'],
    // The legacy suites run as an explicitly opted-in legacy process; Record-mode tests override.
    env: { WMA_MODE: 'legacy', WMA_HOME: '', WMA_STOP: '' },
    fileParallelism: false,
    testTimeout: 20000,
    hookTimeout: 20000,
  },
});
