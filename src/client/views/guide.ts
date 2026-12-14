import { api, ApiError } from '../api.js';
import { buildForm, emptyState, h, showErrors } from '../dom.js';
import { formatMoney } from '../../shared/money.js';
import { isLiability } from '../../shared/summary.js';
import { CATEGORY_LABELS, type GuideStepInput } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { contactCard, countriesUsed, countryLabel, deleteControl, linkButton, notFound, pageHeader } from './common.js';

/** The page your family sees first: what to do, in order, then everything country by country. */
export function renderGuide(ctx: Ctx): HTMLElement {
  const { vault } = ctx;
  const steps = [...vault.guideSteps].sort((a, b) => a.order - b.order);
  const active = vault.assets.filter((a) => a.status === 'active');

  return h('section', { className: 'guide' },
    pageHeader('Family guide',
      `What to do, and who to call, if something happens to ${vault.settings.ownerName}.`,
      h('button', { type: 'button', className: 'button', onclick: () => window.print() }, 'Print this guide'),
      ...(ctx.isOwner ? [linkButton('#/guide/import', 'Import steps'), linkButton('#/guide/new', 'Add step', true)] : [])),
    h('div', { className: 'panel highlight' },
      h('h2', {}, 'First steps'),
      steps.length === 0
        ? ctx.isOwner
          ? emptyState('steps-empty', 'No steps written yet',
            'These are the first things your family should do, in order: for example, get copies of the death certificate, then call your lawyer.',
            linkButton('#/guide/new', 'Write the first step', true),
            linkButton('#/guide/import', 'Import steps from a spreadsheet'))
          : emptyState('steps-empty', 'No steps written yet',
            'Look below for each item and who to call, or contact the people listed under Contacts.')
        : h('ol', { className: 'steps', 'aria-label': 'First steps' }, steps.map((s) => {
          const contact = vault.contacts.find((c) => c.id === s.contactId);
          return h('li', { className: 'step' },
            h('h3', {}, s.title),
            s.detail ? h('p', { className: 'prewrap' }, s.detail) : null,
            contact ? contactCard(contact) : null,
            ctx.isOwner ? h('a', { href: `#/guide/${s.id}/edit`, className: 'small no-print', 'aria-label': `Edit step: ${s.title}` }, 'Edit') : null,
          );
        })),
    ),
    active.length === 0
      ? h('div', { className: 'panel' },
        emptyState('guide-items-empty', 'No accounts or property listed yet',
          ctx.isOwner
            ? 'Each asset and debt you add appears here, country by country, with how to claim it and who to call.'
            : `${vault.settings.ownerName} has not listed any accounts or property here yet.`,
          ...(ctx.isOwner ? [linkButton('#/assets/new', 'Add an asset or debt')] : [])))
      : null,
    countriesUsed(active).map((country) => {
      const items = active.filter((a) => a.country === country);
      if (!items.length) return null;
      return h('div', { className: 'panel guide-country' },
        h('h2', {}, countryLabel(country)),
        items.map((a) => {
          const contacts = vault.contacts.filter((c) => a.contactIds.includes(c.id));
          const docs = vault.documents.filter((d) => a.documentIds.includes(d.id));
          return h('article', { className: 'guide-item', 'aria-labelledby': `g-${a.id}` },
            h('h3', { id: `g-${a.id}` }, h('a', { href: `#/assets/${a.id}` }, a.name)),
            h('p', { className: 'muted' },
              `${CATEGORY_LABELS[a.category]} · ${a.institution}${a.reference ? ` · ${a.reference}` : ''} · `,
              `${isLiability(a.category) ? 'Owed' : 'Worth'} about ${formatMoney(a.valueMinor, a.currency, vault.settings.numberStyle ?? 'dot')}`),
            a.beneficiaries ? h('p', {}, h('strong', {}, 'Beneficiaries: '), a.beneficiaries) : null,
            h('p', { className: 'prewrap' }, a.howToClaim || 'No instructions written yet.'),
            contacts.length ? h('p', { className: 'small' }, h('strong', {}, 'Call: '),
              contacts.map((c, i) => `${i ? '; ' : ''}${c.name}${c.phone ? ` (${c.phone})` : ''}`).join('')) : null,
            docs.length ? h('p', { className: 'small' }, h('strong', {}, 'Papers: '),
              docs.map((d, i) => `${i ? '; ' : ''}${d.title} — ${d.location}`).join('')) : null,
          );
        }),
      );
    }),
  );
}

export function renderStepForm(ctx: Ctx, id?: string): HTMLElement {
  const existing = id ? ctx.vault.guideSteps.find((s) => s.id === id) : undefined;
  if (id && !existing) return notFound(ctx, 'Step', '#/guide');
  const nextOrder = Math.max(0, ...ctx.vault.guideSteps.map((s) => s.order)) + 1;
  const form = buildForm('step-form', [
    { name: 'title', label: 'Step', required: true, hint: 'A short instruction, e.g. "Call the UK solicitor".' },
    { name: 'detail', label: 'Details', type: 'textarea' },
    { name: 'order', label: 'Position in the list', type: 'number', step: '1', info: 'Steps are shown from the lowest number to the highest. Use 1 for the step your family should do first.' },
    { name: 'contactId', label: 'Contact', type: 'select', options: [{ value: '', label: 'None' }, ...ctx.vault.contacts.map((c) => ({ value: c.id, label: c.name }))] },
  ], { order: nextOrder, ...existing, contactId: existing?.contactId ?? '' }, existing ? 'Save changes' : 'Add step', async (data, el) => {
    const input: GuideStepInput = {
      title: String(data.get('title') ?? '').trim(),
      detail: String(data.get('detail') ?? '').trim(),
      order: Number(data.get('order')),
      contactId: data.get('contactId') ? String(data.get('contactId')) : null,
    };
    try {
      await api.saveStep(input, existing?.id);
      ctx.go('#/guide', existing ? 'Changes saved.' : 'Step added.');
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save.');
    }
  }, [linkButton('#/guide', 'Cancel')]);

  return h('section', {},
    pageHeader(existing ? 'Edit step' : 'Add a step'),
    h('div', { className: 'panel form-panel' }, form),
    existing ? deleteControl('Delete this step', async () => {
      await api.deleteStep(existing.id);
      ctx.go('#/guide', 'Step deleted.');
    }) : null,
  );
}
