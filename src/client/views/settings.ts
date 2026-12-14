import { api, ApiError } from '../api.js';
import { buildForm, h, infoTip, showErrors } from '../dom.js';
import type { Currency, RateUpdateStatus } from '../../shared/types.js';
import { currencyName } from '../../shared/world.js';
import type { Ctx } from '../main.js';
import { CURRENCY_OPTIONS, pageHeader } from './common.js';
import { profilePanel } from './profile-settings.js';
import { syncPanel } from './sync-settings.js';
import { isChecklistHidden, setChecklistHidden } from './getting-started.js';
import { gettingStarted } from '../../shared/getting-started.js';

export function renderSettings(ctx: Ctx): HTMLElement {
  const { vault } = ctx;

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
      ...(i === 0 ? { info: 'How many units of each currency one US dollar buys. Kinfolio converts every amount through US dollars. Clear a box to drop a currency you no longer use.' } : {}),
    })),
    { name: 'asOf', label: 'Rates as of', type: 'date' },
  ], { ...vault.rates.usdTo, asOf: vault.rates.asOf }, 'Save rates', async (data, el) => {
    try {
      const usdTo: Record<string, string> = { USD: '1' };
      for (const c of rateCurrencies) {
        const value = String(data.get(c) ?? '').trim();
        if (value) usdTo[c] = value;
      }
      await api.saveRates({ asOf: String(data.get('asOf')), usdTo });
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
    { name: 'reportingCurrency', label: 'Show totals in', type: 'select', info: 'The currency for net worth and every total. Each item still keeps its own currency.', options: CURRENCY_OPTIONS },
    { name: 'reviewIntervalDays', label: 'Flag items not reviewed for (days)', type: 'number', step: '1', info: 'Items whose "Last reviewed on" date is older than this get a Review tag, so balances and contacts don\'t quietly go out of date.' },
    { name: 'rateMaxAgeDays', label: 'Flag exchange rates older than (days)', type: 'number', step: '1', info: 'When the saved rates are older than this, the overview warns that totals may be off.' },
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
        syncPanel(ctx),
        profilePanel(ctx),
      ),
    ),
  );
}
