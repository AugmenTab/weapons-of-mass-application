import { defineConfig, devices } from '@playwright/test';

/**
 * The scripted walkthrough, run by `pnpm personal:demo` against a disposable instance it starts
 * itself. No web server is started or reused here, no demo login, no stored session.
 */
const BASE_URL = process.env.WMA_E2E_BASE_URL;
if (!BASE_URL) throw new Error('run through pnpm personal:demo (WMA_E2E_BASE_URL is not set)');

export default defineConfig({
  testDir: './e2e-demo',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: process.env.WMA_DEMO_OUT ? `${process.env.WMA_DEMO_OUT}/pw-output` : undefined,
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    screenshot: 'off',
    acceptDownloads: true,
    actionTimeout: 15_000,
    navigationTimeout: 15_000,
    viewport: { width: 1280, height: 900 },
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 900 } },
    },
  ],
});
