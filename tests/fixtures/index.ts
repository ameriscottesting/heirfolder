import { expect, test as base, request as playwrightRequest } from '@playwright/test';
import { KinfolioApi } from '../support/api-client';
import { BASE_URL, STORAGE_STATE } from '../support/constants';
import { TempProfiles } from '../support/temp-profiles';
import { AppShell, FamilySettingsPage, GettingStartedPanel, ProfileSettingsPage, AssetDetailPage, AssetFormPage, AssetListPage, GuidePage, ImportPage, LoginPage, NewProfilePage, OverviewPage, SettingsPage } from '../pages';

/** A brand-new, empty profile, created for one test. */
export interface FreshProfile {
  id: string;
  name: string;
  ownerPassphrase: string;
  familyPassphrase: string;
  /** Sign this browser in to the profile (replacing any other session in it). */
  signIn: (role: 'owner' | 'family') => Promise<void>;
}

interface Fixtures {
  /** Creates profiles and deletes them, vault and all, after the test. */
  tempProfiles: TempProfiles;
  /**
   * A new empty profile, for tests about what a first-time user sees. The test must start
   * signed out (`test.use({ storageState: NO_SESSION })`): signing this browser in to another
   * profile ends the session it had, and the saved owner session is shared by every test.
   */
  freshProfile: FreshProfile;
  checklist: GettingStartedPanel;
  profileSettings: ProfileSettingsPage;
  familySettings: FamilySettingsPage;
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
  tempProfiles: async ({}, use) => {
    const profiles = new TempProfiles();
    await use(profiles);
    await profiles.cleanup();
  },
  freshProfile: async ({ page, tempProfiles }, use) => {
    const input = await tempProfiles.create();
    const { id } = input;
    // page.request shares the browser's cookies, so this signs the page in too.
    const signIn = async (role: 'owner' | 'family') => {
      const passphrase = role === 'owner' ? input.ownerPassphrase : input.familyPassphrase;
      const session = await page.request.post('/api/session', { data: { profileId: id, passphrase } });
      expect(session.status(), await session.text()).toBe(200);
    };
    await use({ ...input, signIn });
  },
  checklist: async ({ page }, use) => use(new GettingStartedPanel(page)),
  profileSettings: async ({ page }, use) => use(new ProfileSettingsPage(page)),
  familySettings: async ({ page }, use) => use(new FamilySettingsPage(page)),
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
