import { test, expect } from '../fixtures';
import { buildAsset, SEED, uid } from '../data/factories';

test.describe('Adding an asset', () => {
  test('a Colombian savings account, end to end @smoke', async ({ assetForm, assetDetail, assetList, ownerApi, shell, page }) => {
    const name = `Cuenta nómina ${uid()}`;
    await assetForm.gotoNew();
    await assetForm.fill({
      name,
      category: 'Savings',
      country: '🇨🇴 Colombia',
      institution: 'Banco Andino',
      value: '12,000,000',
      reference: 'ending 7788',
      howToClaim: 'Released after the sucesión.',
      contacts: ['Andrés Restrepo'],
    });
    // Picking Colombia switched the currency automatically.
    await expect(assetForm.field('currency')).toHaveValue('COP');
    await assetForm.submitAdd.click();

    await expect(shell.flash).toHaveText(`Added "${name}".`);
    await expect(assetDetail.heading).toHaveText(name);
    await expect(assetDetail.detail('Value')).toContainText('COP 12,000,000');
    await expect(assetDetail.detail('Your share in USD')).toHaveText('$3,000.00');
    await expect(assetDetail.contacts).toContainText('Andrés Restrepo');
    ownerApi.track('/api/assets', page.url().split('/').pop()!);

    await assetList.goto();
    await expect(assetList.row(name)).toContainText('Banco Andino');
  });

  test('shows inline errors and keeps what was typed', async ({ assetForm }) => {
    await assetForm.gotoNew();
    await assetForm.fill({ name: '', value: '4.500.000', institution: 'Kept Bank' });
    await assetForm.submitAdd.click();
    await expect(assetForm.errorFor('value')).toHaveText('Enter an amount like 1,234.56');
    await expect(assetForm.field('value')).toHaveAttribute('aria-invalid', 'true');
    await expect(assetForm.field('institution')).toHaveValue('Kept Bank');

    await assetForm.fill({ value: '4,500,000' });
    await assetForm.submitAdd.click();
    await expect(assetForm.errorSummary).toHaveText('Some fields need attention');
    await expect(assetForm.errorFor('name')).toHaveText('Name is required');
    await expect(assetForm.field('name')).toBeFocused();
  });

  test('server-side rules show up on the right field', async ({ assetForm }) => {
    await assetForm.gotoNew();
    await assetForm.fill({ name: `Leaky ${uid()}`, value: '10', reference: '4111 1111 1111 1111' });
    await assetForm.submitAdd.click();
    await expect(assetForm.errorFor('reference')).toHaveText('Store only the last 4 digits, not the full number');
  });

  test('joint ownership reveals the share and co-owner fields', async ({ assetForm }) => {
    await assetForm.gotoNew();
    await expect(assetForm.field('ownershipPercent')).toBeHidden();
    await expect(assetForm.field('coOwners')).toBeHidden();
    await assetForm.fill({ ownership: 'Joint' });
    await expect(assetForm.field('ownershipPercent')).toBeVisible();
    await expect(assetForm.field('coOwners')).toBeVisible();
  });

  test('a mortgage can be linked to the property it is secured on', async ({ assetForm, assetDetail, ownerApi, page }) => {
    const house = await ownerApi.createAsset(buildAsset({ category: 'property', name: `Cabin ${uid()}` }));
    await assetForm.gotoNew();
    await expect(assetForm.field('securedAgainst')).toBeHidden();
    await assetForm.fill({ name: `Cabin loan ${uid()}`, category: 'Mortgage', value: '50,000', securedAgainst: house.name });
    await assetForm.submitAdd.click();
    await expect(assetDetail.detail('Secured against')).toHaveText(house.name);
    ownerApi.track('/api/assets', page.url().split('/').pop()!);

    await assetDetail.detail('Secured against').getByRole('link').click();
    await expect(assetDetail.detail('Debts secured on this')).toContainText('Cabin loan');
  });
});

test.describe('Changing and deleting', () => {
  test('edit a value and see it reflected', async ({ ownerApi, assetDetail, assetForm, shell }) => {
    const asset = await ownerApi.createAsset(buildAsset({ currency: 'GBP', country: 'UK', valueMinor: 1_000_00 }));
    await assetDetail.goto(asset.id);
    await assetDetail.editLink.click();
    await expect(assetForm.field('value')).toHaveValue('1000.00');
    await assetForm.fill({ value: '1,580' });
    await assetForm.submitSave.click();
    await expect(shell.flash).toHaveText('Changes saved.');
    await expect(assetDetail.detail('Value')).toContainText('£1,580.00');
    await expect(assetDetail.detail('Your share in USD')).toHaveText('$2,000.00');
  });

  test('delete asks for confirmation and can be cancelled', async ({ ownerApi, assetDetail, assetList, shell }) => {
    const asset = await ownerApi.createAsset(buildAsset());
    await assetDetail.goto(asset.id);
    await assetDetail.deleteButton.click();
    await assetDetail.cancelDelete.click();
    await expect(assetDetail.heading).toHaveText(asset.name);

    await assetDetail.deleteButton.click();
    await assetDetail.confirmDelete.click();
    await expect(shell.flash).toHaveText(`Deleted "${asset.name}".`);
    await expect(assetList.row(asset.name)).toHaveCount(0);
  });

  test('a property with a mortgage explains why it cannot be deleted', async ({ assetDetail }) => {
    await assetDetail.goto(SEED.ukFlat);
    await assetDetail.deleteButton.click();
    await assetDetail.confirmDelete.click();
    await expect(assetDetail.deleteError).toHaveText(/Manchester flat mortgage is secured against this item/);
    await expect(assetDetail.heading).toHaveText('Manchester flat');
  });
});

test.describe('Finding things', () => {
  test('filter by country and search by institution', async ({ assetList }) => {
    await assetList.goto();
    await assetList.countryFilter.selectOption({ label: '🇨🇴 Colombia' });
    for (const country of await assetList.rows.locator('td:nth-child(3)').allTextContents()) {
      expect(country).toContain('Colombia');
    }
    await assetList.search.fill('banco andino');
    await expect(assetList.row('Cuenta de ahorros')).toBeVisible();
    await expect(assetList.row('Medellín apartment')).toHaveCount(0);
  });

  test('closed items are hidden until asked for', async ({ ownerApi, assetList }) => {
    const closed = await ownerApi.createAsset(buildAsset({ status: 'closed', name: `Old account ${uid()}` }));
    await assetList.goto();
    await assetList.search.fill(closed.name);
    await expect(assetList.rows).toHaveText([/^Nothing matches these filters\..*tick "Show closed"/]);
    await assetList.showClosed.check();
    await expect(assetList.row(closed.name)).toContainText('Closed');
    await expect(assetList.resultCount).toHaveText('1 item');
  });

  test('a debt is shown as a negative share', async ({ assetList }) => {
    await assetList.goto();
    await expect(assetList.row('Manchester flat mortgage')).toContainText('−$113,924.05');
  });
});

test.describe('Safety', () => {
  test('text typed into the vault is shown as text, never run as code', async ({ ownerApi, assetDetail, assetList, page }) => {
    const payload = `<img src=x onerror="window.__xss=1">${uid()}`;
    const asset = await ownerApi.createAsset(buildAsset({ name: payload, howToClaim: '<script>window.__xss=2</script>' }));
    await assetDetail.goto(asset.id);
    await expect(assetDetail.heading).toHaveText(payload);
    await expect(assetDetail.howToClaim).toContainText('<script>');
    await assetList.goto();
    await expect(assetList.row(payload)).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  });

  test('an unknown item shows a friendly not-found page', async ({ page, shell }) => {
    await page.goto('/#/assets/does-not-exist');
    await expect(shell.heading).toHaveText('Item not found');
  });
});

test.describe('Any country, any currency', () => {
  test('a Japanese account in yen: whole amounts, and a note until it has a rate', async ({ assetForm, assetDetail, ownerApi, shell, page }) => {
    const name = `Yokohama savings ${uid()}`;
    await assetForm.gotoNew();
    await assetForm.filterFor('country').fill('japan');
    await expect(assetForm.field('country').locator('option')).toHaveCount(2); // the chosen one stays, plus Japan
    await assetForm.field('country').selectOption({ label: '🇯🇵 Japan' });
    await expect(assetForm.field('currency')).toHaveValue('JPY');
    await expect(assetForm.currencyNote).toContainText('JPY has no decimals');
    await expect(assetForm.currencyNote).toContainText("won't count in your totals");

    await assetForm.fill({ name, category: 'Savings', institution: 'Hama Bank', value: '1,500.50' });
    await assetForm.submitAdd.click();
    await expect(assetForm.errorFor('value')).toHaveText('Enter a whole amount like 120,000 (JPY has no decimals)');

    await assetForm.fill({ value: '1,500,000' });
    await assetForm.submitAdd.click();
    await expect(shell.flash).toHaveText(`Added "${name}".`);
    ownerApi.track('/api/assets', page.url().split('/').pop()!);
    await expect(assetDetail.detail('Value')).toContainText('¥1,500,000');
    await expect(assetDetail.detail('Your share in USD')).toHaveText('No exchange rate');
  });

  test('a currency with three decimals keeps all three', async ({ assetForm, assetDetail, ownerApi, shell, page }) => {
    const name = `Kuwait deposit ${uid()}`;
    await assetForm.gotoNew();
    await assetForm.fill({ name, category: 'Savings', country: '🇰🇼 Kuwait', institution: 'Gulf Bank', value: '2,500.125' });
    await expect(assetForm.field('currency')).toHaveValue('KWD');
    await expect(assetForm.currencyNote).toContainText('three decimals');
    await assetForm.submitAdd.click();
    await expect(shell.flash).toHaveText(`Added "${name}".`);
    ownerApi.track('/api/assets', page.url().split('/').pop()!);
    await expect(assetDetail.detail('Value')).toContainText('KWD 2,500.125');
  });

  test("the vault's own countries and currencies are listed first", async ({ assetForm }) => {
    await assetForm.gotoNew();
    const groups = assetForm.field('country').locator('optgroup');
    await expect(groups).toHaveCount(2);
    await expect(groups.first()).toHaveAttribute('label', 'In this vault');
    await expect(groups.first().locator('option')).toHaveText(['🇨🇴 Colombia', '🇬🇧 United Kingdom', '🇺🇸 United States']);
    await expect(assetForm.field('currency').locator('optgroup').first().locator('option')).toHaveText(['COP · Colombian Peso', 'GBP · British Pound', 'USD · US Dollar']);
  });

  test('the filter ignores accents and case, and Enter picks the first match', async ({ assetForm }) => {
    await assetForm.gotoNew();
    await assetForm.filterFor('country').fill('COTE D');
    await expect(assetForm.field('country').locator('option', { hasText: 'Côte d’Ivoire' })).toHaveCount(1);
    await assetForm.filterFor('country').press('Enter');
    await expect(assetForm.field('country')).toHaveValue('CI');
    await expect(assetForm.field('currency')).toHaveValue('XOF');
    await expect(assetForm.field('country')).toBeFocused();
  });

  test('a new item defaults to the country most items are in', async ({ assetForm }) => {
    await assetForm.gotoNew();
    await expect(assetForm.field('country')).toHaveValue('US');
    await expect(assetForm.field('currency')).toHaveValue('USD');
  });
});
