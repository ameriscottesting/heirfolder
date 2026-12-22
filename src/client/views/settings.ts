import { api, ApiError } from '../api.js';
import { buildForm, h, infoTip, showErrors } from '../dom.js';
import { NUMBER_STYLES, type Currency, type NumberStyle, type RateUpdateStatus } from '../../shared/types.js';
import { CURRENCY_LIST, currencyName } from '../../shared/world.js';
import { hasRate, numberStyleExample } from '../../shared/money.js';
import type { Ctx } from '../main.js';
import { currencyLabel, pageHeader, vaultCurrencies } from './common.js';
import { profilePanel } from './profile-settings.js';
import { syncPanel } from './sync-settings.js';
import { familyPanel } from './family-settings.js';
import { isChecklistHidden, setChecklistHidden } from './getting-started.js';
import { gettingStarted } from '../../shared/getting-started.js';

export function renderSettings(ctx: Ctx): HTMLElement {
  const { vault } = ctx;
  // Rates are stored with a dot. Someone who writes 1.234,56 may well type 0,92: read it as 0.92.
  const asRate = (typed: string) => {
    const t = typed.trim();
    return vault.settings.numberStyle && vault.settings.numberStyle !== 'dot' && /^\d+,\d+$/.test(t) ? t.replace(',', '.') : t;
  };

  // A rate for every currency that is saved, used by an item, or used for totals. USD is always 1.
  const rateCurrencies = [...new Set([
    ...Object.keys(vault.rates.usdTo),
    ...vault.assets.map((a) => a.currency),
    vault.settings.reportingCurrency,
  ])].filter((c) => c !== 'USD').sort();
  const ratesForm = buildForm('rates-form', [
    ...rateCurrencies.map((c, i) => ({
      name: c,
      label: `${c} per 1 USD`,
      hint: vault.rates.usdTo[c] ? currencyName(c) : `${currencyName(c)}: no rate yet, so items in ${c} are left out of totals`,
      ...(i === 0 ? { info: 'How many units of each currency one US dollar buys. HeirFolder converts every amount through US dollars. Clear a box to drop a currency you no longer use.' } : {}),
    })),
    {
      name: 'addCurrency', label: 'Add a currency', type: 'select', filterable: true,
      info: 'Add a rate before you switch totals to a new currency, or before adding items in it.',
      options: [
        { value: '', label: 'Choose a currency…' },
        ...CURRENCY_LIST.filter((c) => c.code !== 'USD' && !rateCurrencies.includes(c.code))
          .sort((a, b) => a.code.localeCompare(b.code))
          .map((c) => ({ value: c.code, label: currencyLabel(c.code) })),
      ],
    },
    { name: 'addRate', label: 'Its rate per 1 USD', hint: 'e.g. 0.92 for euros', showWhen: (d) => String(d.get('addCurrency') ?? '') !== '' },
    { name: 'asOf', label: 'Rates as of', type: 'date' },
  ], { ...vault.rates.usdTo, asOf: vault.rates.asOf, addCurrency: '' }, 'Save rates', async (data, el) => {
    const added = String(data.get('addCurrency') ?? '');
    const usdTo: Record<string, string> = { USD: '1' };
    for (const c of rateCurrencies) {
      const value = asRate(String(data.get(c) ?? ''));
      if (value) usdTo[c] = value;
    }
    if (added) {
      const rate = asRate(String(data.get('addRate') ?? ''));
      if (!rate) return showErrors(el, 'Some fields need attention', { addRate: `Enter how many ${added} one US dollar buys` });
      usdTo[added] = rate;
    }
    try {
      await api.saveRates({ asOf: String(data.get('asOf')), usdTo });
      ctx.go('#/settings', 'Exchange rates saved.');
    } catch (err) {
      if (err instanceof ApiError) {
        const { [added]: addedError, ...rest } = err.fields;
        showErrors(el, err.message, added && addedError ? { ...rest, addRate: addedError } : err.fields);
      } else showErrors(el, 'Could not save.');
    }
  });

  // Automatic rates: what happened last time, plus a button to try again now.
  const autoStatus = h('p', { 'data-testid': 'rates-auto-status', 'aria-live': 'polite' }, 'Checking automatic updates…');
  const refreshButton = h('button', { type: 'button' }, 'Update rates now');
  const autoPanel = h('div', { className: 'notice rate-auto', 'data-testid': 'rates-auto' }, autoStatus, refreshButton);
  const showStatus = (status: RateUpdateStatus | null) => {
    autoPanel.className = status?.state === 'failed' || status?.missing?.length ? 'notice rate-auto warning' : 'notice rate-auto';
    autoStatus.textContent = status ? status.message : 'Automatic exchange rates are not available.';
    refreshButton.hidden = !status || status.state === 'off';
  };
  api.rateStatus().then(showStatus, () => showStatus(null));
  refreshButton.addEventListener('click', async () => {
    refreshButton.disabled = true;
    refreshButton.textContent = 'Updating…';
    try {
      const { status } = await api.refreshRates();
      const flash = { updated: 'Exchange rates updated.', current: 'Exchange rates are already up to date.' }[
        status.state as 'updated' | 'current'
      ] ?? "Couldn't update exchange rates.";
      ctx.go('#/settings', flash);
    } catch {
      autoStatus.textContent = "Couldn't update exchange rates.";
      refreshButton.disabled = false;
      refreshButton.textContent = 'Update rates now';
    }
  });

  const settingsForm = buildForm('settings-form', [
    { name: 'ownerName', label: 'Your name', required: true },
    { name: 'reportingCurrency', label: 'Show totals in', type: 'select', 
      info: 'The currency for net worth and every total. Each item still keeps its own currency. Only currencies with an exchange rate are listed: add one above to show totals in it.',
      options: vaultCurrencies(vault).filter((c) => hasRate(vault.rates, c) || c === vault.settings.reportingCurrency)
        .map((c) => ({ value: c, label: currencyLabel(c) })) },
    {
      name: 'numberStyle', label: 'Write amounts as', type: 'select',
      info: 'How amounts are shown, typed and read from spreadsheets. Exchange rates are always written with a dot, e.g. 0.92.',
      options: NUMBER_STYLES.map((style) => ({ value: style, label: numberStyleExample(style) })),
    },
    { name: 'reviewIntervalDays', label: 'Flag items not reviewed for (days)', type: 'number', step: '1', info: 'Items whose "Last reviewed on" date is older than this get a Review tag, so balances and contacts don\'t quietly go out of date.' },
    { name: 'rateMaxAgeDays', label: 'Flag exchange rates older than (days)', type: 'number', step: '1', info: 'When the saved rates are older than this, the overview warns that totals may be off.' },
  ], { numberStyle: 'dot', ...vault.settings }, 'Save settings', async (data, el) => {
    try {
      await api.saveSettings({
        ownerName: String(data.get('ownerName')).trim(),
        reportingCurrency: String(data.get('reportingCurrency')) as Currency,
        numberStyle: String(data.get('numberStyle')) as NumberStyle,
        reviewIntervalDays: Number(data.get('reviewIntervalDays')),
        rateMaxAgeDays: Number(data.get('rateMaxAgeDays')),
      });
      ctx.go('#/settings', 'Settings saved.');
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save.');
    }
  });

  const profileId = ctx.session.profile.id;
  const checklistHidden = !gettingStarted(vault).complete && isChecklistHidden(profileId);

  return h('section', {},
    pageHeader('Settings'),
    checklistHidden
      ? h('div', { className: 'notice', 'data-testid': 'checklist-hidden' },
        'The getting-started checklist is hidden. ',
        h('button', {
          type: 'button',
          className: 'link-button',
          onclick: () => {
            setChecklistHidden(profileId, false);
            ctx.go('#/overview');
          },
        }, 'Show it on the overview again'))
      : null,
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, 'Exchange rates ',
          infoTip('exchange rates', 'Used to add up items held in different currencies. They are fetched automatically when you sign in, and you can also type them in.')),
        autoPanel, ratesForm),
      h('div', {},
        h('div', { className: 'panel' }, h('h2', {}, 'Preferences'), settingsForm),
        familyPanel(ctx),
        syncPanel(ctx),
        profilePanel(ctx),
      ),
    ),
  );
}
