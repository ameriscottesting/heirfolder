import { api, ApiError, isServerless, type SessionInfo } from '../api.js';
import { buildForm, h, mount, showErrors } from '../dom.js';
import type { DriveVault, DriveVaults } from '../../shared/sync.js';
import { initials, MIN_PASSPHRASE_LENGTH, validateNewProfile, validateProfileName, type ProfileInfo } from '../../shared/profiles.js';
import { CURRENCY_LIST, localCurrency } from '../../shared/world.js';
import type { NumberStyle } from '../../shared/types.js';

/**
 * The launch screen: a tile per profile, then that profile's passphrase.
 * Which passphrase opens the vault still decides the role (owner or family).
 */

type SignedIn = (session: SessionInfo) => void;

/** Where vaults are kept, in words: a data folder on the PC, the phone's own storage on Android. */
const where = () => (isServerless() ? 'on this device' : 'on this computer');

function card(...children: (Node | null)[]): Node {
  return h(
    'main',
    { className: 'login', id: 'main' },
    h('div', { className: 'login-card' },
      // The wordmark is the logo (the key is its K); the heading's words stay for screen readers and tests.
      h('h1', { className: 'login-logo' }, h('img', { src: 'brand/heirfolder-logo.svg', alt: '' }), h('span', { className: 'visually-hidden' }, 'HeirFolder')),
      h('p', { className: 'tagline' }, 'Everything your family needs to know'),
      ...children,
    ),
  );
}

function busy(form: HTMLFormElement, label: string | null): void {
  const button = form.querySelector('button[type="submit"]') as HTMLButtonElement;
  button.disabled = label !== null;
  if (label !== null) {
    button.dataset.label ??= button.textContent ?? '';
    button.textContent = label;
  } else {
    button.textContent = button.dataset.label ?? button.textContent;
  }
}

function asPassword(form: HTMLFormElement, name: string, autocomplete: string): void {
  const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  input.type = 'password';
  input.setAttribute('autocomplete', autocomplete);
}

export async function renderLaunch(app: HTMLElement, onSignedIn: SignedIn, notice = ''): Promise<void> {
  document.title = 'HeirFolder';
  let profiles: ProfileInfo[];
  try {
    profiles = await api.profiles();
  } catch {
    mount(app, card(h('p', { role: 'alert' }, 'Could not reach HeirFolder. Is it still running?')));
    return;
  }
  // Back from Google's file picker (desktop): open the vault picked.
  if (location.hash.startsWith('#/shared')) {
    const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
    history.replaceState(null, '', location.pathname);
    const fileId = params.get('file');
    if (fileId) return renderOpenShared(app, onSignedIn, profiles, fileId);
    return renderShared(app, onSignedIn, profiles, params.get('error') === 'none-picked'
      ? 'No file was picked. Choose the vault file that was shared with you.'
      : 'Google didn’t give HeirFolder the file. Try again, signed in to the Google account it was shared with.');
  }
  if (profiles.length === 0) return renderCreateProfile(app, onSignedIn, profiles, notice);
  renderPicker(app, onSignedIn, profiles, notice);
}

/** A one-off message at the top of the launch screen, e.g. "Deleted the profile Sam." */
function noticeBox(notice: string): Node | null {
  return notice ? h('p', { className: 'flash', role: 'status' }, notice) : null;
}

function renderPicker(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], notice = ''): void {
  document.title = 'Choose a profile · HeirFolder';
  mount(
    app,
    card(
      noticeBox(notice),
      h('p', { className: 'muted' }, 'An encrypted record of everything you own, and what to do with it.'),
      h('h2', { id: 'profiles-heading' }, 'Whose HeirFolder are you opening?'),
      h('ul', { className: 'profile-tiles', 'aria-labelledby': 'profiles-heading' },
        profiles.map((p) =>
          h('li', {},
            h('button', {
              type: 'button',
              className: 'profile-tile',
              'data-profile-id': p.id,
              onclick: () => renderUnlock(app, onSignedIn, profiles, p),
            },
            h('span', { className: 'avatar', 'aria-hidden': 'true' }, initials(p.name)),
            h('span', { className: 'profile-name' }, p.name)),
          ),
        ),
      ),
      h('div', { className: 'launch-actions' },
        h('button', {
          type: 'button',
          className: 'link-button add-profile',
          onclick: () => renderCreateProfile(app, onSignedIn, profiles),
        }, 'Add a profile'),
        openVaultButton(app, onSignedIn, profiles),
        fromDriveButton(app, onSignedIn, profiles),
        sharedButton(app, onSignedIn, profiles),
      ),
    ),
  );
  app.querySelector<HTMLButtonElement>('.profile-tile')?.focus();
}

function renderUnlock(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], profile: ProfileInfo): void {
  document.title = `Unlock ${profile.name} · HeirFolder`;
  const form = buildForm(
    'login',
    [{ name: 'passphrase', label: 'Passphrase', type: 'text', required: true }],
    {},
    'Unlock',
    async (data, el) => {
      busy(el, 'Unlocking…');
      try {
        onSignedIn(await api.signIn(profile.id, String(data.get('passphrase') ?? '')));
      } catch (err) {
        showErrors(el, err instanceof ApiError ? err.message : 'Could not reach HeirFolder', {
          passphrase: 'Check the passphrase and try again',
        });
        busy(el, null);
      }
    },
  );
  asPassword(form, 'passphrase', 'current-password');
  mount(
    app,
    card(
      h('div', { className: 'unlock-heading' },
        h('span', { className: 'avatar', 'aria-hidden': 'true' }, initials(profile.name)),
        h('h2', {}, `Unlock ${profile.name}`)),
      h('p', { className: 'muted small' }, 'Your own passphrase opens it to edit. The family passphrase opens a read-only view.'),
      form,
      h('button', {
        type: 'button',
        className: 'link-button',
        onclick: () => renderPicker(app, onSignedIn, profiles),
      }, 'Choose another profile'),
    ),
  );
  form.querySelector('input')!.focus();
}

/** The currency of the country this browser or phone is set to (es-CO → COP), or USD. */
function guessCurrency(): string {
  for (const tag of navigator.languages ?? [navigator.language]) {
    try {
      const region = new Intl.Locale(tag).maximize().region;
      const local = region && localCurrency(region === 'GB' ? 'UK' : region);
      if (local) return local;
    } catch {
      // Not a tag Intl understands: try the next one.
    }
  }
  return 'USD';
}

/** How this browser or phone writes 1234.5: "1.234,5" → comma, "1 234,5" → space, otherwise dot. Changeable in Settings. */
function guessNumberStyle(): NumberStyle {
  try {
    const parts = new Intl.NumberFormat(navigator.language).formatToParts(1234.5);
    const decimal = parts.find((p) => p.type === 'decimal')?.value;
    const group = parts.find((p) => p.type === 'group')?.value;
    if (decimal === ',' && group === '.') return 'comma';
    if (decimal === ',' && group && /\s/.test(group)) return 'space';
  } catch {
    // Fall through to the default.
  }
  return 'dot';
}

function renderCreateProfile(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], notice = ''): void {
  const first = profiles.length === 0;
  document.title = `${first ? 'Create your profile' : 'Add a profile'} · HeirFolder`;
  const form = buildForm(
    'new-profile',
    [
      { name: 'name', label: 'Name', required: true, hint: 'Shown on the launch screen. Usually your full name.' },
      {
        name: 'ownerPassphrase',
        label: 'Your passphrase',
        required: true,
        hint: `At least ${MIN_PASSPHRASE_LENGTH} characters. Lets you see and change everything.`,
        info: 'A few unrelated words are easier to remember than a short password, and harder to guess.',
      },
      {
        name: 'familyPassphrase',
        label: 'Family passphrase',
        required: true,
        hint: 'For your next of kin: a read-only view. Write it down and keep it with your will.',
        info: 'Whoever signs in with this passphrase can read everything in this profile but cannot change anything. HeirFolder cannot recover a forgotten passphrase.',
      },
      {
        name: 'currency',
        label: 'Show totals in',
        type: 'select',
        filterable: true,
        hint: 'Net worth and every total use this currency. Each item keeps its own. You can change it later in Settings.',
        options: [...CURRENCY_LIST].sort((a, b) => a.code.localeCompare(b.code)).map((c) => ({ value: c.code, label: `${c.code} · ${c.name}` })),
      },
    ],
    { currency: guessCurrency() },
    'Create profile',
    async (data, el) => {
      const input = {
        name: String(data.get('name') ?? '').trim(),
        ownerPassphrase: String(data.get('ownerPassphrase') ?? ''),
        familyPassphrase: String(data.get('familyPassphrase') ?? ''),
        currency: String(data.get('currency') ?? 'USD'),
        numberStyle: guessNumberStyle(),
      };
      const errors = validateNewProfile(input, profiles.map((p) => p.name));
      if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
      busy(el, 'Creating…');
      try {
        const profile = await api.createProfile(input);
        onSignedIn(await api.signIn(profile.id, input.ownerPassphrase));
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not reach HeirFolder');
        busy(el, null);
      }
    },
    first
      ? []
      : [h('button', { type: 'button', onclick: () => renderPicker(app, onSignedIn, profiles) }, 'Cancel')],
  );
  asPassword(form, 'ownerPassphrase', 'new-password');
  asPassword(form, 'familyPassphrase', 'new-password');
  mount(
    app,
    card(
      noticeBox(notice),
      h('h2', {}, first ? 'Create your profile' : 'Add a profile'),
      first
        ? h('p', { 'data-testid': 'first-run-welcome' },
          isServerless()
            ? 'Welcome to HeirFolder. Start by creating your profile: it holds your encrypted vault, kept on this device and nowhere else.'
            : 'Welcome to HeirFolder. Start by creating your profile: it holds your encrypted vault, kept in the data folder on this computer and nowhere else.')
        : null,
      h('p', { className: 'muted small' },
        `Each profile has its own encrypted vault ${where()}. If both passphrases are lost, the data cannot be recovered.`),
      form,
      first ? openVaultButton(app, onSignedIn, profiles) : null,
      first ? fromDriveButton(app, onSignedIn, profiles) : null,
      first ? sharedButton(app, onSignedIn, profiles) : null,
    ),
  );
  form.querySelector('input')!.focus();
}

function openVaultButton(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[]): Node {
  return h('button', {
    type: 'button',
    className: 'link-button open-vault',
    onclick: () => renderOpenVault(app, onSignedIn, profiles),
  }, 'Open a vault file');
}

/**
 * "My vault is on my computer, synced to Google Drive": on the phone, add a profile straight from
 * Drive. Only shown where Google sign-in happens on the device (the Android app); the button appears
 * once HeirFolder has checked that.
 */
function fromDriveButton(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[]): Node | null {
  if (!isServerless()) return null;
  const button = h('button', {
    type: 'button',
    className: 'link-button from-drive',
    hidden: true,
    onclick: () => void renderFromDrive(app, onSignedIn, profiles),
  }, 'Add from Google Drive');
  // 404: no Google sign-in here (a plain browser). Any other problem (offline, say) still shows it.
  api.driveVaults().then(
    () => (button.hidden = false),
    (err) => (button.hidden = err instanceof ApiError && err.status === 404),
  );
  return button;
}

async function renderFromDrive(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], connect = false): Promise<void> {
  document.title = 'Add from Google Drive · HeirFolder';
  const back = h('button', { type: 'button', className: 'link-button', onclick: () => void renderLaunch(app, onSignedIn) }, 'Cancel');
  const problem = (message: string) => h('p', { className: 'notice warning', role: 'alert', 'data-testid': 'drive-problem' }, message);
  mount(app, card(h('h2', {}, 'Add from Google Drive'), h('p', { role: 'status' }, connect ? 'Waiting for Google…' : 'Looking in Google Drive…')));
  let found: DriveVaults;
  try {
    found = connect ? await api.connectDriveHere() : await api.driveVaults();
  } catch (err) {
    const retry = h('button', { type: 'button', className: 'primary', onclick: () => void renderFromDrive(app, onSignedIn, profiles, true) }, 'Connect Google Drive');
    mount(app, card(h('h2', {}, 'Add from Google Drive'), problem(err instanceof ApiError ? err.message : 'Could not reach Google Drive'),
      h('div', { className: 'actions' }, retry, back)));
    return;
  }
  if (!found.connected) {
    mount(app, card(
      h('h2', {}, 'Add from Google Drive'),
      h('p', {}, 'Sign in to the Google account your computer syncs with. HeirFolder can only see the vault files it put in the HeirFolder folder, nothing else in your Drive.'),
      h('div', { className: 'actions' },
        h('button', { type: 'button', className: 'primary', onclick: () => void renderFromDrive(app, onSignedIn, profiles, true) }, 'Connect Google Drive'),
        back),
    ));
    return;
  }
  if (found.vaults.length === 0) {
    mount(app, card(
      h('h2', {}, 'Add from Google Drive'),
      h('p', { 'data-testid': 'drive-empty' }, 'There are no vaults in the HeirFolder folder in Google Drive that aren’t already here. On your computer, open the profile and choose Settings, then Sync this profile.'),
      back,
    ));
    return;
  }
  mount(app, card(
    h('h2', { id: 'drive-heading' }, 'Add from Google Drive'),
    h('p', { className: 'muted small' }, 'Choose the profile to add. It stays encrypted, and it keeps syncing with Google Drive.'),
    h('ul', { className: 'profile-tiles', 'aria-labelledby': 'drive-heading' },
      found.vaults.map((v) =>
        h('li', {},
          h('button', { type: 'button', className: 'profile-tile', 'data-file-id': v.fileId, onclick: () => renderOpenFromDrive(app, onSignedIn, profiles, v) },
            h('span', { className: 'avatar', 'aria-hidden': 'true' }, initials(v.name)),
            h('span', { className: 'profile-name' }, v.name)))),
    ),
    back,
  ));
}

function renderOpenFromDrive(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], vault: DriveVault): void {
  const taken = profiles.some((p) => p.name.toLowerCase() === vault.name.toLowerCase());
  const form = buildForm(
    'from-drive',
    [
      { name: 'name', label: 'Name', required: true, hint: 'Shown on the launch screen on this phone.' },
      { name: 'passphrase', label: 'Passphrase', required: true, hint: 'Either of the vault\'s passphrases, the same as on your computer.' },
    ],
    { name: taken ? '' : vault.name },
    'Add profile',
    async (data, el) => {
      const input = { fileId: vault.fileId, name: String(data.get('name') ?? '').trim(), passphrase: String(data.get('passphrase') ?? '') };
      const errors: Record<string, string> = {};
      const nameError = validateProfileName(input.name, profiles.map((p) => p.name));
      if (nameError) errors.name = nameError;
      if (!input.passphrase) errors.passphrase = 'Enter a passphrase for this vault';
      if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
      busy(el, 'Adding…');
      try {
        const profile = await api.openFromDrive(input);
        onSignedIn(await api.signIn(profile.id, input.passphrase));
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not reach Google Drive');
        busy(el, null);
      }
    },
    [h('button', { type: 'button', onclick: () => void renderFromDrive(app, onSignedIn, profiles) }, 'Back')],
  );
  asPassword(form, 'passphrase', 'current-password');
  mount(app, card(h('h2', {}, `Add ${vault.name}`), form));
  form.querySelector<HTMLInputElement>(taken ? 'input[name="name"]' : 'input[name="passphrase"]')!.focus();
}

/**
 * "Someone shared their HeirFolder with me": shown where Google's file picker can open (the desktop
 * app with Google sign-in set up, and the phone apps).
 */
function sharedButton(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[]): Node {
  const button = h('button', {
    type: 'button',
    className: 'link-button open-shared',
    hidden: true,
    onclick: () => renderShared(app, onSignedIn, profiles),
  }, 'Open a vault shared with me');
  api.sharedAvailable().then(({ canPick }) => (button.hidden = !canPick), () => undefined);
  return button;
}

function renderShared(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], problem = ''): void {
  document.title = 'Open a vault shared with me · HeirFolder';
  const status = h('p', { role: 'status', className: 'muted small' });
  const choose = h('button', { type: 'button', className: 'primary' }, 'Choose the shared vault');
  choose.addEventListener('click', async () => {
    choose.disabled = true;
    status.textContent = 'Opening Google’s file picker…';
    try {
      const picked = await api.pickShared();
      if (picked.url) return void (location.href = picked.url);
      if (picked.fileIds?.length) return renderOpenShared(app, onSignedIn, profiles, picked.fileIds[0]);
      throw new ApiError(409, 'No file was picked');
    } catch (err) {
      status.textContent = '';
      alertBox.textContent = err instanceof ApiError ? err.message : 'Could not reach Google';
      alertBox.hidden = false;
      choose.disabled = false;
    }
  });
  const alertBox = h('p', { className: 'notice warning', role: 'alert', 'data-testid': 'shared-problem', hidden: !problem }, problem);
  mount(app, card(
    h('h2', {}, 'Open a vault shared with me'),
    h('p', {}, 'If a family member shared their HeirFolder vault with your Google account, Google emailed you a link. HeirFolder opens it here, and keeps a copy in your own Google Drive.'),
    h('ol', { className: 'steps-list' },
      h('li', {}, 'Choose the shared vault: Google shows its file picker. Sign in to the Google account it was shared with.'),
      h('li', {}, 'Under "Shared with me", pick the file ending in .kinfolio.json.'),
      h('li', {}, 'Type the family passphrase you were given.')),
    alertBox,
    h('div', { className: 'actions' }, choose,
      h('button', { type: 'button', onclick: () => void renderLaunch(app, onSignedIn) }, 'Cancel')),
    status,
  ));
  choose.focus();
}

function renderOpenShared(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], fileId: string): void {
  document.title = 'Open a vault shared with me · HeirFolder';
  const form = buildForm(
    'open-shared',
    [
      { name: 'name', label: 'Name', required: true, hint: 'Shown on the launch screen, e.g. Dad’s HeirFolder.' },
      { name: 'passphrase', label: 'Family passphrase', required: true, hint: 'The passphrase you were given for this vault.' },
    ],
    {},
    'Open vault',
    async (data, el) => {
      const input = { fileId, name: String(data.get('name') ?? '').trim(), passphrase: String(data.get('passphrase') ?? '') };
      const errors: Record<string, string> = {};
      const nameError = validateProfileName(input.name, profiles.map((p) => p.name));
      if (nameError) errors.name = nameError;
      if (!input.passphrase) errors.passphrase = 'Enter the family passphrase';
      if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
      busy(el, 'Opening…');
      try {
        const profile = await api.openShared(input);
        onSignedIn(await api.signIn(profile.id, input.passphrase));
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not reach Google Drive');
        busy(el, null);
      }
    },
    [h('button', { type: 'button', onclick: () => void renderLaunch(app, onSignedIn) }, 'Cancel')],
  );
  asPassword(form, 'passphrase', 'current-password');
  mount(app, card(
    h('h2', {}, 'Open the shared vault'),
    h('p', { className: 'muted small' }, 'It stays encrypted. HeirFolder keeps a copy on this device and in your own Google Drive, and refreshes both each time you open it.'),
    form,
  ));
  form.querySelector('input')!.focus();
}

/** "My vault is on my other computer": add a profile from a vault file copied over by hand. */
function renderOpenVault(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[]): void {
  document.title = 'Open a vault file · HeirFolder';
  const form = buildForm(
    'open-vault',
    [
      {
        name: 'vault',
        label: 'Vault file',
        type: 'file',
        accept: '.json,application/json',
        required: true,
        hint: 'A file ending in .kinfolio.json, from the data folder of HeirFolder on another computer or device.',
      },
      { name: 'name', label: 'Name', required: true, hint: 'Shown on the launch screen. Usually the owner\'s full name.' },
      {
        name: 'passphrase',
        label: 'Passphrase',
        required: true,
        hint: 'Either of the vault\'s passphrases. It stays the same: the vault is added exactly as it is.',
      },
    ],
    {},
    'Open vault',
    async (data, el) => {
      const file = data.get('vault');
      const input = {
        name: String(data.get('name') ?? '').trim(),
        passphrase: String(data.get('passphrase') ?? ''),
        vault: file instanceof File && file.size > 0 ? await file.text() : '',
      };
      const errors: Record<string, string> = {};
      const nameError = validateProfileName(input.name, profiles.map((p) => p.name));
      if (nameError) errors.name = nameError;
      if (!input.vault) errors.vault = 'Choose a vault file';
      if (!input.passphrase) errors.passphrase = 'Enter a passphrase for this vault';
      if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
      busy(el, 'Opening…');
      try {
        const profile = await api.importVault(input);
        onSignedIn(await api.signIn(profile.id, input.passphrase));
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not reach HeirFolder');
        busy(el, null);
      }
    },
    [h('button', { type: 'button', onclick: () => void renderLaunch(app, onSignedIn) }, 'Cancel')],
  );
  asPassword(form, 'passphrase', 'current-password');
  mount(
    app,
    card(
      h('h2', {}, 'Open a vault file'),
      h('p', { className: 'muted small' },
        `Copy a vault file from another computer or device to add it here. It stays encrypted, and it is kept ${where()} from now on.`),
      form,
    ),
  );
  form.querySelector('input')!.focus();
}
