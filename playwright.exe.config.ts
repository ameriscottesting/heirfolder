import { defineConfig, devices } from '@playwright/test';
import { EXE_PORT, EXE_URL } from './tests/exe/constants';

/**
 * Tests for the packaged single-file app (npm run build:exe), run against the real executable:
 *
 *   npm run build:exe && npm run test:exe
 *
 * Separate from the main suite because it needs the build, which takes a minute, and because the
 * executable starts with an empty data folder (no demo profile), as it would for a new user.
 * CI runs it on Windows in .github/workflows/release.yml.
 */
export default defineConfig({
  testDir: './tests/exe',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never', outputFolder: 'playwright-report-exe' }]] : [['list']],
  use: { baseURL: EXE_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure', ...devices['Desktop Chrome'] },
  webServer: {
    command: 'npx tsx tests/exe/run-exe.ts',
    url: `${EXE_URL}/api/health`,
    timeout: 60_000,
    reuseExistingServer: false,
    env: { PORT: String(EXE_PORT), KINFOLIO_NO_BROWSER: '1', KINFOLIO_RATES_URL: 'off' },
  },
});
