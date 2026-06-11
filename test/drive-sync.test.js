const assert = require('node:assert/strict');
const test = require('node:test');

const {
  GOOGLE_DOC_MIME_TYPE,
  GOOGLE_SHEET_MIME_TYPE,
  addIdSuffix,
  buildFilePlans,
  getFileSyncSpec,
  renderDocumentMarkdown,
  sanitizePathSegment,
  slugify
} = require('../src/drive-sync');

test('plans Docs as Markdown, Sheets as XLSX, and raw files as downloads', () => {
  assert.deepEqual(getFileSyncSpec({ name: 'Meeting Notes', mimeType: GOOGLE_DOC_MIME_TYPE }), {
    mode: 'markdown',
    fileName: 'meeting-notes.md',
    sourceKind: 'google_doc'
  });
  assert.equal(
    getFileSyncSpec({ name: 'Budget 2026', mimeType: GOOGLE_SHEET_MIME_TYPE }).fileName,
    'budget-2026.xlsx'
  );
  assert.deepEqual(getFileSyncSpec({ name: 'Proposal.pdf', mimeType: 'application/pdf' }), {
    mode: 'download',
    fileName: 'Proposal.pdf',
    sourceKind: 'raw_file'
  });
});

test('skips unsupported Google-native file types', () => {
  assert.equal(
    getFileSyncSpec({
      name: 'Deck',
      mimeType: 'application/vnd.google-apps.presentation'
    }),
    null
  );
});

test('sanitizes and suffixes paths predictably', () => {
  assert.equal(slugify('P&L 2026'), 'p-l-2026');
  assert.equal(sanitizePathSegment('Bad / Name?.pdf'), 'Bad - Name-.pdf');
  assert.equal(addIdSuffix('notes.md', 'abcdefghi'), 'notes--abcdefgh.md');
});

test('builds duplicate file plans with stable ID suffixes', () => {
  const warnings = [];
  const plans = buildFilePlans(
    [
      { id: 'aaa111111', name: 'Notes', mimeType: GOOGLE_DOC_MIME_TYPE },
      { id: 'bbb222222', name: 'Notes', mimeType: GOOGLE_DOC_MIME_TYPE }
    ],
    ['Nested'],
    warnings
  );

  assert.deepEqual(
    plans.map((plan) => plan.relativePath),
    ['Nested/notes--aaa11111.md', 'Nested/notes--bbb22222.md']
  );
  assert.deepEqual(warnings, []);
});

test('renders simple Google Docs content to Markdown', () => {
  const markdown = renderDocumentMarkdown({
    body: {
      content: [
        {
          paragraph: {
            paragraphStyle: { namedStyleType: 'TITLE' },
            elements: [{ textRun: { content: 'Title\n', textStyle: {} } }]
          }
        },
        {
          paragraph: {
            elements: [{ textRun: { content: 'Body text\n', textStyle: { bold: true } } }]
          }
        }
      ]
    }
  });

  assert.equal(markdown, '# Title\n\n**Body text**');
});
