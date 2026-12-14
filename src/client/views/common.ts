import { h } from '../dom.js';
import { ApiError } from '../api.js';
import { applyShare, convertMinor, formatMoney, MissingRateError } from '../../shared/money.js';
import type { Asset, Contact, Country, NumberStyle, VaultData } from '../../shared/types.js';
import { COUNTRY_LIST, CURRENCY_LIST, countryFlag, countryName, currencyName } from '../../shared/world.js';
import type { Ctx } from '../main.js';

export function countryLabel(code: Country): string {
  return `${countryFlag(code)} ${countryName(code)}`.trim();
}

/** The countries these records are in, A to Z by name. */
export function countriesUsed(records: readonly { country: Country }[]): Country[] {
  return [...new Set(records.map((r) => r.country))].sort((a, b) => countryName(a).localeCompare(countryName(b), 'en'));
}

/**
 * The country most of the vault's items are in (the first one listed wins a tie), used as the
 * default for new records. An empty vault falls back to the US, as before.
 */
export function homeCountry(vault: VaultData): Country {
  const counts = new Map<Country, number>();
  for (const a of vault.assets) counts.set(a.country, (counts.get(a.country) ?? 0) + 1);
  let best: Country = 'US';
  let most = 0;
  for (const [country, n] of counts) if (n > most) [best, most] = [country, n];
  return best;
}

/** Countries this vault already uses anywhere: items, contacts or documents. */
export function vaultCountries(vault: VaultData): Country[] {
  return countriesUsed([...vault.assets, ...vault.contacts, ...vault.documents]);
}

/** Currencies this vault already uses: saved rates, items, and the totals currency. */
export function vaultCurrencies(vault: VaultData): string[] {
  return [...new Set([...Object.keys(vault.rates.usdTo), ...vault.assets.map((a) => a.currency), vault.settings.reportingCurrency])].sort();
}

/** Options for a country picker: the vault's own countries first, then every country, A to Z. */
export function countryOptions(vault: VaultData): { value: string; label: string; group?: string }[] {
  const used = vaultCountries(vault);
  if (!used.length) return COUNTRY_LIST.map((c) => ({ value: c.code, label: countryLabel(c.code) }));
  return [
    ...used.map((code) => ({ value: code, label: countryLabel(code), group: 'In this vault' })),
    ...COUNTRY_LIST.filter((c) => !used.includes(c.code)).map((c) => ({ value: c.code, label: countryLabel(c.code), group: 'All countries' })),
  ];
}

export function currencyLabel(code: string): string {
  return `${code} · ${currencyName(code)}`;
}

/** Options for a currency picker: the vault's own currencies first, then every currency, by code. */
export function currencyOptions(vault: VaultData): { value: string; label: string; group?: string }[] {
  const used = vaultCurrencies(vault);
  return [
    ...used.map((code) => ({ value: code, label: currencyLabel(code), group: 'In use' })),
    ...[...CURRENCY_LIST].sort((a, b) => a.code.localeCompare(b.code)).filter((c) => !used.includes(c.code))
      .map((c) => ({ value: c.code, label: currencyLabel(c.code), group: 'All currencies' })),
  ];
}

export function humanise(value: string): string {
  const s = value.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The vault's number style: 1,234.56 unless the owner chose another. */
export function numberStyle(vault: VaultData): NumberStyle {
  return vault.settings.numberStyle ?? 'dot';
}

/** An amount in its own currency, written in the vault's number style. */
export function money(amountMinor: number, currency: string, vault: VaultData): string {
  return formatMoney(amountMinor, currency, numberStyle(vault));
}

/** Your share of an item, converted to the reporting currency, or null when its currency has no rate yet. */
export function shareInReporting(asset: Asset, vault: VaultData): number | null {
  try {
    return convertMinor(applyShare(asset.valueMinor, asset.ownershipPercent), asset.currency, vault.settings.reportingCurrency, vault.rates);
  } catch (err) {
    if (err instanceof MissingRateError) return null;
    throw err;
  }
}

export function reportingMoney(amountMinor: number | null, vault: VaultData): string {
  if (amountMinor === null) return 'No exchange rate';
  return formatMoney(amountMinor, vault.settings.reportingCurrency, numberStyle(vault));
}

export function pageHeader(title: string, intro?: string, ...actions: Node[]): HTMLElement {
  return h('div', { className: 'page-header' },
    h('div', {}, h('h1', {}, title), intro ? h('p', { className: 'muted' }, intro) : null),
    actions.length ? h('div', { className: 'actions' }, ...actions) : null,
  );
}

export function linkButton(href: string, label: string, primary = false): HTMLAnchorElement {
  return h('a', { href, className: primary ? 'button primary' : 'button' }, label);
}

export function contactCard(contact: Contact): HTMLElement {
  return h('div', { className: 'contact-card' },
    h('p', { className: 'contact-name' }, contact.name),
    h('p', { className: 'muted' }, [humanise(contact.role), contact.organisation].filter(Boolean).join(' · ')),
    contact.phone ? h('p', {}, h('a', { href: `tel:${contact.phone.replace(/\s/g, '')}` }, contact.phone)) : null,
    contact.email ? h('p', {}, h('a', { href: `mailto:${contact.email}` }, contact.email)) : null,
    contact.languages ? h('p', { className: 'muted small' }, `Speaks: ${contact.languages}`) : null,
  );
}

/**
 * A two-step delete: the first click asks for confirmation inline (no browser dialog),
 * the second performs it. Errors such as "still linked" are shown in place.
 */
export function deleteControl(label: string, onConfirm: () => Promise<void>): HTMLElement {
  const wrapper = h('div', { className: 'delete-control' });
  const message = h('p', { className: 'error', role: 'alert' });
  const ask = h('button', { type: 'button', className: 'danger-outline' }, label);
  const confirm = h('div', { className: 'confirm', hidden: true },
    h('span', {}, 'Delete this permanently?'),
    h('button', {
      type: 'button',
      className: 'danger',
      onclick: async () => {
        try {
          await onConfirm();
        } catch (err) {
          message.textContent = err instanceof ApiError ? err.message : 'Could not delete';
          confirm.hidden = true;
          ask.hidden = false;
        }
      },
    }, 'Yes, delete'),
    h('button', { type: 'button', onclick: () => { confirm.hidden = true; ask.hidden = false; } }, 'Cancel'),
  );
  ask.addEventListener('click', () => {
    message.textContent = '';
    ask.hidden = true;
    confirm.hidden = false;
  });
  wrapper.append(ask, confirm, message);
  return wrapper;
}

export function notFound(ctx: Ctx, what: string, back: string): HTMLElement {
  return h('section', {}, h('h1', {}, `${what} not found`), h('a', { href: back }, 'Go back'));
}
