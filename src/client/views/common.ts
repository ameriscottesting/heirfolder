import { h } from '../dom.js';
import { ApiError } from '../api.js';
import { applyShare, convertMinor, formatMoney, MissingRateError } from '../../shared/money.js';
import type { Asset, Contact, Country, VaultData } from '../../shared/types.js';
import { COUNTRY_LIST, CURRENCY_LIST, countryFlag, countryName } from '../../shared/world.js';
import type { Ctx } from '../main.js';

export function countryLabel(code: Country): string {
  return `${countryFlag(code)} ${countryName(code)}`.trim();
}

/** The countries these records are in, A to Z by name. */
export function countriesUsed(records: readonly { country: Country }[]): Country[] {
  return [...new Set(records.map((r) => r.country))].sort((a, b) => countryName(a).localeCompare(countryName(b), 'en'));
}

/** Options for a country picker: every country, A to Z. */
export const COUNTRY_OPTIONS = COUNTRY_LIST.map((c) => ({ value: c.code, label: countryLabel(c.code) }));

/** Options for a currency picker: every currency, by code. */
export const CURRENCY_OPTIONS = [...CURRENCY_LIST]
  .sort((a, b) => a.code.localeCompare(b.code))
  .map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` }));

export function humanise(value: string): string {
  const s = value.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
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
  return formatMoney(amountMinor, vault.settings.reportingCurrency);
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
