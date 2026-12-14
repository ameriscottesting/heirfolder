import { api, ApiError, isServerless, type SessionInfo } from '../api.js';
import { buildForm, h, mount, showErrors } from '../dom.js';
import { initials, MIN_PASSPHRASE_LENGTH, validateNewProfile, validateProfileName, type ProfileInfo } from '../../shared/profiles.js';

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
      h('p', { className: 'brand-mark', 'aria-hidden': 'true' }, 'K'),
      h('h1', {}, 'Kinfolio'),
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
  document.title = 'Kinfolio';
  let profiles: ProfileInfo[];
  try {
    profiles = await api.profiles();
  } catch {
    mount(app, card(h('p', { role: 'alert' }, 'Could not reach Kinfolio. Is it still running?')));
    return;
  }
  if (profiles.length === 0) return renderCreateProfile(app, onSignedIn, profiles, notice);
  renderPicker(app, onSignedIn, profiles, notice);
}

/** A one-off message at the top of the launch screen, e.g. "Deleted the profile Sam." */
function noticeBox(notice: string): Node | null {
  return notice ? h('p', { className: 'flash', role: 'status' }, notice) : null;
}

function renderPicker(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], notice = ''): void {
  document.title = 'Choose a profile · Kinfolio';
  mount(
    app,
    card(
      noticeBox(notice),
      h('p', { className: 'muted' }, 'An encrypted record of everything you own, and what to do with it.'),
      h('h2', { id: 'profiles-heading' }, 'Whose Kinfolio are you opening?'),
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
      ),
    ),
  );
  app.querySelector<HTMLButtonElement>('.profile-tile')?.focus();
}

function renderUnlock(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], profile: ProfileInfo): void {
  document.title = `Unlock ${profile.name} · Kinfolio`;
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
        showErrors(el, err instanceof ApiError ? err.message : 'Could not reach Kinfolio', {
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

function renderCreateProfile(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[], notice = ''): void {
  const first = profiles.length === 0;
  document.title = `${first ? 'Create your profile' : 'Add a profile'} · Kinfolio`;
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
        info: 'Whoever signs in with this passphrase can read everything in this profile but cannot change anything. Kinfolio cannot recover a forgotten passphrase.',
      },
    ],
    {},
    'Create profile',
    async (data, el) => {
      const input = {
        name: String(data.get('name') ?? '').trim(),
        ownerPassphrase: String(data.get('ownerPassphrase') ?? ''),
        familyPassphrase: String(data.get('familyPassphrase') ?? ''),
      };
      const errors = validateNewProfile(input, profiles.map((p) => p.name));
      if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
      busy(el, 'Creating…');
      try {
        const profile = await api.createProfile(input);
        onSignedIn(await api.signIn(profile.id, input.ownerPassphrase));
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not reach Kinfolio');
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
            ? 'Welcome to Kinfolio. Start by creating your profile: it holds your encrypted vault, kept on this device and nowhere else.'
            : 'Welcome to Kinfolio. Start by creating your profile: it holds your encrypted vault, kept in the data folder on this computer and nowhere else.')
        : null,
      h('p', { className: 'muted small' },
        `Each profile has its own encrypted vault ${where()}. If both passphrases are lost, the data cannot be recovered.`),
      form,
      first ? openVaultButton(app, onSignedIn, profiles) : null,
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

/** "My vault is on my other computer": add a profile from a vault file copied over by hand. */
function renderOpenVault(app: HTMLElement, onSignedIn: SignedIn, profiles: ProfileInfo[]): void {
  document.title = 'Open a vault file · Kinfolio';
  const form = buildForm(
    'open-vault',
    [
      {
        name: 'vault',
        label: 'Vault file',
        type: 'file',
        accept: '.json,application/json',
        required: true,
        hint: 'A file ending in .kinfolio.json, from the data folder of Kinfolio on another computer or device.',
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
        else showErrors(el, 'Could not reach Kinfolio');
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
