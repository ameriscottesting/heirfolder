import { api, ApiError, type SessionInfo } from './api.js';
import { buildForm, h, mount, showErrors } from './dom.js';
import { renderOverview } from './views/overview.js';
import { renderAssetDetail, renderAssetForm, renderAssetList } from './views/assets.js';
import { renderContactForm, renderContacts, renderDocumentForm, renderDocuments } from './views/records.js';
import { renderGuide, renderStepForm } from './views/guide.js';
import { renderSettings } from './views/settings.js';
import type { NetWorthSummary, VaultData } from '../shared/types.js';

export interface Ctx {
  session: SessionInfo;
  vault: VaultData;
  summary: NetWorthSummary;
  isOwner: boolean;
  /** Navigate and show a short confirmation message on the next page. */
  go: (hash: string, flash?: string) => void;
}

const app = document.getElementById('app')!;
let session: SessionInfo | null = null;
let pendingFlash = '';

function go(hash: string, flash = ''): void {
  pendingFlash = flash;
  if (location.hash === hash) void render();
  else location.hash = hash;
}

function renderLogin(): void {
  document.title = 'Unlock · Kinfolio';
  const form = buildForm(
    'login',
    [{ name: 'passphrase', label: 'Passphrase', type: 'text', required: true }],
    {},
    'Unlock',
    async (data, el) => {
      const button = el.querySelector('button[type="submit"]') as HTMLButtonElement;
      button.disabled = true;
      button.textContent = 'Unlocking…';
      try {
        session = await api.signIn(String(data.get('passphrase') ?? ''));
        go(session.role === 'owner' ? '#/overview' : '#/guide');
      } catch (err) {
        showErrors(el, err instanceof ApiError ? err.message : 'Could not reach Kinfolio', {
          passphrase: 'Check the passphrase and try again',
        });
        button.disabled = false;
        button.textContent = 'Unlock';
      }
    },
  );
  const input = form.querySelector('input')!;
  input.type = 'password';
  input.autocomplete = 'current-password';
  mount(
    app,
    h(
      'main',
      { className: 'login', id: 'main' },
      h('div', { className: 'login-card' },
        h('p', { className: 'brand-mark', 'aria-hidden': 'true' }, 'K'),
        h('h1', {}, 'Kinfolio'),
        h('p', { className: 'muted' }, 'An encrypted record of everything you own, and what to do with it.'),
        form,
      ),
    ),
  );
  input.focus();
}

const NAV: { hash: string; label: string; ownerOnly?: boolean }[] = [
  { hash: '#/guide', label: 'Family guide' },
  { hash: '#/overview', label: 'Overview' },
  { hash: '#/assets', label: 'Assets & debts' },
  { hash: '#/contacts', label: 'Contacts' },
  { hash: '#/documents', label: 'Documents' },
  { hash: '#/settings', label: 'Settings', ownerOnly: true },
];

function layout(ctx: Ctx, content: Node): Node {
  const current = location.hash.split('?')[0].split('/').slice(0, 2).join('/') || (ctx.isOwner ? '#/overview' : '#/guide');
  const flash = pendingFlash;
  pendingFlash = '';
  return h(
    'div',
    { className: 'shell' },
    h('a', { href: '#main', className: 'skip-link' }, 'Skip to content'),
    h(
      'header',
      { className: 'topbar' },
      h('a', { href: '#/guide', className: 'brand' }, h('span', { className: 'brand-mark small', 'aria-hidden': 'true' }, 'K'), 'Kinfolio'),
      h(
        'nav',
        { 'aria-label': 'Main' },
        h('ul', {},
          NAV.filter((n) => !n.ownerOnly || ctx.isOwner).map((n) =>
            h('li', {}, h('a', { href: n.hash, 'aria-current': current === n.hash ? 'page' : null }, n.label)),
          ),
        ),
      ),
      h(
        'div',
        { className: 'who' },
        h('span', { className: `role-badge role-${ctx.session.role}`, 'data-testid': 'role-badge' },
          ctx.isOwner ? 'Owner' : 'Family · read only'),
        h('button', {
          type: 'button',
          className: 'link-button',
          onclick: async () => {
            await api.signOut();
            session = null;
            location.hash = '';
            renderLogin();
          },
        }, 'Lock'),
      ),
    ),
    h('main', { id: 'main', tabindex: -1 },
      flash ? h('p', { className: 'flash', role: 'status' }, flash) : null,
      content,
    ),
  );
}

async function render(): Promise<void> {
  if (!session) {
    try {
      session = await api.session();
    } catch {
      return renderLogin();
    }
  }
  let vault: VaultData;
  let summary: NetWorthSummary;
  try {
    [vault, summary] = await Promise.all([api.vault(), api.summary()]);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) {
      session = null;
      return renderLogin();
    }
    throw err;
  }
  const ctx: Ctx = { session, vault, summary, isOwner: session.role === 'owner', go };
  const parts = location.hash.split('?')[0].replace(/^#\/?/, '').split('/').filter(Boolean);
  const [section = session.role === 'owner' ? 'overview' : 'guide', id, action] = parts;
  const ownerOnly = (node: Node) => (ctx.isOwner ? node : h('p', {}, 'Only the owner can make changes.'));

  let view: Node;
  switch (section) {
    case 'overview': view = renderOverview(ctx); break;
    case 'assets':
      if (id === 'new') view = ownerOnly(renderAssetForm(ctx));
      else if (id && action === 'edit') view = ownerOnly(renderAssetForm(ctx, id));
      else if (id) view = renderAssetDetail(ctx, id);
      else view = renderAssetList(ctx);
      break;
    case 'contacts':
      if (id === 'new') view = ownerOnly(renderContactForm(ctx));
      else if (id && action === 'edit') view = ownerOnly(renderContactForm(ctx, id));
      else view = renderContacts(ctx);
      break;
    case 'documents':
      if (id === 'new') view = ownerOnly(renderDocumentForm(ctx));
      else if (id && action === 'edit') view = ownerOnly(renderDocumentForm(ctx, id));
      else view = renderDocuments(ctx);
      break;
    case 'guide':
      if (id === 'new') view = ownerOnly(renderStepForm(ctx));
      else if (id && action === 'edit') view = ownerOnly(renderStepForm(ctx, id));
      else view = renderGuide(ctx);
      break;
    case 'settings': view = ownerOnly(renderSettings(ctx)); break;
    default: view = h('section', {}, h('h1', {}, 'Page not found'), h('a', { href: '#/guide' }, 'Go to the family guide'));
  }
  mount(app, layout(ctx, view));
  const heading = app.querySelector('main h1');
  document.title = `${heading?.textContent ?? 'Kinfolio'} · Kinfolio`;
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => void render());
void render();
