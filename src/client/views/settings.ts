import { api, ApiError } from '../api.js';
import { buildForm, h, showErrors } from '../dom.js';
import { CURRENCIES, type Currency, type RateUpdateStatus } from '../../shared/types.js';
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

  // Automatic rates: what happened last time, plus a button to try again now.
  const autoStatus = h('p', { 'data-testid': 'rates-auto-status', 'aria-live': 'polite' }, 'Checking automatic updates…');
  const refreshButton = h('button', { type: 'button' }, 'Update rates now');
  const autoPanel = h('div', { className: 'notice rate-auto', 'data-testid': 'rates-auto' }, autoStatus, refreshButton);
  const showStatus = (status: RateUpdateStatus | null) => {
    autoPanel.className = status?.state === 'failed' ? 'notice rate-auto warning' : 'notice rate-auto';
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
      h('div', { className: 'panel' }, h('h2', {}, 'Exchange rates'), autoPanel, ratesForm),
      h('div', { className: 'panel' }, h('h2', {}, 'Preferences'), settingsForm),
    ),
  );
}
