import { defineConfig, devices } from '@playwright/test';

/**
 * Personal-mode browser checks, run by `pnpm test:personal` against a fresh, isolated instance it
 * starts itself. No web server is started or reused here, no demo login, no stored session.
 */
const BASE_URL = process.env.WMA_E2E_BASE_URL;
if (!BASE_URL) throw new Error('run through pnpm test:personal (WMA_E2E_BASE_URL is not set)');

export default defineConfig({
  testDir: './e2e-personal',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  outputDir: process.env.WMA_E2E_EVIDENCE ? `${process.env.WMA_E2E_EVIDENCE}/pw-output` : undefined,
  use: {
    baseURL: BASE_URL,
    trace: 'off',
    screenshot: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
