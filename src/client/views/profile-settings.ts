import { api, ApiError } from '../api.js';
import { buildForm, h, showErrors } from '../dom.js';
import { confirmsName, validateProfileName } from '../../shared/profiles.js';
import type { Ctx } from '../main.js';

/**
 * The "Profile" part of Settings: rename the tile, or delete the profile and its vault.
 * Only the owner reaches Settings, and the server checks again.
 */
export function profilePanel(ctx: Ctx): HTMLElement {
  const profile = ctx.session.profile;

  const renameForm = buildForm('rename-profile', [
    {
      name: 'name',
      label: 'Profile name',
      required: true,
      hint: 'The name on this profile’s tile on the launch screen.',
      info: 'Anyone who opens HeirFolder on this computer can see this name, before signing in. Your own name inside the vault is "Your name" under Preferences.',
    },
  ], { name: profile.name }, 'Rename profile', async (data, el) => {
    const name = String(data.get('name') ?? '').trim();
    // Catch the obvious mistakes in the browser too (the server has the final say on duplicates).
    const error = name === profile.name ? 'That is already the name' : validateProfileName(name, []);
    if (error) return showErrors(el, 'Some fields need attention', { name: error });
    try {
      const renamed = await api.renameProfile(profile.id, name);
      ctx.session.profile = renamed;
      ctx.go('#/settings', `Profile renamed to ${renamed.name}.`);
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save. Is HeirFolder still running?');
    }
  });
  return h('div', { className: 'panel', 'data-testid': 'profile-settings' },
    h('h2', {}, 'Profile'),
    renameForm,
    deleteProfileSection(ctx),
  );
}

function deleteProfileSection(ctx: Ctx): HTMLElement {
  const profile = ctx.session.profile;
  const start = h('button', { type: 'button', className: 'danger-outline' }, 'Delete this profile…');

  const form = buildForm('delete-profile', [
    {
      name: 'confirmName',
      label: `Type ${profile.name} to confirm`,
      required: true,
    },
    {
      name: 'ownerPassphrase',
      label: 'Your passphrase',
      required: true,
      hint: 'The owner passphrase. The family passphrase can’t delete a profile.',
    },
  ], {}, 'Delete profile and vault for good', async (data, el) => {
    const input = {
      confirmName: String(data.get('confirmName') ?? ''),
      ownerPassphrase: String(data.get('ownerPassphrase') ?? ''),
    };
    if (!confirmsName(input.confirmName, profile.name)) {
      return showErrors(el, 'Some fields need attention', { confirmName: `Type ${profile.name} to confirm` });
    }
    const submit = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.disabled = true;
    try {
      await api.deleteProfile(profile.id, input);
      ctx.signedOut(`Deleted the profile ${profile.name} and its vault.`);
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not delete. Is HeirFolder still running?');
      submit.disabled = false;
    }
  }, [h('button', { type: 'button', onclick: () => { confirm.hidden = true; start.hidden = false; start.focus(); } }, 'Cancel')]);
  const passphrase = form.querySelector<HTMLInputElement>('[name="ownerPassphrase"]')!;
  passphrase.type = 'password';
  passphrase.setAttribute('autocomplete', 'current-password');
  form.querySelector<HTMLButtonElement>('button[type="submit"]')!.className = 'danger';

  const confirm = h('div', { className: 'danger-zone-confirm', hidden: true },
    h('p', { className: 'notice warning', role: 'note' },
      h('strong', {}, 'This can’t be undone. '),
      `Deleting ${profile.name} deletes its encrypted vault file from this computer: every asset, contact, document and guide step in it. `,
      'Anyone signed in to it, including family, is signed out. A backup copy of the data folder is the only way back.'),
    form,
  );
  start.addEventListener('click', () => {
    start.hidden = true;
    confirm.hidden = false;
    form.querySelector('input')!.focus();
  });

  return h('section', { className: 'danger-zone', 'aria-labelledby': 'delete-profile-heading' },
    h('h3', { id: 'delete-profile-heading' }, 'Delete this profile'),
    h('p', { className: 'muted small' }, 'Removes this profile’s tile and its vault. Other profiles are not affected.'),
    start,
    confirm,
  );
}
