const assert = require('node:assert/strict');
const test = require('node:test');

const {
  extractDriveFileId,
  extractDriveFolderId,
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
