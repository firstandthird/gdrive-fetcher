const assert = require('node:assert/strict');
const test = require('node:test');

const {
  extractDriveFileId,
  extractDriveFolderId,
  normalizeEmailSyncs,
  normalizeFileSyncs,
  normalizeFolderSyncs
} = require('../src/config');

test('extracts Drive file IDs from Docs URLs and raw IDs', () => {
  assert.equal(
    extractDriveFileId('https://docs.google.com/spreadsheets/d/abc_123-XYZ/edit'),
    'abc_123-XYZ'
  );
  assert.equal(extractDriveFileId('https://drive.google.com/open?id=file123'), 'file123');
  assert.equal(extractDriveFileId('raw-id'), 'raw-id');
});

test('extracts Drive folder IDs from folder URLs and raw IDs', () => {
  assert.equal(
    extractDriveFolderId('https://drive.google.com/drive/folders/folder_123-XYZ'),
    'folder_123-XYZ'
  );
  assert.equal(extractDriveFolderId('folder-id'), 'folder-id');
});

test('normalizes enabled file targets with defaults', () => {
  const targets = normalizeFileSyncs(
    {
      fileSyncs: [
        {
          key: 'sheet',
          name: 'Sheet',
          fileId: 'https://docs.google.com/spreadsheets/d/file123/edit',
          outputPath: 'data/Sheet.xlsx'
        },
        {
          key: 'disabled',
          name: 'Disabled',
          enabled: false,
          outputPath: 'data/Disabled.xlsx'
        }
      ]
    },
    '/repo'
  );

  assert.deepEqual(targets, [
    {
      key: 'sheet',
      name: 'Sheet',
      enabled: true,
      once: false,
      outputPath: 'data/Sheet.xlsx',
      absoluteOutputPath: '/repo/data/Sheet.xlsx',
      fileId: 'file123',
      type: 'file'
    }
  ]);
});

test('normalizes folder targets with recursive default', () => {
  const targets = normalizeFolderSyncs(
    {
      folderSyncs: [
        {
          key: 'notes',
          name: 'Notes',
          driveFolderId: 'https://drive.google.com/drive/folders/folder123',
          outputDir: 'notes'
        }
      ]
    },
    '/repo'
  );

  assert.equal(targets[0].recursive, true);
  assert.equal(targets[0].driveFolderId, 'folder123');
  assert.equal(targets[0].absoluteOutputDir, '/repo/notes');
});

test('rejects duplicate keys within each target type', () => {
  assert.throws(
    () =>
      normalizeFileSyncs({
        fileSyncs: [
          { key: 'same', name: 'One', fileId: 'one', outputPath: 'one.md' },
          { key: 'same', name: 'Two', fileId: 'two', outputPath: 'two.md' }
        ]
      }),
    /Duplicate sync key "same"/
  );
});

test('rejects placeholder IDs for enabled targets', () => {
  assert.throws(
    () =>
      normalizeFolderSyncs({
        folderSyncs: [
          {
            key: 'notes',
            name: 'Notes',
            driveFolderId: 'PASTE_FOLDER_ID',
            outputDir: 'notes'
          }
        ]
      }),
    /placeholder/
  );
});

test('normalizes email targets with defaults', () => {
  const targets = normalizeEmailSyncs(
    {
      emailSyncs: [
        {
          key: 'sales',
          name: 'Sales',
          query: 'label:sales newer_than:1y',
          outputDir: 'emails/sales'
        },
        {
          key: 'disabled',
          name: 'Disabled',
          enabled: false,
          outputDir: 'emails/disabled'
        }
      ]
    },
    '/repo'
  );

  assert.deepEqual(targets, [
    {
      key: 'sales',
      name: 'Sales',
      enabled: true,
      query: 'label:sales newer_than:1y',
      outputDir: 'emails/sales',
      absoluteOutputDir: '/repo/emails/sales',
      format: 'eml',
      maxResults: null,
      type: 'email'
    }
  ]);
});

test('normalizes markdown email targets with max results', () => {
  const targets = normalizeEmailSyncs(
    {
      emailSyncs: [
        {
          key: 'sales',
          name: 'Sales',
          query: 'from:sales@example.com',
          outputDir: 'emails/sales',
          format: 'md',
          maxResults: 25
        }
      ]
    },
    '/repo'
  );

  assert.equal(targets[0].format, 'md');
  assert.equal(targets[0].maxResults, 25);
});

test('rejects invalid email target format and max results', () => {
  assert.throws(
    () =>
      normalizeEmailSyncs({
        emailSyncs: [
          {
            key: 'sales',
            name: 'Sales',
            query: 'label:sales',
            outputDir: 'emails/sales',
            format: 'pdf'
          }
        ]
      }),
    /format must be "eml" or "md"/
  );

  assert.throws(
    () =>
      normalizeEmailSyncs({
        emailSyncs: [
          {
            key: 'sales',
            name: 'Sales',
            query: 'label:sales',
            outputDir: 'emails/sales',
            maxResults: 0
          }
        ]
      }),
    /maxResults must be a positive integer/
  );
});

test('rejects missing query for enabled email targets', () => {
  assert.throws(
    () =>
      normalizeEmailSyncs({
        emailSyncs: [
          {
            key: 'sales',
            name: 'Sales',
            outputDir: 'emails/sales'
          }
        ]
      }),
    /query must be set/
  );
});
