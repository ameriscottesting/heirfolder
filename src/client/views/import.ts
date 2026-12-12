import { api, ApiError, importTemplateUrl } from '../api.js';
import { h } from '../dom.js';
import {
  IMPORT_COLUMNS,
  IMPORT_MAX_ROWS,
  templateFileName,
  type ImportKind,
  type ImportPreview,
  type ImportRow,
} from '../../shared/import.js';
import { formatMoney } from '../../shared/money.js';
import { CATEGORY_LABELS, type AssetInput, type ContactInput, type Country, type DocumentInput } from '../../shared/types.js';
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
  columns: [string, (row: ImportRow) => string, className?: string][];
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
      ['Value', (r) => (r.item ? formatMoney((r.item as AssetInput).valueMinor, (r.item as AssetInput).currency) : r.values.value ?? ''), 'num'],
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
};

const count = (n: number, [one, many]: [string, string]) => `${n} ${n === 1 ? one : many}`;

export function renderImport(ctx: Ctx, kind: ImportKind): HTMLElement {
  const view = VIEWS[kind];
  let csv = '';
  const result = h('div', { className: 'import-result', 'aria-live': 'polite' });

  const fileInput = h('input', { id: 'import-file', type: 'file', accept: '.csv,text/csv', 'aria-describedby': 'import-file-hint' });

  const show = (preview: ImportPreview, problem = '') => {
    const ready = preview.fileErrors.length === 0 && preview.errorCount === 0 && preview.validCount > 0;
    const summary = preview.fileErrors.length
      ? 'This file can’t be imported yet.'
      : ready
        ? `${preview.validCount} ${preview.validCount === 1 ? 'row is' : 'rows are'} ready to import.`
        : `${preview.errorCount} of ${preview.rows.length} rows need fixing. Nothing is imported until every row is right: fix them in your spreadsheet, save it as CSV again and choose it here.`;

    const importButton = h('button', { type: 'button', className: 'primary' }, `Import ${count(preview.validCount, view.noun)}`);
    importButton.addEventListener('click', async () => {
      importButton.disabled = true;
      importButton.textContent = 'Importing…';
      try {
        const { imported } = await api.importRecords(kind, csv);
        ctx.go(view.back, `Imported ${count(imported, view.noun)}.`);
      } catch (err) {
        // The vault may have changed since the preview (e.g. something with the same name was added).
        const body = err instanceof ApiError ? (err.body as { preview?: ImportPreview } | undefined) : undefined;
        if (body?.preview) show(body.preview, err instanceof ApiError ? err.message : '');
        else show(preview, 'Could not import. Is Kinfolio still running?');
      }
    });

    const parts: (Node | null)[] = [
      problem ? h('p', { className: 'error', role: 'alert' }, problem) : null,
      h('p', { className: ready ? 'notice' : 'notice warning', 'data-testid': 'import-summary' }, summary),
      preview.fileErrors.length
        ? h('ul', { className: 'error-list', 'data-testid': 'import-file-errors' }, preview.fileErrors.map((e) => h('li', {}, e)))
        : null,
      preview.ignoredColumns.length
        ? h('p', { className: 'muted small', 'data-testid': 'import-ignored' },
          `Ignored ${preview.ignoredColumns.length === 1 ? 'column' : 'columns'}: ${preview.ignoredColumns.join(', ')}.`)
        : null,
      preview.rows.length ? previewTable(preview, view) : null,
      ready ? h('div', { className: 'actions' }, importButton) : null,
    ];
    result.replaceChildren(...parts.filter((p): p is Node => p !== null));
  };

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    result.replaceChildren();
    csv = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      result.replaceChildren(h('p', { className: 'error', role: 'alert' }, `That file is too big. Import at most ${IMPORT_MAX_ROWS} rows at a time.`));
      return;
    }
    csv = await file.text();
    try {
      show(await api.previewImport(kind, csv));
    } catch (err) {
      result.replaceChildren(h('p', { className: 'error', role: 'alert' },
        err instanceof ApiError ? err.message : 'Could not check the file. Is Kinfolio still running?'));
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
            `Up to ${IMPORT_MAX_ROWS} rows.${kind === 'assets' ? ' Dates as YYYY-MM-DD.' : ''} Rows whose name starts with # are skipped.`),
          fileInput,
        ),
      ),
    ),
    result,
  );
}

function previewTable(preview: ImportPreview, view: KindView): HTMLElement {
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
        view.columns.map(([, cell, className]) => h('td', { className }, cell(row))),
        h('td', {},
          row.errors.length
            ? h('ul', { className: 'error-list' }, row.errors.map((e) => h('li', {}, h('strong', {}, `${e.column}: `), e.message)))
            : h('span', { className: 'tag ok' }, 'Ready'),
        ),
      ))),
    ),
  );
}
