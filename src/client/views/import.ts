import { api, ApiError, importTemplateUrl, type ImportResult } from '../api.js';
import { h } from '../dom.js';
import {
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  IMPORT_ORDER,
  templateFileName,
  toCsv,
  type ImportKind,
  type ImportPreview,
  type ImportRow,
} from '../../shared/import.js';
import { formatMoney } from '../../shared/money.js';
import { CATEGORY_LABELS, type AssetInput, type NumberStyle, type ContactInput, type Country, type DocumentInput, type GuideStepInput } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { countryLabel, humanise, pageHeader } from './common.js';

/** The server refuses request bodies over 1 MB. A CSV of 500 rows is far smaller than that. */
const MAX_FILE_BYTES = 900_000;

interface KindView {
  title: string;
  /** Where the list of these lives, e.g. "#/contacts". */
  back: string;
  backLabel: string;
  intro: string;
  noun: [singular: string, plural: string];
  /** Extra preview columns after Row and Name: heading, then the cell for a row. */
  columns: [string, (row: ImportRow, style: NumberStyle) => string, className?: string][];
}

const country = (row: ImportRow) => (row.item ? countryLabel((row.item as { country: Country }).country) : row.values.country ?? '');

const VIEWS: Record<ImportKind, KindView> = {
  assets: {
    title: 'Import assets & debts',
    back: '#/assets',
    backLabel: 'All assets & debts',
    intro: 'Add many assets and debts at once. You’ll see every row checked before anything is saved. To link items to contacts and documents, import those first.',
    noun: ['item', 'items'],
    columns: [
      ['Type', (r) => (r.item ? CATEGORY_LABELS[(r.item as AssetInput).category] : r.values.category ?? '')],
      ['Country', country],
      ['Value', (r, style) => (r.item ? formatMoney((r.item as AssetInput).valueMinor, (r.item as AssetInput).currency, style) : r.values.value ?? ''), 'num'],
    ],
  },
  contacts: {
    title: 'Import contacts',
    back: '#/contacts',
    backLabel: 'All contacts',
    intro: 'Add your lawyers, accountants, banks and other contacts at once. Import them before your assets, so assets can name them.',
    noun: ['contact', 'contacts'],
    columns: [
      ['Role', (r) => (r.item ? humanise((r.item as ContactInput).role) : r.values.role ?? '')],
      ['Country', country],
      ['Phone or email', (r) => [r.values.phone, r.values.email].filter(Boolean).join(' · ')],
    ],
  },
  documents: {
    title: 'Import documents',
    back: '#/documents',
    backLabel: 'All documents',
    intro: 'Record where all your important papers are at once. Import them before your assets, so assets can name them.',
    noun: ['document', 'documents'],
    columns: [
      ['Type', (r) => (r.item ? humanise((r.item as DocumentInput).type) : r.values.type ?? '')],
      ['Country', country],
      ['Where the original is', (r) => r.values.location ?? ''],
    ],
  },
  steps: {
    title: 'Import family guide steps',
    back: '#/guide',
    backLabel: 'Family guide',
    intro: 'Add the first steps your family should take, in order. Import your contacts first, so each step can name who to call.',
    noun: ['step', 'steps'],
    columns: [
      ['Order', (r) => (r.item ? String((r.item as GuideStepInput).order) : r.values.order ?? ''), 'num'],
      ['Contact', (r) => r.values.contact ?? ''],
    ],
  },
};

/** What each kind is called in the "import in this order" guide, and where its importer is. */
const ORDER_LABELS: Record<ImportKind, [label: string, why: string]> = {
  contacts: ['Contacts', 'so assets and guide steps can name them'],
  documents: ['Documents', 'so assets can name them'],
  assets: ['Assets & debts', 'they can name contacts, documents and what a debt is secured on'],
  steps: ['Family guide steps', 'each can name a contact'],
};
const IMPORT_URL: Record<ImportKind, string> = {
  contacts: '#/contacts/import', documents: '#/documents/import', assets: '#/assets/import', steps: '#/guide/import',
};

/** "Importing everything? Do it in this order", with the current page marked. */
function importOrderGuide(current: ImportKind): HTMLElement {
  return h('nav', { className: 'panel import-order', 'aria-labelledby': 'import-order-heading' },
    h('h2', { id: 'import-order-heading' }, 'Importing everything? Go in this order'),
    h('ol', {}, IMPORT_ORDER.map((kind) => {
      const [label, why] = ORDER_LABELS[kind];
      return h('li', {},
        kind === current
          ? h('strong', { 'aria-current': 'page' }, `${label} (this page)`)
          : h('a', { href: IMPORT_URL[kind] }, label),
        h('span', { className: 'muted' }, `: ${why}.`));
    })),
    h('p', { className: 'muted small' }, 'Each kind has its own template. Names must match exactly (letter case aside) for links to work.'),
  );
}

/** A CSV of the rows that were skipped, with the template's headings and a "Problems" column, to fix and import again. */
function skippedCsv(kind: ImportKind, skipped: ImportResult['skipped']): string {
  const columns = IMPORT_COLUMNS[kind];
  return toCsv([
    [...columns.map((c) => c.header), 'Problems'],
    ...skipped.map((r) => [
      ...columns.map((c) => r.values[c.key] ?? ''),
      r.errors.map((e) => `${e.column}: ${e.message}`).join(' | '),
    ]),
  ]);
}

const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

export function renderImport(ctx: Ctx, kind: ImportKind): HTMLElement {
  const view = VIEWS[kind];
  let csv = '';
  const resultArea = h('div', { className: 'import-result', 'aria-live': 'polite' });

  const fileInput = h('input', { id: 'import-file', type: 'file', accept: '.csv,text/csv', 'aria-describedby': 'import-file-hint' });

  /** After an import that skipped rows: what happened, and the skipped rows to fix. */
  const showSkipped = (result: ImportResult) => {
    result.skipped.sort((a, b) => a.row - b.row);
    const file = `heirfolder-${kind}-skipped-rows.csv`;
    // A byte-order mark, like the template, so Excel keeps accented names intact.
    const url = URL.createObjectURL(new Blob([`\uFEFF${skippedCsv(kind, result.skipped)}`], { type: 'text/csv' }));
    resultArea.replaceChildren(
      h('p', { className: 'flash', role: 'status', 'data-testid': 'import-done' },
        `Imported ${count(result.imported, view.noun)}. Skipped ${count(result.skipped.length, ['row', 'rows'])} with problems.`),
      h('div', { className: 'panel', 'data-testid': 'import-skipped' },
        h('h2', {}, 'Rows that were skipped'),
        h('p', {}, 'Nothing from these rows was saved. Download them, fix the problems in your spreadsheet app, then choose that file here to import just those rows. ',
          'The rows already imported aren’t in it, so they won’t be refused as duplicates.'),
        h('ul', { className: 'error-list' }, result.skipped.map((r) => h('li', {},
          h('strong', {}, `Row ${r.row}${r.values.name || r.values.title ? ` (${r.values.name || r.values.title})` : ''}: `),
          r.errors.map((e) => `${e.column}: ${e.message}`).join(' ')))),
        h('div', { className: 'actions' },
          h('a', { href: url, download: file, className: 'button' }, 'Download the skipped rows (CSV)'),
          h('a', { href: view.back, className: 'button primary' }, `Go to ${view.backLabel.replace(/^All (.)/, (_, c: string) => c.toUpperCase())}`),
        ),
      ),
    );
    fileInput.value = '';
    csv = '';
  };

  const show = (preview: ImportPreview, problem = '') => {
    const ready = preview.fileErrors.length === 0 && preview.errorCount === 0 && preview.validCount > 0;
    const partial = preview.fileErrors.length === 0 && preview.errorCount > 0 && preview.validCount > 0;
    const summary = preview.fileErrors.length
      ? 'This file can’t be imported yet.'
      : ready
        ? `${preview.validCount} ${preview.validCount === 1 ? 'row is' : 'rows are'} ready to import.`
        : `${preview.errorCount} of ${preview.rows.length} rows need fixing.`;

    const doImport = async (button: HTMLButtonElement, skipInvalid: boolean) => {
      resultArea.querySelectorAll('button').forEach((b) => (b.disabled = true));
      button.textContent = 'Importing…';
      try {
        const done = await api.importRecords(kind, csv, skipInvalid);
        if (done.skipped.length) showSkipped(done);
        else ctx.go(view.back, `Imported ${count(done.imported, view.noun)}.`);
      } catch (err) {
        // The vault may have changed since the preview (e.g. something with the same name was added).
        const body = err instanceof ApiError ? (err.body as { preview?: ImportPreview } | undefined) : undefined;
        if (body?.preview) show(body.preview, err instanceof ApiError ? err.message : '');
        else show(preview, 'Could not import. Is HeirFolder still running?');
      }
    };
    const importButton = h('button', { type: 'button', className: 'primary' }, `Import ${count(preview.validCount, view.noun)}`);
    importButton.addEventListener('click', () => void doImport(importButton, false));
    const skipButton = h('button', { type: 'button' },
      `Import the ${count(preview.validCount, view.noun)} that ${preview.validCount === 1 ? 'is' : 'are'} ready, skip ${count(preview.errorCount, ['row', 'rows'])}`);
    skipButton.addEventListener('click', () => void doImport(skipButton, true));

    const parts: (Node | null)[] = [
      problem ? h('p', { className: 'error', role: 'alert' }, problem) : null,
      h('p', { className: ready ? 'notice' : 'notice warning', 'data-testid': 'import-summary' }, summary),
      partial
        ? h('div', { className: 'panel import-choice', 'data-testid': 'import-choice' },
          h('h2', {}, 'What would you like to do?'),
          h('ul', {},
            h('li', {}, h('strong', {}, 'Fix and choose again (recommended): '),
              'fix the rows below in your spreadsheet, save it as CSV and choose it here. Everything is then imported together.'),
            h('li', {}, h('strong', {}, 'Or import what’s ready now: '),
              `the ${count(preview.validCount, view.noun)} marked Ready are saved and the rest are left out. You can download the skipped rows afterwards to fix and import on their own.`),
          ),
          h('div', { className: 'actions' }, skipButton),
        )
        : null,
      preview.fileErrors.length
        ? h('ul', { className: 'error-list', 'data-testid': 'import-file-errors' }, preview.fileErrors.map((e) => h('li', {}, e)))
        : null,
      preview.ignoredColumns.length
        ? h('p', { className: 'muted small', 'data-testid': 'import-ignored' },
          `Ignored ${preview.ignoredColumns.length === 1 ? 'column' : 'columns'}: ${preview.ignoredColumns.join(', ')}.`)
        : null,
      preview.rows.length ? previewTable(preview, view, ctx.vault.settings.numberStyle ?? 'dot') : null,
      ready ? h('div', { className: 'actions' }, importButton) : null,
    ];
    resultArea.replaceChildren(...parts.filter((p): p is Node => p !== null));
  };

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    resultArea.replaceChildren();
    csv = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      resultArea.replaceChildren(h('p', { className: 'error', role: 'alert' }, `That file is too big. Import at most ${IMPORT_MAX_ROWS} rows at a time.`));
      return;
    }
    csv = await file.text();
    try {
      show(await api.previewImport(kind, csv));
    } catch (err) {
      resultArea.replaceChildren(h('p', { className: 'error', role: 'alert' },
        err instanceof ApiError ? err.message : 'Could not check the file. Is HeirFolder still running?'));
    }
  });

  return h('section', {},
    h('p', {}, h('a', { href: view.back }, `← ${view.backLabel}`)),
    pageHeader(view.title, view.intro),
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, '1. Fill in the template'),
        h('p', {}, `Open it in Excel, Google Sheets or Numbers. Add one row per ${view.noun[0]}, then save or download it as CSV.`),
        h('p', {}, h('a', { href: importTemplateUrl(kind), download: templateFileName(kind), className: 'button' }, 'Download the template (CSV)')),
        h('details', {},
          h('summary', {}, 'What goes in each column'),
          h('table', { className: 'table compact', 'aria-label': 'Template columns' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Column'), h('th', { scope: 'col' }, 'What to enter'))),
            h('tbody', {}, IMPORT_COLUMNS[kind].map((c) => h('tr', {},
              h('th', { scope: 'row' }, c.header, c.required ? ' (required)' : ''),
              h('td', {}, c.help),
            ))),
          ),
        ),
      ),
      h('div', { className: 'panel' },
        h('h2', {}, '2. Check and import'),
        h('div', { className: 'field' },
          h('div', { className: 'label-row' }, h('label', { for: 'import-file' }, 'Spreadsheet file (CSV)')),
          h('p', { className: 'hint', id: 'import-file-hint' },
            `Up to ${IMPORT_MAX_ROWS} rows.${kind === 'assets' ? ' Dates as YYYY-MM-DD.' : ''} Rows whose name starts with # are skipped. `
            + 'If some rows have problems, you can fix them or import the rest without them.'),
          fileInput,
        ),
      ),
    ),
    resultArea,
    importOrderGuide(kind),
  );
}

function previewTable(preview: ImportPreview, view: KindView, style: NumberStyle): HTMLElement {
  return h('div', { className: 'table-wrap' },
    h('table', { className: 'table', 'aria-label': 'Rows to import' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Row'),
        h('th', { scope: 'col' }, 'Name'),
        view.columns.map(([heading, , className]) => h('th', { scope: 'col', className }, heading)),
        h('th', { scope: 'col' }, 'Check'),
      )),
      h('tbody', {}, preview.rows.map((row) => h('tr', { className: row.errors.length ? 'has-errors' : '' },
        h('td', {}, String(row.row)),
        h('th', { scope: 'row' }, row.values.name || row.values.title || '(no name)'),
        view.columns.map(([, cell, className]) => h('td', { className }, cell(row, style))),
        h('td', {},
          row.errors.length
            ? h('ul', { className: 'error-list' }, row.errors.map((e) => h('li', {}, h('strong', {}, `${e.column}: `), e.message)))
            : h('span', { className: 'tag ok' }, 'Ready'),
        ),
      ))),
    ),
  );
}
