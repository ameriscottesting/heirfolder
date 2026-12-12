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

export function mount(target: HTMLElement, ...nodes: Node[]): void {
  target.replaceChildren(...nodes);
}

export interface FieldSpec {
  name: string;
  label: string;
  type?: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'email' | 'tel' | 'checkbox' | 'multiselect';
  options?: { value: string; label: string }[];
  hint?: string;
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
      control = h(
        'select',
        { id: inputId, name: f.name, multiple: f.type === 'multiselect', 'aria-describedby': describedBy },
        (f.options ?? []).map((o) => h('option', { value: o.value, selected: selected.has(o.value) }, o.label)),
      );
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
    if (f.required) control.setAttribute('aria-required', 'true');
    const row = h(
      'div',
      { className: `field field-${f.type ?? 'text'}`, 'data-field': f.name },
      // The asterisk sits outside the <label> so the field's accessible name is just its label.
      h('div', { className: 'label-row' },
        h('label', { for: inputId }, f.label),
        f.required ? h('span', { className: 'req', 'aria-hidden': 'true' }, '*') : null,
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
    row.querySelector('input, select, textarea')?.setAttribute('aria-invalid', 'true');
  }
  (form.querySelector('[aria-invalid="true"]') as HTMLElement | null)?.focus();
}
