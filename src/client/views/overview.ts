import { h } from '../dom.js';
import { formatMoney } from '../../shared/money.js';
import { CATEGORY_LABELS } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { countryLabel, pageHeader, reportingMoney } from './common.js';

export function renderOverview(ctx: Ctx): HTMLElement {
  const { summary, vault } = ctx;
  const cur = summary.reportingCurrency;
  const money = (m: number) => formatMoney(m, cur);
  const reviewItems = vault.assets.filter((a) => summary.needsReview.includes(a.id));

  const warnings: Node[] = [];
  if (summary.ratesStale) {
    warnings.push(h('div', { className: 'notice warning', 'data-testid': 'rates-stale' },
      h('strong', {}, 'Exchange rates are out of date. '),
      `Last updated ${summary.ratesAsOf}, so totals may be off. `,
      ctx.isOwner ? h('a', { href: '#/settings' }, 'Update rates') : null,
    ));
  }
  if (reviewItems.length) {
    warnings.push(h('div', { className: 'notice', 'data-testid': 'needs-review' },
      h('strong', {}, `${reviewItems.length} ${reviewItems.length === 1 ? 'item needs' : 'items need'} reviewing: `),
      reviewItems.map((a, i) => [i ? ', ' : '', h('a', { href: `#/assets/${a.id}` }, a.name)]),
      `. Not checked in over ${vault.settings.reviewIntervalDays} days.`,
    ));
  }

  return h('section', {},
    pageHeader('Overview', `All values in ${cur}, using exchange rates from ${summary.ratesAsOf}. Joint items count at your share.`),
    ...warnings,
    h('div', { className: 'stat-row' },
      h('div', { className: 'stat stat-hero', 'data-testid': 'net-worth' },
        h('p', { className: 'stat-label' }, 'Net worth'),
        h('p', { className: 'stat-value' }, money(summary.netWorthMinor)),
      ),
      h('div', { className: 'stat', 'data-testid': 'total-assets' },
        h('p', { className: 'stat-label' }, 'Assets'),
        h('p', { className: 'stat-value' }, money(summary.assetsMinor)),
      ),
      h('div', { className: 'stat', 'data-testid': 'total-liabilities' },
        h('p', { className: 'stat-label' }, 'Debts'),
        h('p', { className: 'stat-value' }, money(summary.liabilitiesMinor)),
      ),
      h('div', { className: 'stat', 'data-testid': 'payouts-on-death' },
        h('p', { className: 'stat-label' }, 'Life insurance payouts'),
        h('p', { className: 'stat-value' }, money(summary.payoutsOnDeathMinor)),
        h('p', { className: 'stat-note' }, 'Paid to beneficiaries; not in net worth'),
      ),
    ),
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, 'By country'),
        h('table', { className: 'table', 'aria-label': 'Totals by country' },
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Country'), h('th', { scope: 'col', className: 'num' }, 'Assets'),
            h('th', { scope: 'col', className: 'num' }, 'Debts'), h('th', { scope: 'col', className: 'num' }, 'Net'))),
          h('tbody', {}, summary.byCountry.map((c) =>
            h('tr', {},
              h('th', { scope: 'row' }, countryLabel(c.country)),
              h('td', { className: 'num' }, money(c.assetsMinor)),
              h('td', { className: 'num' }, money(c.liabilitiesMinor)),
              h('td', { className: 'num strong' }, money(c.assetsMinor - c.liabilitiesMinor)),
            ))),
        ),
      ),
      h('div', { className: 'panel' },
        h('h2', {}, 'By type'),
        summary.byCategory.length === 0
          ? h('p', { className: 'muted' }, 'Nothing recorded yet.')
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
