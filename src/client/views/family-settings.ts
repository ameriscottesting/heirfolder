import { api, ApiError } from '../api.js';
import { buildForm, h, infoTip, showErrors } from '../dom.js';
import { MIN_PASSPHRASE_LENGTH } from '../../shared/profiles.js';
import { validateFamilyName, type FamilyPassphraseInfo, type FamilyPassphrases } from '../../shared/family.js';
import type { Ctx } from '../main.js';

/**
 * The "Family passphrases" part of Settings: one passphrase per person who may need the vault, so
 * one person's access can be removed without changing anyone else's.
 */
export function familyPanel(ctx: Ctx): HTMLElement {
  const body = h('div', { 'aria-live': 'polite' }, h('p', { className: 'muted' }, 'Loading family passphrases…'));
  const panel = h('div', { className: 'panel', 'data-testid': 'family-settings' },
    h('h2', {}, 'Family passphrases ',
      infoTip('family passphrases', 'Anyone who signs in with a family passphrase sees a read-only view of this vault. Give each person their own, so you can remove one without changing anyone else’s. Kinfolio cannot recover a forgotten passphrase.')),
    h('p', { className: 'muted small' }, 'Give each person who may need this vault their own passphrase. Removing one doesn’t change anyone else’s.'),
    body,
  );
  api.familyPassphrases().then(
    (list) => body.replaceChildren(...familyList(ctx, list)),
    () => body.replaceChildren(h('p', { className: 'notice warning' }, 'Couldn’t load the family passphrases.')),
  );
  return panel;
}

const dateFormat = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function asPassword(form: HTMLFormElement, name: string): void {
  const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  input.type = 'password';
  input.setAttribute('autocomplete', 'new-password');
}

function familyList(ctx: Ctx, { passphrases, max }: FamilyPassphrases): Node[] {
  const names = (exceptId?: string) => passphrases.filter((p) => p.id !== exceptId && p.confirmed).map((p) => p.name);
  const list = h('ul', { className: 'family-list', 'data-testid': 'family-passphrases' },
    ...passphrases.map((p) => familyRow(ctx, p, passphrases.length, names(p.id))));

  if (passphrases.length >= max) {
    return [list, h('p', { className: 'muted small', 'data-testid': 'family-full' }, `This vault holds up to ${max} family passphrases.`)];
  }

  const addForm = buildForm('add-family', [
    { name: 'name', label: 'Who is it for?', required: true, hint: 'e.g. Maria, or Sister. Only you see this.' },
    { name: 'passphrase', label: 'Their passphrase', required: true, hint: `At least ${MIN_PASSPHRASE_LENGTH} characters, different from every other passphrase.` },
    { name: 'repeat', label: 'Type it again', required: true },
  ], {}, 'Add family passphrase', async (data, el) => {
    const input = { name: String(data.get('name') ?? '').trim(), passphrase: String(data.get('passphrase') ?? '') };
    const errors: Record<string, string> = {};
    const nameError = validateFamilyName(input.name, names());
    if (nameError) errors.name = nameError;
    if (input.passphrase.length < MIN_PASSPHRASE_LENGTH) errors.passphrase = `Use at least ${MIN_PASSPHRASE_LENGTH} characters`;
    else if (String(data.get('repeat') ?? '') !== input.passphrase) errors.repeat = 'The two passphrases don’t match';
    if (Object.keys(errors).length) return showErrors(el, 'Some fields need attention', errors);
    const submit = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    submit.disabled = true;
    try {
      const added = await api.addFamilyPassphrase(input);
      ctx.go('#/settings', `Added a family passphrase for ${added.name}.`);
    } catch (err) {
      if (err instanceof ApiError) showErrors(el, err.message, err.fields);
      else showErrors(el, 'Could not save. Is Kinfolio still running?');
      submit.disabled = false;
    }
  }, [h('button', { type: 'button', onclick: () => { addSection.hidden = true; start.hidden = false; start.focus(); } }, 'Cancel')]);
  asPassword(addForm, 'passphrase');
  asPassword(addForm, 'repeat');
  const start = h('button', { type: 'button' }, 'Add a family passphrase…');
  const addSection = h('div', { hidden: true }, h('h3', {}, 'Add a family passphrase'), addForm);
  start.addEventListener('click', () => {
    start.hidden = true;
    addSection.hidden = false;
    addForm.querySelector('input')!.focus();
  });
  return [list, start, addSection];
}

function familyRow(ctx: Ctx, p: FamilyPassphraseInfo, count: number, otherNames: string[]): HTMLElement {
  const actions = h('div', { className: 'family-actions' });
  const detail = h('div', {});
  const meta = p.confirmed
    ? `Added ${p.addedAt ? dateFormat.format(new Date(p.addedAt)) : ''}`
    : 'Set when this vault was made. Type it once to name it and keep it working when you remove anyone else.';

  const renameButton = h('button', { type: 'button' }, p.confirmed ? 'Rename' : 'Name and confirm');
  const removeButton = h('button', { type: 'button', className: 'danger-outline', disabled: count <= 1 }, 'Remove…');
  if (count <= 1) removeButton.title = 'Your family needs at least one passphrase';
  actions.append(renameButton, removeButton);

  const closeDetail = (focus: HTMLElement) => {
    detail.replaceChildren();
    actions.hidden = false;
    focus.focus();
  };

  renameButton.addEventListener('click', () => {
    const form = buildForm(`rename-family-${p.id}`, [
      { name: 'name', label: 'Who is it for?', required: true },
      ...(p.confirmed ? [] : [{ name: 'passphrase', label: 'The family passphrase', required: true, hint: 'Type it exactly as you set it, to confirm it.' }]),
    ], { name: p.confirmed ? p.name : '' }, p.confirmed ? 'Save name' : 'Confirm', async (data, el) => {
      const input = { name: String(data.get('name') ?? '').trim(), ...(p.confirmed ? {} : { passphrase: String(data.get('passphrase') ?? '') }) };
      const nameError = validateFamilyName(input.name, otherNames);
      if (nameError) return showErrors(el, 'Some fields need attention', { name: nameError });
      try {
        const saved = await api.updateFamilyPassphrase(p.id, input);
        ctx.go('#/settings', p.confirmed ? `Renamed to ${saved.name}.` : `Confirmed the family passphrase for ${saved.name}.`);
      } catch (err) {
        if (err instanceof ApiError) showErrors(el, err.message, err.fields);
        else showErrors(el, 'Could not save. Is Kinfolio still running?');
      }
    }, [h('button', { type: 'button', onclick: () => closeDetail(renameButton) }, 'Cancel')]);
    if (!p.confirmed) {
      const input = form.querySelector<HTMLInputElement>('input[name="passphrase"]')!;
      input.type = 'password';
      input.setAttribute('autocomplete', 'off');
    }
    actions.hidden = true;
    detail.replaceChildren(form);
    form.querySelector('input')!.focus();
  });

  removeButton.addEventListener('click', () => {
    const confirmButton = h('button', { type: 'button', className: 'danger' }, `Remove ${p.name}`);
    const error = h('p', { className: 'error', role: 'alert' });
    confirmButton.addEventListener('click', async () => {
      confirmButton.disabled = true;
      try {
        await api.removeFamilyPassphrase(p.id);
        ctx.go('#/settings', `Removed the family passphrase for ${p.name}.`);
      } catch (err) {
        error.textContent = err instanceof ApiError ? err.message : 'Could not remove it. Is Kinfolio still running?';
        confirmButton.disabled = false;
      }
    });
    actions.hidden = true;
    detail.replaceChildren(h('div', { className: 'danger-zone-confirm' },
      h('p', { className: 'notice warning', role: 'note' },
        h('strong', {}, `${p.name}’s passphrase will stop opening this vault. `),
        'Kinfolio re-locks the vault with a new key, so it won’t open newer copies either. Everyone else’s passphrase keeps working. ',
        'A copy they already saved still opens with it, because nothing can take back a file someone already has.'),
      error,
      h('div', { className: 'actions' },
        confirmButton,
        h('button', { type: 'button', onclick: () => closeDetail(removeButton) }, 'Cancel')),
    ));
    confirmButton.focus();
  });

  return h('li', { className: 'family-item', 'data-testid': 'family-passphrase', 'data-id': p.id },
    h('div', { className: 'family-head' },
      h('div', {},
        h('strong', { className: 'family-name' }, p.name),
        h('p', { className: 'muted small' }, meta)),
      actions),
    detail,
  );
}
