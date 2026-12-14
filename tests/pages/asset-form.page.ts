import { expect, type Locator, type Page } from '@playwright/test';

export interface AssetFormValues {
  name?: string;
  category?: string;
  country?: string;
  institution?: string;
  currency?: string;
  value?: string;
  ownership?: string;
  ownershipPercent?: string;
  coOwners?: string;
  reference?: string;
  securedAgainst?: string;
  beneficiaries?: string;
  howToClaim?: string;
  contacts?: string[];
  status?: string;
}

/** Field labels, kept in one place so a label change only needs one fix. */
const LABELS = {
  name: 'Name',
  category: 'Type',
  country: 'Country',
  institution: 'Institution',
  currency: 'Currency',
  value: 'Current value',
  ownership: 'Ownership',
  ownershipPercent: 'Your share (%)',
  coOwners: 'Co-owners',
  reference: 'Reference',
  securedAgainst: 'Secured against',
  beneficiaries: 'Beneficiaries',
  howToClaim: 'How to claim',
  contacts: 'Contacts',
  status: 'Status',
} as const;

export class AssetFormPage {
  readonly form: Locator;
  readonly submitAdd: Locator;
  readonly submitSave: Locator;
  readonly errorSummary: Locator;

  constructor(readonly page: Page) {
    this.form = page.locator('#asset-form');
    this.submitAdd = page.getByRole('button', { name: 'Add item' });
    this.submitSave = page.getByRole('button', { name: 'Save changes' });
    this.errorSummary = this.form.getByRole('alert');
  }

  async gotoNew(): Promise<void> {
    await this.page.goto('/#/assets/new');
    await expect(this.form).toBeVisible();
  }

  field(name: keyof typeof LABELS): Locator {
    return this.form.getByLabel(LABELS[name], { exact: true });
  }

  /** The "type to filter" box above a long list (country or currency). */
  filterFor(name: 'country' | 'currency'): Locator {
    return this.form.getByRole('searchbox', { name: `Filter ${LABELS[name].toLowerCase()} list` });
  }

  /** What to type for the chosen currency, and whether totals can include it yet. */
  get currencyNote(): Locator {
    return this.form.getByTestId('currency-note');
  }

  /** The inline error message under a field. */
  errorFor(name: keyof typeof LABELS): Locator {
    const formField: Record<string, string> = { securedAgainst: 'securedAgainstId', contacts: 'contactIds' };
    return this.form.locator(`[data-field="${formField[name] ?? name}"] .error`);
  }

  async fill(values: AssetFormValues): Promise<void> {
    // Selects first: changing the country auto-picks a currency, and ownership/type reveal extra fields.
    for (const key of ['category', 'country', 'currency', 'ownership', 'status', 'securedAgainst'] as const) {
      if (values[key] !== undefined) await this.field(key).selectOption({ label: values[key]! });
    }
    for (const key of ['name', 'institution', 'value', 'ownershipPercent', 'coOwners', 'reference', 'beneficiaries', 'howToClaim'] as const) {
      if (values[key] !== undefined) await this.field(key).fill(values[key]!);
    }
    if (values.contacts) {
      const options = this.field('contacts').locator('option');
      const values_ = await Promise.all(
        values.contacts.map(async (label) => options.filter({ hasText: label }).getAttribute('value')),
      );
      await this.field('contacts').selectOption(values_.filter((v): v is string => v !== null));
    }
  }
}
