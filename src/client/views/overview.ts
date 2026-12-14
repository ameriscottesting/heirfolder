import { emptyState, h, infoTip } from '../dom.js';
import { formatMoney } from '../../shared/money.js';
import { CATEGORY_LABELS } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { countryLabel, linkButton, pageHeader, reportingMoney } from './common.js';
import { gettingStartedPanel } from './getting-started.js';

export function renderOverview(ctx: Ctx): HTMLElement {
  const { summary, vault } = ctx;
  const cur = summary.reportingCurrency;
  const money = (m: number) => formatMoney(m, cur, vault.settings.numberStyle ?? 'dot');
  const reviewItems = vault.assets.filter((a) => summary.needsReview.includes(a.id));

  const warnings: Node[] = [];
  if (summary.ratesStale) {
    warnings.push(h('div', { className: 'notice warning', 'data-testid': 'rates-stale' },
      h('strong', {}, 'Exchange rates are out of date. '),
      `Last updated ${summary.ratesAsOf}, so totals may be off. `,
      ctx.isOwner ? h('a', { href: '#/settings' }, 'Update rates') : null,
    ));
  }
  const unconverted = vault.assets.filter((a) => summary.unconverted.includes(a.id));
  if (unconverted.length) {
    const list = summary.missingRates.join(', ');
    warnings.push(h('div', { className: 'notice warning', 'data-testid': 'missing-rates' },
      h('strong', {}, `No exchange rate for ${list}. `),
      `${unconverted.length} ${unconverted.length === 1 ? 'item is' : 'items are'} left out of the totals below: `,
      unconverted.map((a, i) => [i ? ', ' : '', h('a', { href: `#/assets/${a.id}` }, a.name)]),
      '. ',
      ctx.isOwner ? h('a', { href: '#/settings' }, 'Add rates') : null,
    ));
  }
  if (reviewItems.length) {
    warnings.push(h('div', { className: 'notice', 'data-testid': 'needs-review' },
      h('strong', {}, `${reviewItems.length} ${reviewItems.length === 1 ? 'item needs' : 'items need'} reviewing: `),
      reviewItems.map((a, i) => [i ? ', ' : '', h('a', { href: `#/assets/${a.id}` }, a.name)]),
      `. Not checked in over ${vault.settings.reviewIntervalDays} days.`,
    ));
  }

  const stat = (testId: string, label: string, value: number, tip: string, extra: string | null = null, hero = false) =>
    h('div', { className: hero ? 'stat stat-hero' : 'stat', 'data-testid': testId },
      h('p', { className: 'stat-label' }, label, infoTip(label, tip)),
      h('p', { className: 'stat-value' }, money(value)),
      extra ? h('p', { className: 'stat-note' }, extra) : null,
    );

  return h('section', {},
    pageHeader('Overview', `All values in ${cur}, using exchange rates from ${summary.ratesAsOf}. Joint items count at your share.`),
    ctx.isOwner ? gettingStartedPanel(ctx) : null,
    ...warnings,
    h('div', { className: 'stat-row' },
      stat('net-worth', 'Net worth', summary.netWorthMinor,
        'What you own minus what you owe, at your share of joint items. Life insurance is not included.', null, true),
      stat('total-assets', 'Assets', summary.assetsMinor,
        'Everything you own that is still active, converted to one currency at the saved exchange rates.'),
      stat('total-liabilities', 'Debts', summary.liabilitiesMinor,
        'Mortgages, loans and credit cards: the amount still owed, at your share.'),
      stat('payouts-on-death', 'Life insurance payouts', summary.payoutsOnDeathMinor,
        'Paid to your beneficiaries when you die. It is money your family receives, not something you own today, so it is kept out of net worth.',
        'Paid to beneficiaries; not in net worth'),
    ),
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, 'By country'),
        h('table', { className: 'table stack', 'aria-label': 'Totals by country' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Country'), h('th', { scope: 'col', className: 'num' }, 'Assets'),
            h('th', { scope: 'col', className: 'num' }, 'Debts'), h('th', { scope: 'col', className: 'num' }, 'Net'))),
          h('tbody', {}, summary.byCountry.map((c) =>
            h('tr', {},
              h('th', { scope: 'row' }, countryLabel(c.country)),
              h('td', { className: 'num', 'data-label': 'Assets' }, money(c.assetsMinor)),
              h('td', { className: 'num', 'data-label': 'Debts' }, money(c.liabilitiesMinor)),
              h('td', { className: 'num strong', 'data-label': 'Net' }, money(c.assetsMinor - c.liabilitiesMinor)),
            ))),
        ),
      ),
      h('div', { className: 'panel' },
        h('h2', {}, 'By type'),
        summary.byCategory.length === 0
          ? emptyState('by-type-empty', 'Nothing recorded yet',
            ctx.isOwner
              ? 'Add your bank accounts, pensions, property and debts to see how your money is split.'
              : 'Nothing has been added yet.',
            ...(ctx.isOwner ? [linkButton('#/assets/new', 'Add an asset or debt', true)] : []))
          : h('ul', { className: 'bars', 'aria-label': 'Totals by type' },
            (() => {
              const max = Math.max(...summary.byCategory.map((c) => c.totalMinor), 1);
              return summary.byCategory.map((c) =>
                h('li', {},
                  h('span', { className: 'bar-label' }, CATEGORY_LABELS[c.category]),
                  h('span', { className: 'bar-track', 'aria-hidden': 'true' },
                    h('span', { className: `bar-fill ${['mortgage', 'loan', 'credit_card'].includes(c.category) ? 'debt' : ''}`, style: `width:${Math.max(2, (c.totalMinor / max) * 100)}%` })),
                  h('span', { className: 'bar-value' }, reportingMoney(c.totalMinor, vault)),
                ));
            })(),
          ),
      ),
    ),
  );
}
