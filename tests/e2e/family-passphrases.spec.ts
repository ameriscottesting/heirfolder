import { test, expect } from '../fixtures';
import { NO_SESSION } from '../support/constants';

/**
 * Settings → Family passphrases: the owner gives each person their own passphrase, so one can be
 * removed without changing anyone else's. Each test uses its own new profile, because removing a
 * passphrase re-locks the vault.
 */

test.use({ storageState: NO_SESSION });

const maria = { name: 'Maria', passphrase: 'maria-passphrase-789' };

test('the owner adds a passphrase for a person, and it opens the family view @smoke', async ({ freshProfile, familySettings, shell, loginPage }) => {
  await freshProfile.signIn('owner');
  await familySettings.goto();
  await expect(familySettings.names()).toHaveText(['Family']);

  await familySettings.add(maria.name, maria.passphrase);
  await expect(shell.flash).toHaveText('Added a family passphrase for Maria.');
  await expect(familySettings.names()).toHaveText(['Family', 'Maria']);

  await shell.lockButton.click();
  await loginPage.chooseProfile(freshProfile.name);
  await loginPage.unlock(maria.passphrase);
  await expect(shell.roleBadge).toHaveText('Family · read only');
});

test('the add form checks the name and both passphrases', async ({ freshProfile, familySettings }) => {
  await freshProfile.signIn('owner');
  await familySettings.goto();
  await expect(familySettings.addPassphrase).toBeHidden();
  await familySettings.add('family', 'short');
  await expect(familySettings.addError('name')).toHaveText('There is already a family passphrase with this name');
  await expect(familySettings.addError('passphrase')).toHaveText('Use at least 12 characters');
  await expect(familySettings.addPassphrase).toHaveAttribute('type', 'password');

  await familySettings.add('Maria', maria.passphrase, 'something-else-entirely');
  await expect(familySettings.addError('repeat')).toHaveText('The two passphrases don’t match');

  // The server catches a passphrase that already opens the vault.
  await familySettings.add('Maria', freshProfile.familyPassphrase);
  await expect(familySettings.addError('passphrase')).toContainText('already opens this vault');
  await expect(familySettings.names()).toHaveText(['Family']);
});

test('renaming and removing: the removed passphrase no longer opens the vault', async ({ freshProfile, familySettings, shell, loginPage }) => {
  await freshProfile.signIn('owner');
  await familySettings.goto();
  // The only family passphrase can't be removed.
  await expect(familySettings.item('Family').getByRole('button', { name: 'Remove…' })).toBeDisabled();

  await familySettings.add(maria.name, maria.passphrase);
  // Settings is drawn again once she's added; a rename form opened before that would vanish.
  await expect(shell.flash).toHaveText('Added a family passphrase for Maria.');
  await familySettings.rename('Family', 'Sister');
  await expect(shell.flash).toHaveText('Renamed to Sister.');

  const item = familySettings.item('Maria');
  await item.getByRole('button', { name: 'Remove…' }).click();
  await expect(item.getByRole('note')).toContainText('Maria’s passphrase will stop opening this vault.');
  await item.getByRole('button', { name: 'Cancel' }).click();
  await expect(familySettings.names()).toHaveText(['Sister', 'Maria']);

  await familySettings.remove('Maria');
  await expect(shell.flash).toHaveText('Removed the family passphrase for Maria.');
  await expect(familySettings.names()).toHaveText(['Sister']);

  await shell.lockButton.click();
  await loginPage.chooseProfile(freshProfile.name);
  await loginPage.unlock(maria.passphrase);
  await expect(loginPage.fieldError).toHaveText('Check the passphrase and try again');
  await loginPage.unlock(freshProfile.familyPassphrase);
  await expect(shell.roleBadge).toHaveText('Family · read only');
});
