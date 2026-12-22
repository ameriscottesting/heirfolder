import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { buildProfile } from '../data/factories';
import { AppShell, GettingStartedPanel, LoginPage, NewProfilePage } from '../pages';
import { EXE_DATA_DIR } from './constants';

/**
 * The packaged app, as a new user meets it: no profiles, so the first screen creates one.
 * These run in order against one executable with an empty data folder.
 */
test.describe.configure({ mode: 'serial' });

const me = buildProfile({ name: 'Sam Rivera' });

test('a new install opens on "Create your profile", with no demo profile', async ({ page, request }) => {
  expect(await (await request.get('/api/profiles')).json()).toEqual([]);
  const newProfile = new NewProfilePage(page);
  await page.goto('/');
  await expect(newProfile.heading).toHaveText('Create your profile');
  await expect(page.getByTestId('first-run-welcome')).toContainText('Welcome to HeirFolder');
  await expect(newProfile.cancelButton).toHaveCount(0);
  await expect(newProfile.name).toBeFocused();
});

test('the page, its styles and scripts are all served from inside the executable', async ({ request }) => {
  for (const [path, type] of [['/', 'text/html'], ['/styles.css', 'text/css'], ['/js/client/main.js', 'text/javascript']]) {
    const res = await request.get(path);
    expect(res.status(), path).toBe(200);
    expect(res.headers()['content-type'], path).toContain(type);
  }
  expect((await request.get('/js/client/nope.js')).status()).toBe(404);
  expect((await request.get('/%2e%2e/package.json')).status()).toBe(404);
});

test('creating the first profile opens it, and its vault is saved in the data folder @smoke', async ({ page }) => {
  await page.goto('/');
  await new NewProfilePage(page).create(me);
  const shell = new AppShell(page);
  await expect(shell.roleBadge).toHaveText('Owner');
  await expect(shell.profileName).toHaveText(me.name);
  await expect(new GettingStartedPanel(page).progressText).toHaveText('0 of 5 done');

  const files = readdirSync(resolve(EXE_DATA_DIR)).sort();
  expect(files).toEqual(['profiles.json', 'sam-rivera.kinfolio.json']);
  expect(existsSync(join(resolve(EXE_DATA_DIR), 'sam-rivera.kinfolio.json'))).toBe(true);
});

test('next time, the launch screen shows the new profile’s tile, and both passphrases work', async ({ page }) => {
  const login = new LoginPage(page);
  const shell = new AppShell(page);
  await login.goto(me.name);
  await login.unlock(me.familyPassphrase);
  await expect(shell.roleBadge).toHaveText('Family · read only');
  await shell.lockButton.click();
  await login.chooseProfile(me.name);
  await login.unlock(me.ownerPassphrase);
  await expect(shell.roleBadge).toHaveText('Owner');
});
