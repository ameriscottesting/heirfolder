import { api, ApiError } from '../api.js';
import { buildForm, h, showErrors } from '../dom.js';
import { CURRENCIES, type Currency } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { pageHeader } from './common.js';

export function renderSettings(ctx: Ctx): HTMLElement {
  const { vault } = ctx;

  const ratesForm = buildForm('rates-form', [
    { name: 'GBP', label: 'GBP per 1 USD', hint: 'e.g. 0.79' },
    { name: 'COP', label: 'COP per 1 USD', hint: 'e.g. 4000' },
    { name: 'asOf', label: 'Rates as of', type: 'date' },
  ], { ...vault.rates.usdTo, asOf: vault.rates.asOf }, 'Save rates', async (data, el) => {
    try {
      await api.saveRates({
        asOf: String(data.get('asOf')),
        usdTo: { USD: '1', GBP: String(data.get('GBP')).trim(), COP: String(data.get('COP')).trim() },
      });
      ctx.go('#/settings', 'Exchange rates saved.');
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save.');
    }
  });

  const settingsForm = buildForm('settings-form', [
    { name: 'ownerName', label: 'Your name', required: true },
    { name: 'reportingCurrency', label: 'Show totals in', type: 'select', options: CURRENCIES.map((c) => ({ value: c, label: c })) },
    { name: 'reviewIntervalDays', label: 'Flag items not reviewed for (days)', type: 'number', step: '1' },
    { name: 'rateMaxAgeDays', label: 'Flag exchange rates older than (days)', type: 'number', step: '1' },
  ], { ...vault.settings }, 'Save settings', async (data, el) => {
    try {
      await api.saveSettings({
        ownerName: String(data.get('ownerName')).trim(),
        reportingCurrency: String(data.get('reportingCurrency')) as Currency,
        reviewIntervalDays: Number(data.get('reviewIntervalDays')),
        rateMaxAgeDays: Number(data.get('rateMaxAgeDays')),
      });
      ctx.go('#/settings', 'Settings saved.');
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save.');
    }
  });

  return h('section', {},
    pageHeader('Settings'),
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' }, h('h2', {}, 'Exchange rates'), ratesForm),
      h('div', { className: 'panel' }, h('h2', {}, 'Preferences'), settingsForm),
    ),
  );
}
