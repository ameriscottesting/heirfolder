import { defineConfig } from '@playwright/test';

/**
 * Tests for the Mac app (npm run build:mac), run for real: they open HeirFolder.dmg, install the
 * app in Applications, use it through macOS's accessibility tools and replace it with an update. So
 * they only run in CI, on Macs that are thrown away afterwards (.github/workflows/mac.yml).
 */
export default defineConfig({
  testDir: './tests/mac',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never', outputFolder: 'playwright-report-mac' }]] : [['list']],
});
