import { renderExecutorLetter } from './views/executor-letter.js';
import { api, ApiError, type SessionInfo } from './api.js';
import { h, mount } from './dom.js';
import { renderOverview } from './views/overview.js';
import { renderAssetDetail, renderAssetForm, renderAssetList } from './views/assets.js';
import { renderContactForm, renderContacts, renderDocumentForm, renderDocuments } from './views/records.js';
import { renderGuide, renderStepForm } from './views/guide.js';
import { renderImport } from './views/import.js';
import { renderLaunch } from './views/launch.js';
import { renderSettings } from './views/settings.js';
import type { NetWorthSummary, VaultData } from '../shared/types.js';
import { REFRESH_REMINDER_DAYS, type SharedCopyStatus } from '../shared/shared-copy.js';

export interface Ctx {
  session: SessionInfo;
  vault: VaultData;
  summary: NetWorthSummary;
  isOwner: boolean;
  /** Navigate and show a short confirmation message on the next page. */
  go: (hash: string, flash?: string) => void;
  /** Back to the launch screen after the session has ended (e.g. the profile was deleted). */
  signedOut: (notice?: string) => void;
}

const app = document.getElementById('app')!;
let session: SessionInfo | null = null;
let pendingFlash = '';

function go(hash: string, flash = ''): void {
  pendingFlash = flash;
  if (location.hash === hash) void render();
  else location.hash = hash;
}

/**
 * Bumped by every render and by the launch screen. Rendering waits on the API, so if you move on
 * before one finishes (say, tapping a link while the overview is still loading, or locking), the
 * older render must not paint over the newer screen when its data finally arrives.
 */
let renderCount = 0;

function renderLogin(notice = ''): void {
  renderCount++;
  void renderLaunch(app, (signedIn) => {
    session = signedIn;
    go(signedIn.role === 'owner' ? '#/overview' : '#/guide');
  }, notice);
}

function signedOut(notice = ''): void {
  session = null;
  // Clear the address without a hashchange: that would render the launch screen a second time,
  // replacing whatever the user had started typing on the first one.
  history.replaceState(null, '', location.pathname);
  renderLogin(notice);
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
      h('a', { href: '#/guide', className: 'brand' }, h('img', { className: 'brand-logo', src: 'brand/heirfolder-logo.svg', alt: '' }), h('span', { className: 'visually-hidden' }, 'HeirFolder')),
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
        h('span', { className: 'profile-label', 'data-testid': 'profile-name' }, ctx.session.profile.name),
        h('span', { className: `role-badge role-${ctx.session.role}`, 'data-testid': 'role-badge' },
          ctx.isOwner ? 'Owner' : 'Family · read only'),
        h('button', {
          type: 'button',
          className: 'link-button',
          onclick: async () => {
            await api.signOut();
            signedOut();
          },
        }, 'Lock'),
      ),
    ),
    h('main', { id: 'main', tabindex: -1 },
      flash ? h('p', { className: 'flash', role: 'status' }, flash) : null,
      sharedCopyBanner(),
      content,
    ),
  );
}


const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

/** On a vault shared with you: where it comes from, when it was last refreshed, and Refresh now. */
function sharedCopyBanner(): HTMLElement {
  const banner = h('div', { className: 'notice shared-copy', 'data-testid': 'shared-copy', hidden: true });
  const show = (status: SharedCopyStatus | null, note = '') => {
    if (!status) return void (banner.hidden = true);
    const refresh = h('button', { type: 'button', className: 'link-button' }, 'Refresh now');
    refresh.addEventListener('click', async () => {
      refresh.disabled = true;
      refresh.textContent = 'Refreshing…';
      try {
        show(await api.refreshShared(), 'Refreshed.');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return signedOut('The vault was re-locked by its owner. Sign in again.');
        show(status, 'Couldn’t refresh. HeirFolder will try again next time.');
      }
    });
    const stale = !status.lost && Date.now() - new Date(status.lastRefreshedAt).getTime() > REFRESH_REMINDER_DAYS * 86_400_000;
    banner.className = status.lost || stale ? 'notice warning shared-copy' : 'notice shared-copy';
    banner.replaceChildren(
      h('p', { 'data-testid': 'shared-copy-message' }, status.message),
      ...(stale
        ? [h('p', { 'data-testid': 'shared-copy-reminder' }, `This copy hasn’t been refreshed for over ${Math.round(REFRESH_REMINDER_DAYS / 30)} months. Choose Refresh now while you’re online. If it still can’t refresh, ask ${status.from} whether they still share it with you.`)]
        : []),
      h('p', { className: 'small' },
        h('span', { 'data-testid': 'shared-copy-refreshed' }, `Last refreshed ${dateFormat.format(new Date(status.lastRefreshedAt))}.`),
        ' ', refresh, note ? ` ${note}` : ''),
    );
    banner.hidden = false;
  };
  api.sharedCopy().then((status) => show(status), () => undefined);
  return banner;
}

async function render(): Promise<void> {
  const thisRender = ++renderCount;
  const stale = () => thisRender !== renderCount;
  // Back from Google's file picker: that's the launch screen's, so lock whatever was open first.
  if (location.hash.startsWith('#/shared')) {
    if (session) await api.signOut().catch(() => undefined);
    session = null;
    return renderLogin();
  }
  if (!session) {
    try {
      session = await api.session();
    } catch {
      if (stale()) return;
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
      if (stale()) return;
      return renderLogin();
    }
    throw err;
  }
  if (stale()) return;
  const ctx: Ctx = { session, vault, summary, isOwner: session.role === 'owner', go, signedOut };
  const parts = location.hash.split('?')[0].replace(/^#\/?/, '').split('/').filter(Boolean);
  const [section = session.role === 'owner' ? 'overview' : 'guide', id, action] = parts;
  const ownerOnly = (node: Node) => (ctx.isOwner ? node : h('p', {}, 'Only the owner can make changes.'));

  let view: Node;
  switch (section) {
    case 'overview': view = renderOverview(ctx); break;
    case 'assets':
      if (id === 'new') view = ownerOnly(renderAssetForm(ctx));
      else if (id === 'import') view = ownerOnly(renderImport(ctx, 'assets'));
      else if (id && action === 'edit') view = ownerOnly(renderAssetForm(ctx, id));
      else if (id) view = renderAssetDetail(ctx, id);
      else view = renderAssetList(ctx);
      break;
    case 'contacts':
      if (id === 'new') view = ownerOnly(renderContactForm(ctx));
      else if (id === 'import') view = ownerOnly(renderImport(ctx, 'contacts'));
      else if (id && action === 'edit') view = ownerOnly(renderContactForm(ctx, id));
      else view = renderContacts(ctx);
      break;
    case 'documents':
      if (id === 'new') view = ownerOnly(renderDocumentForm(ctx));
      else if (id === 'import') view = ownerOnly(renderImport(ctx, 'documents'));
      else if (id && action === 'edit') view = ownerOnly(renderDocumentForm(ctx, id));
      else view = renderDocuments(ctx);
      break;
    case 'guide':
      if (id === 'new') view = ownerOnly(renderStepForm(ctx));
      else if (id === 'import') view = ownerOnly(renderImport(ctx, 'steps'));
      else if (id && action === 'edit') view = ownerOnly(renderStepForm(ctx, id));
      else view = renderGuide(ctx);
      break;
    case 'settings': view = ownerOnly(id === 'letter' ? renderExecutorLetter(ctx) : renderSettings(ctx)); break;
    default: view = h('section', {}, h('h1', {}, 'Page not found'), h('a', { href: '#/guide' }, 'Go to the family guide'));
  }
  mount(app, layout(ctx, view));
  const heading = app.querySelector('main h1');
  document.title = `${heading?.textContent ?? 'HeirFolder'} · HeirFolder`;
  window.scrollTo(0, 0);
}

window.addEventListener('hashchange', () => void render());
void render();
