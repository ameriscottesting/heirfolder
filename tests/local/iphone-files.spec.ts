import { expect, test as base } from '@playwright/test';
import { buildProfile } from '../data/factories';
import { AppShell, GuidePage, ImportPage, NewProfilePage } from '../pages';

/**
 * Downloads and printing on the iPhone. Its web view ignores download links and window.print(), so
 * the page hands both to HeirFolder's native plugin (src/client/ios-files.ts). Here the page
 * runs in Chromium, with a stand-in for the native side that records what it's asked to do.
 *
 * The real share sheet and print panel are checked by the Appium tests (tests/mobile/specs/ios), but
 * those need a Mac, which GitHub often doesn't have free. These run every time.
 */

interface NativeCall {
  plugin: string;
  method: string;
  options?: { fileName?: string; text?: string };
}

/** Installed before the app starts: Capacitor's native side on an iPhone, as the page sees it. */
function pretendToBeAnIPhone(): void {
  const calls: unknown[] = [];
  Object.assign(window, {
    nativeCalls: calls,
    CapacitorCustomPlatform: { name: 'ios', plugins: {} },
    Capacitor: {
      PluginHeaders: [{ name: 'KinfolioFiles', methods: [{ name: 'share', rtype: 'promise' }, { name: 'print', rtype: 'promise' }] }],
      nativePromise: async (plugin: string, method: string, options?: unknown) => void calls.push({ plugin, method, options }),
    },
  });
}

const test = base.extend<{ nativeCalls: () => Promise<NativeCall[]> }>({
  nativeCalls: async ({ page }, use) => {
    await page.addInitScript(pretendToBeAnIPhone);
    await page.goto('/');
    await new NewProfilePage(page).create(buildProfile());
    await expect(new AppShell(page).roleBadge).toHaveText('Owner');
    await use(() => page.evaluate(() => (window as unknown as { nativeCalls: NativeCall[] }).nativeCalls));
  },
});

test('the spreadsheet template goes to the share sheet, with its name and contents', async ({ page, nativeCalls }) => {
  const downloads: string[] = [];
  page.on('download', (d) => downloads.push(d.suggestedFilename()));
  const importPage = new ImportPage(page);
  await importPage.goto();
  await importPage.templateLink.click();
  await expect.poll(nativeCalls).toHaveLength(1);
  const [call] = await nativeCalls();
  expect(call).toMatchObject({ plugin: 'KinfolioFiles', method: 'share', options: { fileName: 'heirfolder-assets-template.csv' } });
  expect(call.options!.text).toContain('Name');
  expect(downloads, 'the browser doesn\'t download it as well').toEqual([]);
});

test('printing the family guide goes to the print panel', async ({ page, nativeCalls }) => {
  const guide = new GuidePage(page);
  await guide.goto();
  await guide.printButton.click();
  await expect.poll(nativeCalls).toMatchObject([{ plugin: 'KinfolioFiles', method: 'print' }]);
});

test('printing the letter for the executor goes to the print panel too', async ({ page, nativeCalls }) => {
  await page.goto('/#/settings/letter');
  await page.getByRole('button', { name: 'Print this letter' }).click();
  await expect.poll(nativeCalls).toMatchObject([{ plugin: 'KinfolioFiles', method: 'print' }]);
});
