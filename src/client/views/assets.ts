import { api, ApiError } from '../api.js';
import { buildForm, emptyState, h, showErrors, type FieldSpec } from '../dom.js';
import { formatMoney, hasRate, minorToInput, numberStyleExample, parseAmount } from '../../shared/money.js';
import { localCurrency, minorDigits } from '../../shared/world.js';
import { isLiability } from '../../shared/summary.js';
import {
  ASSET_CATEGORIES,
  CATEGORY_LABELS,
  OWNERSHIP_TYPES,
  type Asset,
  type AssetCategory,
  type AssetInput,
  type Country,
} from '../../shared/types.js';
import type { Ctx } from '../main.js';
import {
  contactCard,
  countryOptions,
  numberStyle,
  homeCountry,
  currencyOptions,
  countriesUsed,
  countryLabel,
  deleteControl,
  humanise,
  linkButton,
  notFound,
  pageHeader,
  reportingMoney,
  shareInReporting,
} from './common.js';

export function renderAssetList(ctx: Ctx): HTMLElement {
  const { vault, summary } = ctx;
  const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
  const state = {
    country: params.get('country') ?? '',
    category: params.get('category') ?? '',
    search: '',
    showClosed: false,
  };

  const tbody = h('tbody');
  const count = h('p', { className: 'muted', role: 'status', 'data-testid': 'result-count' });

  const draw = () => {
    const term = state.search.trim().toLowerCase();
    const rows = vault.assets
      .filter((a) => state.showClosed || a.status === 'active')
      .filter((a) => !state.country || a.country === state.country)
      .filter((a) => !state.category || a.category === state.category)
      .filter((a) => !term || `${a.name} ${a.institution}`.toLowerCase().includes(term))
      .sort((a, b) => a.country.localeCompare(b.country) || a.name.localeCompare(b.name));
    tbody.replaceChildren(
      ...rows.map((a) =>
        h('tr', { className: a.status === 'closed' ? 'closed' : '' },
          h('th', { scope: 'row' },
            h('a', { href: `#/assets/${a.id}` }, a.name),
            summary.needsReview.includes(a.id)
              ? h('span', { className: 'tag warn', title: `Not reviewed in over ${vault.settings.reviewIntervalDays} days` }, 'Review')
              : null,
            a.status === 'closed' ? h('span', { className: 'tag' }, 'Closed') : null,
          ),
          h('td', { 'data-label': 'Type' }, CATEGORY_LABELS[a.category]),
          h('td', { 'data-label': 'Country' }, countryLabel(a.country)),
          h('td', { 'data-label': 'Institution' }, a.institution),
          h('td', { className: 'num', 'data-label': 'Value' }, formatMoney(a.valueMinor, a.currency, numberStyle(vault))),
          h('td', { className: `num ${isLiability(a.category) ? 'debt-text' : ''}`, 'data-label': `Your share (${vault.settings.reportingCurrency})` },
            `${isLiability(a.category) && shareInReporting(a, vault) !== null ? '−' : ''}${reportingMoney(shareInReporting(a, vault), vault)}`),
        ),
      ),
    );
    count.textContent = `${rows.length} ${rows.length === 1 ? 'item' : 'items'}`;
    if (rows.length === 0) {
      tbody.append(h('tr', {}, h('td', { colspan: 6, className: 'empty' },
        h('p', {}, 'Nothing matches these filters.'),
        h('p', { className: 'small' }, state.showClosed ? 'Try another country, type or search.' : 'Try another country, type or search, or tick "Show closed".'))));
    }
  };

  const select = (label: string, key: 'country' | 'category', options: { value: string; label: string }[]) =>
    h('label', { className: 'filter' }, label,
      h('select', { onchange: (e: Event) => { state[key] = (e.target as HTMLSelectElement).value; draw(); } },
        h('option', { value: '' }, 'All'),
        options.map((o) => h('option', { value: o.value, selected: state[key] === o.value }, o.label)),
      ));

  const header = pageHeader('Assets & debts', 'Everything you own or owe, in its own currency, with your share in the reporting currency.',
    ...(ctx.isOwner ? [linkButton('#/assets/import', 'Import from spreadsheet'), linkButton('#/assets/new', 'Add item', true)] : []));

  if (vault.assets.length === 0) {
    return h('section', {},
      header,
      ctx.isOwner
        ? emptyState('assets-empty', 'No assets or debts yet',
          'Start with the accounts your family would need first: a bank account, a pension or your home. '
          + 'If you already keep a list in a spreadsheet, import it instead of typing everything again.',
          linkButton('#/assets/new', 'Add your first item', true),
          linkButton('#/assets/import', 'Import from spreadsheet'))
        : emptyState('assets-empty', 'Nothing has been added yet',
          `${vault.settings.ownerName} has not recorded any assets or debts here yet.`),
    );
  }

  draw();
  return h('section', {},
    header,
    h('div', { className: 'filters' },
      h('label', { className: 'filter' }, 'Search',
        h('input', { type: 'search', placeholder: 'Name or institution', oninput: (e: Event) => { state.search = (e.target as HTMLInputElement).value; draw(); } })),
      select('Country', 'country', countriesUsed(vault.assets).map((c) => ({ value: c, label: countryLabel(c) }))),
      select('Type', 'category', ASSET_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] }))),
      h('label', { className: 'filter checkbox' },
        h('input', { type: 'checkbox', onchange: (e: Event) => { state.showClosed = (e.target as HTMLInputElement).checked; draw(); } }),
        'Show closed'),
    ),
    count,
    h('div', { className: 'table-wrap' },
      h('table', { className: 'table stack', 'aria-label': 'Assets and debts' },
        h('thead', {}, h('tr', {},
          h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Type'), h('th', { scope: 'col' }, 'Country'),
          h('th', { scope: 'col' }, 'Institution'), h('th', { scope: 'col', className: 'num' }, 'Value'),
          h('th', { scope: 'col', className: 'num' }, `Your share (${vault.settings.reportingCurrency})`),
        )),
        tbody,
      ),
    ),
  );
}

function detailRow(label: string, value: Node | string | null | undefined): Node | null {
  if (value === null || value === undefined || value === '') return null;
  return h('div', { className: 'dl-row' }, h('dt', {}, label), h('dd', {}, value));
}

export function renderAssetDetail(ctx: Ctx, id: string): HTMLElement {
  const { vault } = ctx;
  const asset = vault.assets.find((a) => a.id === id);
  if (!asset) return notFound(ctx, 'Item', '#/assets');
  const contacts = vault.contacts.filter((c) => asset.contactIds.includes(c.id));
  const documents = vault.documents.filter((d) => asset.documentIds.includes(d.id));
  const securedAgainst = vault.assets.find((a) => a.id === asset.securedAgainstId);
  const securedBy = vault.assets.filter((a) => a.securedAgainstId === asset.id);
  const share = asset.ownershipPercent === 100 ? 'Sole owner' : `${asset.ownershipPercent}% (${asset.ownership})`;

  return h('section', {},
    h('p', {}, h('a', { href: '#/assets' }, '← All assets & debts')),
    pageHeader(asset.name, `${CATEGORY_LABELS[asset.category]} · ${countryLabel(asset.country)} · ${asset.institution}`,
      ...(ctx.isOwner ? [linkButton(`#/assets/${asset.id}/edit`, 'Edit')] : [])),
    ctx.summary.needsReview.includes(asset.id)
      ? h('div', { className: 'notice' }, `Last reviewed ${asset.lastReviewedOn}. Check this is still accurate.`)
      : null,
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, 'Details'),
        h('dl', { className: 'dl' },
          detailRow(isLiability(asset.category) ? 'Amount owed' : 'Value',
            `${formatMoney(asset.valueMinor, asset.currency, numberStyle(vault))} (as of ${asset.valuedOn})`),
          detailRow(`Your share in ${vault.settings.reportingCurrency}`, reportingMoney(shareInReporting(asset, vault), vault)),
          detailRow('Ownership', share),
          detailRow('Co-owners', asset.coOwners),
          detailRow('Reference', asset.reference),
          detailRow('Address', asset.address),
          detailRow('Beneficiaries', asset.beneficiaries),
          detailRow('Secured against', securedAgainst ? h('a', { href: `#/assets/${securedAgainst.id}` }, securedAgainst.name) : null),
          detailRow('Debts secured on this', securedBy.length ? h('span', {}, securedBy.map((a, i) => [i ? ', ' : '', h('a', { href: `#/assets/${a.id}` }, a.name)])) : null),
          detailRow('Status', humanise(asset.status)),
          detailRow('Last reviewed', asset.lastReviewedOn),
          detailRow('Notes', asset.notes),
        ),
      ),
      h('div', {},
        h('div', { className: 'panel highlight' },
          h('h2', {}, 'How to claim'),
          asset.howToClaim
            ? h('p', { className: 'prewrap' }, asset.howToClaim)
            : h('p', { className: 'muted', 'data-testid': 'how-to-claim-empty' },
              ctx.isOwner
                ? 'No instructions yet. Edit this item to tell your family who to call and what they will need.'
                : 'No instructions have been written for this item yet.'),
        ),
        h('div', { className: 'panel' },
          h('h2', {}, 'Who to contact'),
          contacts.length
            ? h('div', { className: 'contact-grid' }, contacts.map(contactCard))
            : h('p', { className: 'muted' }, ctx.isOwner ? 'No contacts linked. Edit this item to link one from Contacts.' : 'No contacts linked.'),
        ),
        h('div', { className: 'panel' },
          h('h2', {}, 'Documents'),
          documents.length
            ? h('ul', { className: 'plain' }, documents.map((d) => h('li', {}, h('strong', {}, d.title), h('br'), h('span', { className: 'muted' }, d.location))))
            : h('p', { className: 'muted' }, ctx.isOwner ? 'No documents linked. Edit this item to link one from Documents.' : 'No documents linked.'),
        ),
      ),
    ),
    ctx.isOwner
      ? deleteControl('Delete this item', async () => {
        await api.deleteAsset(asset.id);
        ctx.go('#/assets', `Deleted "${asset.name}".`);
      })
      : null,
  );
}

const LIABILITIES = new Set<string>(['mortgage', 'loan', 'credit_card']);

export function renderAssetForm(ctx: Ctx, id?: string): HTMLElement {
  const { vault } = ctx;
  const today = ctx.session.today;
  const existing = id ? vault.assets.find((a) => a.id === id) : undefined;
  if (id && !existing) return notFound(ctx, 'Item', '#/assets');

  const defaults: Partial<Asset> = {
    category: 'bank_account', country: homeCountry(vault), currency: localCurrency(homeCountry(vault)) ?? vault.settings.reportingCurrency, ownership: 'sole', ownershipPercent: 100,
    valuedOn: today, lastReviewedOn: today, status: 'active', contactIds: [], documentIds: [],
  };
  const values: Record<string, unknown> = { ...defaults, ...existing };
  values.value = existing ? minorToInput(existing.valueMinor, existing.currency, numberStyle(vault)) : '';
  values.securedAgainstId = existing?.securedAgainstId ?? '';

  const fields: FieldSpec[] = [
    { name: 'name', label: 'Name', required: true, hint: 'Something your family will recognise, e.g. "Medellín apartment".' },
    { name: 'category', label: 'Type', type: 'select', required: true, options: ASSET_CATEGORIES.map((c) => ({ value: c, label: CATEGORY_LABELS[c] })) },
    { name: 'country', label: 'Country', type: 'select', required: true, filterable: true, options: countryOptions(vault) },
    { name: 'institution', label: 'Institution', hint: 'Bank, pension provider, insurer or registry.' },
    { name: 'currency', label: 'Currency', type: 'select', required: true, filterable: true, options: currencyOptions(vault) },
    { name: 'value', label: 'Current value', required: true, hint: `For debts, the amount still owed. For life insurance, the death benefit. e.g. ${numberStyleExample(numberStyle(vault), '250,000.00')}` },
    { name: 'valuedOn', label: 'Value checked on', type: 'date', required: true, info: 'The date of the statement or valuation the amount comes from, so your family knows how current it is.' },
    { name: 'ownership', label: 'Ownership', type: 'select', info: 'Joint, trust and company items count toward your net worth at your share only.', options: OWNERSHIP_TYPES.map((o) => ({ value: o, label: humanise(o) })) },
    { name: 'ownershipPercent', label: 'Your share (%)', type: 'number', step: '0.01', info: 'Between 0.01 and 100. A joint account held equally with one other person is 50.', showWhen: (d) => d.get('ownership') !== 'sole' },
    { name: 'coOwners', label: 'Co-owners', showWhen: (d) => d.get('ownership') !== 'sole' },
    { name: 'reference', label: 'Reference', hint: 'Last 4 digits of the account, policy or plan number. Never the full number.', info: 'Four digits are enough for a bank or insurer to find the account once your family proves who they are. A full number would be a risk if this vault were ever opened by someone else.' },
    { name: 'address', label: 'Address', showWhen: (d) => ['property', 'vehicle', 'business'].includes(String(d.get('category'))) },
    {
      name: 'securedAgainstId', label: 'Secured against', type: 'select',
      info: 'For a mortgage or secured loan: the property or item it is borrowed against. The family guide shows them together.',
      showWhen: (d) => LIABILITIES.has(String(d.get('category'))),
      options: [{ value: '', label: 'Nothing' }, ...vault.assets.filter((a) => !isLiability(a.category) && a.id !== id).map((a) => ({ value: a.id, label: a.name }))],
    },
    { name: 'beneficiaries', label: 'Beneficiaries', hint: 'Who is named to receive this, if anyone.' },
    { name: 'howToClaim', label: 'How to claim', type: 'textarea', hint: 'Write this for your family: who to call, what they need, what happens next.' },
    { name: 'contactIds', label: 'Contacts', type: 'multiselect', options: vault.contacts.map((c) => ({ value: c.id, label: `${c.name} (${c.organisation || humanise(c.role)})` })) },
    { name: 'documentIds', label: 'Documents', type: 'multiselect', options: vault.documents.map((d) => ({ value: d.id, label: d.title })) },
    { name: 'notes', label: 'Notes', type: 'textarea' },
    { name: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'closed', label: 'Closed' }] },
    { name: 'lastReviewedOn', label: 'Last reviewed on', type: 'date', required: true, info: 'When you last checked this item is still right. Items not reviewed for a while are flagged on the overview (see Settings).' },
  ];

  const form = buildForm('asset-form', fields, values, existing ? 'Save changes' : 'Add item', async (data, el) => {
    const currency = String(data.get('currency'));
    const valueMinor = parseAmount(String(data.get('value') ?? ''), currency, numberStyle(vault));
    if (valueMinor === null) {
      const digits = minorDigits(currency);
      return showErrors(el, 'Some fields need attention', {
        value: digits === 0 ? `Enter a whole amount like ${numberStyleExample(numberStyle(vault), '120,000')} (${currency} has no decimals)`
          : `Enter an amount like ${numberStyleExample(numberStyle(vault), `1,234.${'56'.padEnd(digits, '0')}`)}`,
      });
    }
    const ownership = String(data.get('ownership')) as Asset['ownership'];
    const category = String(data.get('category')) as AssetCategory;
    const input: AssetInput = {
      name: String(data.get('name') ?? '').trim(),
      category,
      country: String(data.get('country')) as Country,
      institution: String(data.get('institution') ?? '').trim(),
      currency: String(data.get('currency')) as Asset['currency'],
      valueMinor,
      valuedOn: String(data.get('valuedOn') ?? ''),
      ownership,
      ownershipPercent: ownership === 'sole' ? 100 : Number(data.get('ownershipPercent')),
      coOwners: ownership === 'sole' ? '' : String(data.get('coOwners') ?? '').trim(),
      reference: String(data.get('reference') ?? '').trim(),
      address: String(data.get('address') ?? '').trim(),
      beneficiaries: String(data.get('beneficiaries') ?? '').trim(),
      howToClaim: String(data.get('howToClaim') ?? '').trim(),
      contactIds: data.getAll('contactIds').map(String),
      documentIds: data.getAll('documentIds').map(String),
      securedAgainstId: LIABILITIES.has(category) && data.get('securedAgainstId') ? String(data.get('securedAgainstId')) : null,
      notes: String(data.get('notes') ?? '').trim(),
      status: String(data.get('status')) as Asset['status'],
      lastReviewedOn: String(data.get('lastReviewedOn') ?? ''),
    };
    try {
      const saved = await api.saveAsset(input, existing?.id);
      ctx.go(`#/assets/${saved.id}`, existing ? 'Changes saved.' : `Added "${saved.name}".`);
    } catch (err) {
      if (err instanceof ApiError) {
        const { valueMinor: valueError, ...rest } = err.fields;
        showErrors(el, err.message, valueError ? { ...rest, value: valueError } : rest);
      } else showErrors(el, 'Could not save. Is HeirFolder still running?');
    }
  }, [linkButton(existing ? `#/assets/${existing.id}` : '#/assets', 'Cancel')]);

  // Pick the local currency when the country changes, as most items are held in it.
  const currencySelect = form.querySelector<HTMLSelectElement>('[name="currency"]')!;
  // Under the currency: what to type for it, and a warning when totals can't include it yet.
  const currencyNote = h('p', { className: 'hint', 'data-testid': 'currency-note', 'aria-live': 'polite' });
  currencySelect.closest('.field')!.querySelector('.error')!.before(currencyNote);
  const describeCurrency = () => {
    const code = currencySelect.value;
    const digits = minorDigits(code);
    const style = numberStyle(vault);
    const typing = digits === 0 ? `${code} has no decimals: type whole amounts, e.g. ${numberStyleExample(style, '120,000')}.`
      : digits === 3 ? `${code} has three decimals, e.g. ${numberStyleExample(style, '1,234.500')}.` : '';
    const noRate = hasRate(vault.rates, code) ? ''
      : `There is no exchange rate for ${code} yet, so this item won't count in your totals until you add one in Settings.`;
    currencyNote.textContent = [typing, noRate].filter(Boolean).join(' ');
    currencyNote.className = noRate ? 'hint warning-text' : 'hint';
  };
  currencySelect.addEventListener('change', describeCurrency);
  describeCurrency();

  form.querySelector<HTMLSelectElement>('[name="country"]')!.addEventListener('change', (e) => {
    const local = localCurrency((e.target as HTMLSelectElement).value as Country);
    if (!local) return;
    // The local currency may be filtered out of the list right now: clear the filter first.
    const filter = currencySelect.parentElement!.querySelector<HTMLInputElement>('.select-filter');
    if (filter?.value) {
      filter.value = '';
      filter.dispatchEvent(new Event('input'));
    }
    currencySelect.value = local;
    describeCurrency();
  });

  return h('section', {},
    pageHeader(existing ? `Edit ${existing.name}` : 'Add an asset or debt'),
    h('div', { className: 'panel form-panel' }, form),
  );
}
