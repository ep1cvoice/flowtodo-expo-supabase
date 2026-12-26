import { defineConfig, devices } from '@playwright/test';

const baseURL = 'http://localhost:4173';
const isCI = !!process.env.CI;

export default defineConfig({
  testDir: 'e2e',
  // Not `*.spec.ts` / `*-test.ts`: Jest would pick those up as unit tests.
  testMatch: '**/*.e2e.ts',
  timeout: 60_000,
  expect: { timeout: 15_000 },
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: isCI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    ...devices['Desktop Chrome'],
    baseURL,
    trace: 'retain-on-failure',
    launchOptions: {
      // The browser can reach nothing but this machine, so a test can never touch the hosted
      // Supabase project, whatever the build was pointed at.
      args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1'],
    },
  },
  webServer: {
    command: 'node e2e/serve.mjs',
    url: baseURL,
    reuseExistingServer: !isCI,
  },
});
