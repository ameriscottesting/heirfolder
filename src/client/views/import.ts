import { api, ApiError, IMPORT_TEMPLATE_URL } from '../api.js';
import { h } from '../dom.js';
import { IMPORT_COLUMNS, IMPORT_MAX_ROWS, TEMPLATE_FILE_NAME, type ImportPreview } from '../../shared/asset-import.js';
import { formatMoney } from '../../shared/money.js';
import { CATEGORY_LABELS } from '../../shared/types.js';
import type { Ctx } from '../main.js';
import { countryLabel, pageHeader } from './common.js';

/** The server refuses request bodies over 1 MB. A CSV of 500 rows is far smaller than that. */
const MAX_FILE_BYTES = 900_000;

export function renderImport(ctx: Ctx): HTMLElement {
  let csv = '';
  const result = h('div', { className: 'import-result', 'aria-live': 'polite' });

  const fileInput = h('input', {
    id: 'import-file',
    type: 'file',
    accept: '.csv,text/csv',
    'aria-describedby': 'import-file-hint',
  });

  const show = (preview: ImportPreview, problem = '') => {
    const ready = preview.fileErrors.length === 0 && preview.errorCount === 0 && preview.validCount > 0;
    const summary = preview.fileErrors.length
      ? 'This file can’t be imported yet.'
      : ready
        ? `${preview.validCount} ${preview.validCount === 1 ? 'row is' : 'rows are'} ready to import.`
        : `${preview.errorCount} of ${preview.rows.length} rows need fixing. Nothing is imported until every row is right: fix them in your spreadsheet, save it as CSV again and choose it here.`;

    const importButton = h('button', { type: 'button', className: 'primary' },
      `Import ${preview.validCount} ${preview.validCount === 1 ? 'item' : 'items'}`);
    importButton.addEventListener('click', async () => {
      importButton.disabled = true;
      importButton.textContent = 'Importing…';
      try {
        const { imported } = await api.importAssets(csv);
        ctx.go('#/assets', `Imported ${imported} ${imported === 1 ? 'item' : 'items'}.`);
      } catch (err) {
        // The vault may have changed since the preview (e.g. an item with the same name was added).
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
      preview.rows.length ? previewTable(preview) : null,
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
      result.replaceChildren(h('p', { className: 'error', role: 'alert' }, 'That file is too big. Import at most 500 rows at a time.'));
      return;
    }
    csv = await file.text();
    try {
      show(await api.previewImport(csv));
    } catch (err) {
      result.replaceChildren(h('p', { className: 'error', role: 'alert' },
        err instanceof ApiError ? err.message : 'Could not check the file. Is Kinfolio still running?'));
    }
  });

  return h('section', {},
    h('p', {}, h('a', { href: '#/assets' }, '← All assets & debts')),
    pageHeader('Import from a spreadsheet',
      'Add many assets and debts at once. You’ll see every row checked before anything is saved.'),
    h('div', { className: 'two-col' },
      h('div', { className: 'panel' },
        h('h2', {}, '1. Fill in the template'),
        h('p', {}, 'Open it in Excel, Google Sheets or Numbers. Add one row per item, then save or download it as CSV.'),
        h('p', {}, h('a', { href: IMPORT_TEMPLATE_URL, download: TEMPLATE_FILE_NAME, className: 'button' }, 'Download the template (CSV)')),
        h('details', {},
          h('summary', {}, 'What goes in each column'),
          h('table', { className: 'table compact', 'aria-label': 'Template columns' },
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Column'), h('th', { scope: 'col' }, 'What to enter'))),
            h('tbody', {}, IMPORT_COLUMNS.map((c) => h('tr', {},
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
            `Up to ${IMPORT_MAX_ROWS} rows. Dates as YYYY-MM-DD. Rows whose name starts with # are skipped.`),
          fileInput,
        ),
      ),
    ),
    result,
  );
}

function previewTable(preview: ImportPreview): HTMLElement {
  return h('div', { className: 'table-wrap' },
    h('table', { className: 'table', 'aria-label': 'Rows to import' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Row'), h('th', { scope: 'col' }, 'Name'), h('th', { scope: 'col' }, 'Type'),
        h('th', { scope: 'col' }, 'Country'), h('th', { scope: 'col', className: 'num' }, 'Value'), h('th', { scope: 'col' }, 'Check'),
      )),
      h('tbody', {}, preview.rows.map((row) => {
        const { item, values } = row;
        return h('tr', { className: row.errors.length ? 'has-errors' : '' },
          h('td', {}, String(row.row)),
          h('th', { scope: 'row' }, values.name || '(no name)'),
          h('td', {}, item ? CATEGORY_LABELS[item.category] : values.category ?? ''),
          h('td', {}, item ? countryLabel(item.country) : values.country ?? ''),
          h('td', { className: 'num' }, item ? formatMoney(item.valueMinor, item.currency) : values.value ?? ''),
          h('td', {},
            row.errors.length
              ? h('ul', { className: 'error-list' }, row.errors.map((e) => h('li', {}, h('strong', {}, `${e.column}: `), e.message)))
              : h('span', { className: 'tag ok' }, 'Ready'),
          ),
        );
      })),
    ),
  );
}
