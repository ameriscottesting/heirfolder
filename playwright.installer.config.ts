import { defineConfig } from '@playwright/test';

/**
 * Tests for the Windows installer (npm run build:exe && npm run build:installer), run for real:
 * they install HeirFolder for the current Windows user, update it and uninstall it. So they only
 * run in CI, on a computer that's thrown away afterwards (.github/workflows/release.yml).
 *
 * Separate from playwright.exe.config.ts because that one keeps a HeirFolder open throughout, and
 * the installer asks for HeirFolder to be closed.
 */
export default defineConfig({
  testDir: './tests/installer',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github'], ['html', { open: 'never', outputFolder: 'playwright-report-installer' }]] : [['list']],
});
