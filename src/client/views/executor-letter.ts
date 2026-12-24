import { api } from '../api.js';
import { h } from '../dom.js';
import { KINFOLIO_HOME, type FamilyPassphrases } from '../../shared/family.js';
import { REFRESH_REMINDER_DAYS } from '../../shared/shared-copy.js';
import type { SyncStatus } from '../../shared/sync.js';
import type { Ctx } from '../main.js';

/**
 * A letter for the owner to print and keep with their will: what HeirFolder is, where the vault is,
 * how to open it, and who has a family passphrase. It never holds a passphrase: there's a line to
 * write by hand where each one is kept.
 */
export function renderExecutorLetter(ctx: Ctx): HTMLElement {
  const body = h('div', { 'aria-live': 'polite' }, h('p', { className: 'muted' }, 'Loading…'));
  const section = h('section', { className: 'executor-letter', 'data-testid': 'executor-letter' },
    h('div', { className: 'page-header no-print' },
      h('h1', {}, 'Letter to my executor'),
      h('div', { className: 'actions' },
        h('a', { href: '#/settings', className: 'button' }, 'Back to Settings'),
        h('button', { type: 'button', className: 'button primary', onclick: () => window.print() }, 'Print this letter'))),
    h('p', { className: 'muted small no-print' }, 'Print it and keep it with your will, or give it to your lawyer. It has no passphrase in it: write by hand where each one is kept.'),
    body,
  );
  Promise.all([api.familyPassphrases(), api.syncStatus().catch(() => null)]).then(
    ([family, sync]) => body.replaceChildren(letter(ctx, family, sync)),
    () => body.replaceChildren(h('p', { className: 'notice warning' }, 'Couldn’t load the family passphrases.')),
  );
  return section;
}

const longDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

function letter(ctx: Ctx, family: FamilyPassphrases, sync: SyncStatus | null): HTMLElement {
  const owner = ctx.vault.settings.ownerName.trim() || ctx.session.profile.name;
  const synced = !!sync && sync.connected && sync.profile.state !== 'off';
  const shared = family.passphrases.filter((p) => p.sharedWith);
  const months = Math.round(REFRESH_REMINDER_DAYS / 30);
  const blank = () => h('span', { className: 'write-in', 'aria-label': 'Write here by hand' });

  return h('article', { className: 'panel letter' },
    h('h2', {}, 'Letter to my executor'),
    h('p', { className: 'muted', 'data-testid': 'letter-date' }, `${owner} · ${longDate.format(new Date())}`),
    h('p', {}, `I keep a record of everything I own and owe, and what to do with it, in an app called HeirFolder. It is encrypted: nobody can read it without a passphrase. This letter says where it is and how to open it. It does not contain any passphrase.`),

    h('h3', {}, 'Where the vault is'),
    h('ul', { 'data-testid': 'letter-where' },
      h('li', {}, `On my own devices, in HeirFolder, as the profile “${ctx.session.profile.name}”.`),
      synced ? h('li', {}, `In my Google Drive${sync!.account ? ` (${sync!.account})` : ''}, in a folder called HeirFolder (Kinfolio on older copies).`) : null,
      ...shared.map((p) => h('li', {}, `${p.name} has their own copy in their Google Drive (${p.sharedWith!.email}), shared with them on ${longDate.format(new Date(p.sharedWith!.sharedAt))}.`))),

    h('h3', {}, 'How to open it'),
    h('ol', { 'data-testid': 'letter-how' },
      h('li', {}, `Install HeirFolder on a computer or phone. Instructions: ${KINFOLIO_HOME}`),
      shared.length
        ? h('li', {}, 'If it was shared with you, choose “Open a vault shared with me”, sign in to that Google account and pick the vault. Otherwise choose “Open a vault file” and use a copy of the vault file.')
        : h('li', {}, 'Choose “Open a vault file” and use a copy of the vault file from my devices.'),
      h('li', {}, 'Type a family passphrase. It opens a read-only view, with the Family guide first.')),

    h('h3', {}, 'Who has a family passphrase'),
    h('table', { className: 'table stack letter-people', 'data-testid': 'letter-people' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Person'), h('th', {}, 'Google account'), h('th', {}, 'Where their passphrase is kept'))),
      h('tbody', {}, ...family.passphrases.map((p) => h('tr', {},
        h('td', { 'data-label': 'Person' }, p.name),
        h('td', { 'data-label': 'Google account' }, p.sharedWith?.email ?? '—'),
        h('td', { 'data-label': 'Where their passphrase is kept' }, blank()))))),
    h('p', {}, 'Where my owner passphrase is kept (it can change the vault): ', blank()),

    h('h3', {}, 'Keeping copies current'),
    h('p', {}, `Family members with their own copy should open HeirFolder at least every ${months} months, so their copy picks up my latest changes. HeirFolder reminds them. If my Google account is closed, their copies are kept as they were last refreshed.`),
    h('p', { className: 'small muted' }, 'HeirFolder cannot recover a forgotten passphrase. Without one, the vault cannot be opened.'),
  );
}
