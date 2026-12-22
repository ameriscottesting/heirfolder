import { api, ApiError } from '../api.js';
import { buildForm, emptyState, h, showErrors } from '../dom.js';
import {
  CONTACT_ROLES,
  DOCUMENT_TYPES,
  type ContactInput,
  type Country,
  type DocumentInput,
} from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { contactCard, countryOptions, homeCountry, countriesUsed, countryLabel, deleteControl, humanise, linkButton, notFound, pageHeader } from './common.js';

const text = (data: FormData, key: string) => String(data.get(key) ?? '').trim();

function handleSaveError(el: HTMLFormElement, err: unknown): void {
  if (err instanceof ApiError) showErrors(el, err.message, err.fields);
  else showErrors(el, 'Could not save. Is HeirFolder still running?');
}

export function renderContacts(ctx: Ctx): HTMLElement {
  const { vault } = ctx;
  return h('section', {},
    pageHeader('Contacts', 'Lawyers, accountants, banks and anyone else your family should call.',
      ...(ctx.isOwner ? [linkButton('#/contacts/import', 'Import from spreadsheet'), linkButton('#/contacts/new', 'Add contact', true)] : [])),
    vault.contacts.length === 0
      ? ctx.isOwner
        ? emptyState('contacts-empty', 'No contacts yet',
          'Add the people your family should call: a lawyer or notary in each country, your accountant, your bank. '
          + 'You can then link them to the items they handle.',
          linkButton('#/contacts/new', 'Add your first contact', true),
          linkButton('#/contacts/import', 'Import from spreadsheet'))
        : emptyState('contacts-empty', 'No contacts yet', `${vault.settings.ownerName} has not added any contacts here yet.`)
      : null,
    countriesUsed(vault.contacts).map((country) => {
      const list = vault.contacts.filter((c) => c.country === country);
      if (!list.length) return null;
      return h('div', { className: 'group' },
        h('h2', {}, countryLabel(country)),
        h('ul', { className: 'card-list', 'aria-label': `Contacts in ${countryLabel(country)}` },
          list.map((c) => {
            const linked = vault.assets.filter((a) => a.contactIds.includes(c.id));
            return h('li', { className: 'card' },
              contactCard(c),
              c.notes ? h('p', { className: 'prewrap small' }, c.notes) : null,
              linked.length
                ? h('p', { className: 'small' }, 'Handles: ', linked.map((a, i) => [i ? ', ' : '', h('a', { href: `#/assets/${a.id}` }, a.name)]))
                : null,
              ctx.isOwner ? h('div', { className: 'card-actions' }, linkButton(`#/contacts/${c.id}/edit`, `Edit ${c.name}`)) : null,
            );
          }),
        ),
      );
    }),
  );
}

export function renderContactForm(ctx: Ctx, id?: string): HTMLElement {
  const existing = id ? ctx.vault.contacts.find((c) => c.id === id) : undefined;
  if (id && !existing) return notFound(ctx, 'Contact', '#/contacts');
  const form = buildForm('contact-form', [
    { name: 'name', label: 'Name', required: true },
    { name: 'role', label: 'Role', type: 'select', options: CONTACT_ROLES.map((r) => ({ value: r, label: humanise(r) })) },
    { name: 'organisation', label: 'Organisation' },
    { name: 'country', label: 'Country', type: 'select', options: countryOptions(ctx.vault), filterable: true },
    { name: 'phone', label: 'Phone', type: 'tel', hint: 'Include the country code, e.g. +44 or +57.', info: 'Your family may be calling from another country, so the number has to work from abroad. Phone numbers become tap-to-call links in the guide.' },
    { name: 'email', label: 'Email', type: 'email' },
    { name: 'languages', label: 'Languages spoken' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], { role: 'lawyer', country: homeCountry(ctx.vault), ...existing }, existing ? 'Save changes' : 'Add contact', async (data, el) => {
    const input: ContactInput = {
      name: text(data, 'name'),
      role: text(data, 'role') as ContactInput['role'],
      organisation: text(data, 'organisation'),
      country: text(data, 'country') as Country,
      phone: text(data, 'phone'),
      email: text(data, 'email'),
      languages: text(data, 'languages'),
      notes: text(data, 'notes'),
    };
    try {
      const saved = await api.saveContact(input, existing?.id);
      ctx.go('#/contacts', existing ? 'Changes saved.' : `Added ${saved.name}.`);
    } catch (err) {
      handleSaveError(el, err);
    }
  }, [linkButton('#/contacts', 'Cancel')]);

  return h('section', {},
    pageHeader(existing ? `Edit ${existing.name}` : 'Add a contact'),
    h('div', { className: 'panel form-panel' }, form),
    existing
      ? deleteControl('Delete this contact', async () => {
        await api.deleteContact(existing.id);
        ctx.go('#/contacts', `Deleted ${existing.name}.`);
      })
      : null,
  );
}

export function renderDocuments(ctx: Ctx): HTMLElement {
  const { vault } = ctx;
  return h('section', {},
    pageHeader('Documents', 'Where the originals of important papers are kept.',
      ...(ctx.isOwner ? [linkButton('#/documents/import', 'Import from spreadsheet'), linkButton('#/documents/new', 'Add document', true)] : [])),
    vault.documents.length === 0
      ? ctx.isOwner
        ? emptyState('documents-empty', 'No documents yet',
          'Record where the originals of important papers are kept: your will, property deeds, insurance policies, birth and marriage certificates. '
          + 'HeirFolder stores where they are, not the papers themselves.',
          linkButton('#/documents/new', 'Add your first document', true),
          linkButton('#/documents/import', 'Import from spreadsheet'))
        : emptyState('documents-empty', 'No documents yet', `${vault.settings.ownerName} has not recorded where any documents are kept yet.`)
      : null,
    vault.documents.length
      ? h('div', { className: 'table-wrap' },
        h('table', { className: 'table stack', 'aria-label': 'Documents' },
          h('thead', {}, h('tr', {},
            h('th', { scope: 'col' }, 'Document'), h('th', { scope: 'col' }, 'Type'), h('th', { scope: 'col' }, 'Country'),
            h('th', { scope: 'col' }, 'Where it is'), h('th', { scope: 'col' }, 'Apostille?'),
            ctx.isOwner ? h('th', { scope: 'col' }, h('span', { className: 'visually-hidden' }, 'Actions')) : null,
          )),
          h('tbody', {}, vault.documents.map((d) =>
            h('tr', {},
              h('th', { scope: 'row' }, d.title, d.notes ? h('p', { className: 'muted small' }, d.notes) : null),
              h('td', { 'data-label': 'Type' }, humanise(d.type)),
              h('td', { 'data-label': 'Country' }, countryLabel(d.country)),
              h('td', { className: 'prewrap', 'data-label': 'Where it is' }, d.location),
              h('td', { 'data-label': 'Apostille?' }, d.needsApostille ? 'Needed' : 'No'),
              ctx.isOwner ? h('td', { className: 'row-actions' }, h('a', { href: `#/documents/${d.id}/edit`, 'aria-label': `Edit ${d.title}` }, 'Edit')) : null,
            ))),
        ))
      : null,
  );
}

export function renderDocumentForm(ctx: Ctx, id?: string): HTMLElement {
  const existing = id ? ctx.vault.documents.find((d) => d.id === id) : undefined;
  if (id && !existing) return notFound(ctx, 'Document', '#/documents');
  const form = buildForm('document-form', [
    { name: 'title', label: 'Title', required: true },
    { name: 'type', label: 'Type', type: 'select', options: DOCUMENT_TYPES.map((t) => ({ value: t, label: humanise(t) })) },
    { name: 'country', label: 'Country', type: 'select', options: countryOptions(ctx.vault), filterable: true },
    { name: 'location', label: 'Where the original is kept', type: 'textarea', required: true, hint: 'e.g. "Fireproof box, home office" or "Held by the solicitor".' },
    { name: 'needsApostille', label: 'Needs an apostille or certified translation to be used abroad', type: 'checkbox', info: 'An apostille is a certificate that lets an official document from one country be accepted in another, e.g. a UK death certificate used in Colombia. Getting one can take weeks, so the guide warns your family early.' },
    { name: 'notes', label: 'Notes', type: 'textarea' },
  ], { type: 'will', country: homeCountry(ctx.vault), ...existing }, existing ? 'Save changes' : 'Add document', async (data, el) => {
    const input: DocumentInput = {
      title: text(data, 'title'),
      type: text(data, 'type') as DocumentInput['type'],
      country: text(data, 'country') as Country,
      location: text(data, 'location'),
      needsApostille: data.get('needsApostille') === 'on',
      notes: text(data, 'notes'),
    };
    try {
      const saved = await api.saveDocument(input, existing?.id);
      ctx.go('#/documents', existing ? 'Changes saved.' : `Added "${saved.title}".`);
    } catch (err) {
      handleSaveError(el, err);
    }
  }, [linkButton('#/documents', 'Cancel')]);

  return h('section', {},
    pageHeader(existing ? `Edit ${existing.title}` : 'Add a document'),
    h('div', { className: 'panel form-panel' }, form),
    existing
      ? deleteControl('Delete this document', async () => {
        await api.deleteDocument(existing.id);
        ctx.go('#/documents', `Deleted "${existing.title}".`);
      })
      : null,
  );
}
