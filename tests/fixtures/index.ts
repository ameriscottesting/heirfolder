import { test as base, request as playwrightRequest } from '@playwright/test';
import { KinfolioApi } from '../support/api-client';
import { BASE_URL, STORAGE_STATE } from '../support/constants';
import { AppShell, AssetDetailPage, AssetFormPage, AssetListPage, GuidePage, ImportPage, LoginPage, NewProfilePage, OverviewPage, SettingsPage } from '../pages';

interface Fixtures {
  /** Owner-level API client for fast test setup. Anything it creates is deleted after the test. */
  ownerApi: KinfolioApi;
  shell: AppShell;
  loginPage: LoginPage;
  newProfile: NewProfilePage;
  overview: OverviewPage;
  assetList: AssetListPage;
  assetForm: AssetFormPage;
  assetDetail: AssetDetailPage;
  guide: GuidePage;
  importPage: ImportPage;
  settings: SettingsPage;
}

export const test = base.extend<Fixtures>({
  ownerApi: async ({}, use) => {
    const context = await playwrightRequest.newContext({ baseURL: BASE_URL, storageState: STORAGE_STATE.owner });
    const api = new KinfolioApi(context);
    await use(api);
    await api.cleanup();
    await context.dispose();
  },
  shell: async ({ page }, use) => use(new AppShell(page)),
  loginPage: async ({ page }, use) => use(new LoginPage(page)),
  newProfile: async ({ page }, use) => use(new NewProfilePage(page)),
  overview: async ({ page }, use) => use(new OverviewPage(page)),
  assetList: async ({ page }, use) => use(new AssetListPage(page)),
  assetForm: async ({ page }, use) => use(new AssetFormPage(page)),
  assetDetail: async ({ page }, use) => use(new AssetDetailPage(page)),
  guide: async ({ page }, use) => use(new GuidePage(page)),
  importPage: async ({ page }, use) => use(new ImportPage(page)),
  settings: async ({ page }, use) => use(new SettingsPage(page)),
});

export { expect } from '@playwright/test';
