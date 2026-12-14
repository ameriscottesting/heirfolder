/**
 * Tiny DOM builder. All text goes through textContent, never innerHTML,
 * so values typed into the vault can't inject markup or scripts.
 */

type Child = Node | string | number | null | undefined | false;
type Children = Child | Children[];
type Attrs = Record<string, string | number | boolean | null | undefined | EventListener>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Children[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === null || value === undefined || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === 'style') {
      // Set through the CSSOM: the Content-Security-Policy blocks inline style attributes.
      el.style.cssText = String(value);
    } else if (key === 'className') {
      el.className = String(value);
    } else if (value === true) {
      el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(value));
    }
  }
  for (const child of (children as Child[]).flat(Infinity as 1) as Child[]) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

let tipCount = 0;

/**
 * An info icon with a short explanation (a "toggletip").
 *
 * - Mouse: the explanation shows on hover.
 * - Keyboard: it shows while the icon has focus, and Escape hides it.
 * - Touch: tapping the icon shows or hides it.
 * - Screen readers: the button is named "More info" and the explanation is its description,
 *   so it's read out on focus without having to open anything.
 */
export function infoTip(topic: string, text: string): HTMLElement {
  const id = `tip-${++tipCount}`;
  const bubble = h('span', { className: 'tip-bubble', role: 'tooltip', id }, text);
  const button = h('button', {
    type: 'button',
    className: 'info-tip',
    'aria-label': 'More info',
    'aria-describedby': id,
    'aria-expanded': 'false',
  }, 'i');
  const wrap = h('span', { className: 'tip', 'data-topic': topic }, button, bubble);
  const setOpen = (open: boolean) => {
    wrap.classList.toggle('open', open);
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', (event) => {
    event.preventDefault();
    wrap.classList.remove('dismissed');
    setOpen(!wrap.classList.contains('open'));
  });
  wrap.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    // Hide it even while hovered or focused, until the pointer or focus moves away (WCAG 1.4.13).
    setOpen(false);
    wrap.classList.add('dismissed');
  });
  const reset = () => wrap.classList.remove('dismissed');
  wrap.addEventListener('mouseleave', reset);
  button.addEventListener('blur', () => { reset(); setOpen(false); });
  return wrap;
}

/** A friendly "nothing here yet" panel: what goes here, and (for the owner) how to add it. */
export function emptyState(testId: string, title: string, body: string, ...actions: Node[]): HTMLElement {
  return h('div', { className: 'empty-state', 'data-testid': testId },
    h('p', { className: 'empty-title' }, title),
    h('p', { className: 'muted' }, body),
    actions.length ? h('div', { className: 'actions' }, ...actions) : null,
  );
}

export function mount(target: HTMLElement, ...nodes: Node[]): void {
  target.replaceChildren(...nodes);
}

export interface FieldSpec {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'email' | 'tel' | 'checkbox' | 'multiselect' | 'file';
  /** For a file field: which files to offer, e.g. ".json". */
  accept?: string;
  /** Options with a group are shown under that heading (an <optgroup>), in the order the groups first appear. */
  options?: { value: string; label: string; group?: string }[];
  /** For a long select (every country, every currency): a box above it that narrows the list as you type. */
  filterable?: boolean;
  hint?: string;
  /** A longer explanation behind an info icon next to the label. */
  info?: string;
  required?: boolean;
  step?: string;
  /** Only show this field when the predicate holds for the current form values. */
  showWhen?: (values: FormData) => boolean;
}

/** Builds an accessible form: every input has a <label>, hints and errors are linked via aria-describedby. */
export function buildForm(
  id: string,
  fields: FieldSpec[],
  values: Record<string, unknown>,
  submitLabel: string,
  onSubmit: (data: FormData, form: HTMLFormElement) => void,
  extraActions: Node[] = [],
): HTMLFormElement {
  const form = h('form', { id, className: 'form', novalidate: true });
  for (const f of fields) {
    const inputId = `${id}-${f.name}`;
    const describedBy = [f.hint ? `${inputId}-hint` : '', `${inputId}-error`].filter(Boolean).join(' ');
    const current = values[f.name];
    let control: HTMLElement;
    if (f.type === 'textarea') {
      control = h('textarea', { id: inputId, name: f.name, rows: 4, 'aria-describedby': describedBy }, String(current ?? ''));
    } else if (f.type === 'select' || f.type === 'multiselect') {
      const selected = new Set(Array.isArray(current) ? current.map(String) : [String(current ?? '')]);
      const select = h('select', { id: inputId, name: f.name, multiple: f.type === 'multiselect', 'aria-describedby': describedBy });
      fillOptions(select, f.options ?? [], selected);
      control = f.filterable ? filterableSelect(select, f.label, f.options ?? []) : select;
    } else if (f.type === 'file') {
      control = h('input', { id: inputId, name: f.name, type: 'file', accept: f.accept ?? '', 'aria-describedby': describedBy });
    } else if (f.type === 'checkbox') {
      control = h('input', { id: inputId, name: f.name, type: 'checkbox', checked: Boolean(current), 'aria-describedby': describedBy });
    } else {
      control = h('input', {
        id: inputId,
        name: f.name,
        type: f.type ?? 'text',
        value: current === undefined || current === null ? '' : String(current),
        step: f.step,
        'aria-describedby': describedBy,
      });
    }
    if (f.required) (control.querySelector('select') ?? control).setAttribute('aria-required', 'true');
    const row = h(
      'div',
      { className: `field field-${f.type ?? 'text'}`, 'data-field': f.name },
      // The asterisk sits outside the <label> so the field's accessible name is just its label.
      h('div', { className: 'label-row' },
        h('label', { for: inputId }, f.label),
        f.required ? h('span', { className: 'req', 'aria-hidden': 'true' }, '*') : null,
        f.info ? infoTip(f.label, f.info) : null,
      ),
      f.hint ? h('p', { className: 'hint', id: `${inputId}-hint` }, f.hint) : null,
      control,
      h('p', { className: 'error', id: `${inputId}-error` }),
    );
    form.append(row);
  }
  const refreshVisibility = () => {
    const data = new FormData(form);
    for (const f of fields) {
      if (!f.showWhen) continue;
      const row = form.querySelector<HTMLElement>(`[data-field="${f.name}"]`)!;
      row.hidden = !f.showWhen(data);
    }
  };
  form.addEventListener('change', refreshVisibility);
  refreshVisibility();
  form.append(
    h('div', { className: 'form-summary', role: 'alert', id: `${id}-summary` }),
    h('div', { className: 'actions' }, h('button', { type: 'submit', className: 'primary' }, submitLabel), ...extraActions),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    clearErrors(form);
    onSubmit(new FormData(form), form);
  });
  return form;
}

type Option = { value: string; label: string; group?: string };

/** Puts options into a select, under <optgroup>s where they have groups, keeping the given values selected. */
function fillOptions(select: HTMLSelectElement, options: Option[], selected: Set<string>): void {
  const groups = new Map<string, HTMLOptGroupElement>();
  const nodes: Node[] = [];
  for (const o of options) {
    const option = h('option', { value: o.value, selected: selected.has(o.value) }, o.label);
    if (!o.group) {
      nodes.push(option);
      continue;
    }
    let group = groups.get(o.group);
    if (!group) {
      group = h('optgroup', { label: o.group });
      groups.set(o.group, group);
      nodes.push(group);
    }
    group.append(option);
  }
  select.replaceChildren(...nodes);
}

/**
 * A select with a filter box above it. Typing narrows the options to those whose label contains
 * what was typed (accents and case ignored); the chosen option always stays, so the form value
 * never changes behind your back. The options are rebuilt rather than hidden, because Safari
 * ignores hidden <option>s.
 */
function filterableSelect(select: HTMLSelectElement, label: string, options: Option[]): HTMLElement {
  const fold = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const filter = h('input', {
    type: 'search',
    className: 'select-filter',
    placeholder: 'Type to filter',
    autocomplete: 'off',
    'aria-label': `Filter ${label.toLowerCase()} list`,
    'aria-controls': select.id,
  });
  const count = h('p', { className: 'hint select-count', 'aria-live': 'polite' });
  filter.addEventListener('input', () => {
    const wanted = fold(filter.value.trim());
    const chosen = select.value;
    const shown = options.filter((o) => o.value === chosen || !wanted || fold(o.label).includes(wanted) || fold(o.value) === wanted);
    fillOptions(select, shown, new Set([chosen]));
    count.textContent = wanted ? `${shown.length} of ${options.length} shown` : '';
  });
  // Enter in the filter picks the first match instead of submitting the form.
  filter.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const wanted = fold(filter.value.trim());
    const first = [...select.options].find((o) => fold(o.text).includes(wanted) || fold(o.value) === wanted);
    if (first && first.value !== select.value) {
      select.value = first.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    select.focus();
  });
  return h('div', { className: 'filterable' }, filter, select, count);
}

export function clearErrors(form: HTMLFormElement): void {
  form.querySelectorAll('.error').forEach((e) => (e.textContent = ''));
  form.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid'));
  const summary = form.querySelector('.form-summary');
  if (summary) summary.textContent = '';
}

export function showErrors(form: HTMLFormElement, message: string, fields: Record<string, string> = {}): void {
  form.querySelector('.form-summary')!.textContent = message;
  for (const [name, error] of Object.entries(fields)) {
    const row = form.querySelector(`[data-field="${name}"]`);
    if (!row) continue;
    row.querySelector('.error')!.textContent = error;
    row.querySelector('select, textarea, input:not(.select-filter)')?.setAttribute('aria-invalid', 'true');
  }
  (form.querySelector('[aria-invalid="true"]') as HTMLElement | null)?.focus();
}
