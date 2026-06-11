const fs = require('node:fs/promises');
const path = require('node:path');
const { createWriteStream } = require('node:fs');
const { pipeline } = require('node:stream/promises');

const DOCS_READONLY_SCOPE = 'https://www.googleapis.com/auth/documents.readonly';
const DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const GOOGLE_FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';
const GOOGLE_DOC_MIME_TYPE = 'application/vnd.google-apps.document';
const GOOGLE_SHEET_MIME_TYPE = 'application/vnd.google-apps.spreadsheet';
const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DEFAULT_FOLDER_SYNC_STATE_FILE_NAME = '.gdrive-fetcher-sync-state.json';
const DEFAULT_FILE_SYNC_STATE_FILE_NAME = '.gdrive-fetcher-file-state.json';
const DOC_SOURCE_KIND = 'google_doc';
const SHEET_SOURCE_KIND = 'google_sheet';
const RAW_SOURCE_KIND = 'raw_file';

function slugify(value) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'untitled';
}

function sanitizePathSegment(value) {
  const sanitized = value
    .normalize('NFKC')
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/g, '');

  return sanitized || 'untitled';
}

function splitExtension(fileName) {
  const extension = path.extname(fileName);
  if (!extension) {
    return { baseName: fileName, extension: '' };
  }

  return { baseName: fileName.slice(0, -extension.length), extension };
}

function addIdSuffix(fileName, id) {
  const { baseName, extension } = splitExtension(fileName);
  return `${baseName}--${id.slice(0, 8)}${extension}`;
}

function isGoogleNative(mimeType) {
  return typeof mimeType === 'string' && mimeType.startsWith('application/vnd.google-apps.');
}

function getFileSyncSpec(file) {
  if (file.mimeType === GOOGLE_DOC_MIME_TYPE) {
    return {
      mode: 'markdown',
      fileName: `${slugify(file.name)}.md`,
      sourceKind: DOC_SOURCE_KIND
    };
  }

  if (file.mimeType === GOOGLE_SHEET_MIME_TYPE) {
    return {
      mode: 'export',
      fileName: `${slugify(file.name)}.xlsx`,
      sourceKind: SHEET_SOURCE_KIND,
      exportMimeType: XLSX_MIME_TYPE
    };
  }

  if (isGoogleNative(file.mimeType)) {
    return null;
  }

  return {
    mode: 'download',
    fileName: sanitizePathSegment(file.name),
    sourceKind: RAW_SOURCE_KIND
  };
}

async function listFolderChildren(drive, folderId) {
  const children = [];
  let pageToken;

  do {
    const response = await drive.files.list({
      q: [`'${folderId}' in parents`, 'trashed = false'].join(' and '),
      fields:
        'nextPageToken, files(id, name, mimeType, modifiedTime, webViewLink, md5Checksum, size)',
      orderBy: 'folder,name_natural',
      pageSize: 1000,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      pageToken
    });

    children.push(...(response.data.files || []));
    pageToken = response.data.nextPageToken || null;
  } while (pageToken);

  return children;
}

async function loadDriveFile(drive, fileId) {
  const response = await drive.files.get({
    fileId,
    fields: 'id, name, mimeType, modifiedTime, webViewLink, md5Checksum, size',
    supportsAllDrives: true
  });

  return response.data;
}

function escapeMarkdownText(text) {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([`*_{}\[\]()#+.!|>~-])/g, '\\$1');
}

function escapeTableCell(text) {
  return text.replace(/\|/g, '\\|');
}

function applyInlineStyles(text, style) {
  let formatted = text;

  if (style.bold) {
    formatted = `**${formatted}**`;
  }
  if (style.italic) {
    formatted = `*${formatted}*`;
  }
  if (style.strikethrough) {
    formatted = `~~${formatted}~~`;
  }
  if (style.link?.url) {
    formatted = `[${formatted}](${style.link.url})`;
  }

  return formatted;
}

function renderParagraphElements(elements) {
  const parts = [];

  for (const element of elements || []) {
    if (element.textRun) {
      const content = element.textRun.content.replace(/\n/g, '');
      if (!content) {
        continue;
      }

      parts.push(applyInlineStyles(escapeMarkdownText(content), element.textRun.textStyle || {}));
      continue;
    }

    if (element.inlineObjectElement) {
      parts.push('[Embedded object]');
      continue;
    }

    if (element.horizontalRule) {
      parts.push('---');
    }
  }

  return parts.join('').trim();
}

function getListPrefix(paragraph, document) {
  const nestingLevel = paragraph.bullet?.nestingLevel || 0;
  const listId = paragraph.bullet?.listId;
  const glyphType =
    document.lists?.[listId]?.listProperties?.nestingLevels?.[nestingLevel]?.glyphType || '';
  const indent = '  '.repeat(nestingLevel);

  if (/CHECKBOX/i.test(glyphType)) {
    return `${indent}- [ ] `;
  }
  if (/DECIMAL|ALPHA|ROMAN/i.test(glyphType)) {
    return `${indent}1. `;
  }

  return `${indent}- `;
}

function renderParagraphBlock(paragraph, document) {
  const text = renderParagraphElements(paragraph.elements || []);
  const namedStyle = paragraph.paragraphStyle?.namedStyleType || 'NORMAL_TEXT';

  if (!text) {
    return null;
  }

  if (paragraph.bullet) {
    return { kind: 'list', text: `${getListPrefix(paragraph, document)}${text}` };
  }

  const headingMatch = namedStyle.match(/^HEADING_(\d)$/);
  if (namedStyle === 'TITLE') {
    return { kind: 'block', text: `# ${text}` };
  }
  if (headingMatch) {
    const level = Number.parseInt(headingMatch[1], 10);
    return { kind: 'block', text: `${'#'.repeat(level)} ${text}` };
  }
  if (namedStyle === 'SUBTITLE') {
    return { kind: 'block', text: `*${text}*` };
  }

  return { kind: 'block', text };
}

function renderCellContent(content, document) {
  const parts = [];

  for (const element of content || []) {
    if (element.paragraph) {
      const block = renderParagraphBlock(element.paragraph, document);
      if (block?.text) {
        parts.push(block.text);
      }
      continue;
    }

    if (element.table) {
      parts.push('[Nested table]');
    }
  }

  return escapeTableCell(parts.join('<br>').trim());
}

function renderTable(table, document) {
  const rows = (table.tableRows || []).map((row) =>
    (row.tableCells || []).map((cell) => renderCellContent(cell.content, document))
  );

  if (rows.length === 0) {
    return null;
  }

  const columnCount = Math.max(...rows.map((row) => row.length), 1);
  const normalizedRows = rows.map((row) => {
    const padded = row.slice();
    while (padded.length < columnCount) {
      padded.push('');
    }
    return padded;
  });
  const header = normalizedRows[0];
  const bodyRows = normalizedRows.slice(1);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${new Array(columnCount).fill('---').join(' | ')} |`
  ];

  if (bodyRows.length === 0) {
    lines.push(`| ${new Array(columnCount).fill('').join(' | ')} |`);
  } else {
    for (const row of bodyRows) {
      lines.push(`| ${row.join(' | ')} |`);
    }
  }

  return { kind: 'table', text: lines.join('\n') };
}

function renderStructuralElements(elements, document) {
  const blocks = [];

  for (const element of elements || []) {
    if (element.paragraph) {
      const block = renderParagraphBlock(element.paragraph, document);
      if (block?.text) {
        blocks.push(block);
      }
      continue;
    }

    if (element.table) {
      const tableBlock = renderTable(element.table, document);
      if (tableBlock?.text) {
        blocks.push(tableBlock);
      }
    }
  }

  return blocks;
}

function blocksToMarkdown(blocks) {
  const lines = [];

  for (const block of blocks) {
    if (lines.length === 0) {
      lines.push(block.text);
      continue;
    }

    const previous = block.kind === 'list' && lines.at(-1) !== '';
    if (previous && !lines.at(-1).startsWith('|')) {
      lines.push(block.text);
      continue;
    }

    lines.push('');
    lines.push(block.text);
  }

  return lines.join('\n').trim();
}

function renderDocumentMarkdown(document) {
  return blocksToMarkdown(renderStructuralElements(document.body?.content || [], document));
}

function quoteYamlValue(value) {
  return JSON.stringify(value ?? '');
}

function buildFrontmatter(file, importedAt, sourceKind, targetKey) {
  return [
    '---',
    `title: ${quoteYamlValue(file.name)}`,
    `source_type: ${quoteYamlValue(sourceKind)}`,
    `source_doc_id: ${quoteYamlValue(file.id)}`,
    `source_url: ${quoteYamlValue(file.webViewLink || '')}`,
    `source_mime_type: ${quoteYamlValue(file.mimeType || '')}`,
    `source_last_modified: ${quoteYamlValue(file.modifiedTime || '')}`,
    `sync_target: ${quoteYamlValue(targetKey)}`,
    `imported_at: ${quoteYamlValue(importedAt)}`,
    '---'
  ].join('\n');
}

async function pathExists(targetPath) {
  try {
    await fs.access(targetPath);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

async function loadSyncState(statePath) {
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && parsed.files
      ? parsed
      : { version: 1, files: {} };
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { version: 1, files: {} };
    }
    throw error;
  }
}

async function writeSyncState(statePath, state) {
  const tempPath = `${statePath}.tmp`;
  await fs.mkdir(path.dirname(statePath), { recursive: true });

  try {
    await fs.writeFile(tempPath, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tempPath, statePath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

async function writeTextFile(outputPath, content) {
  const tempPath = `${outputPath}.tmp`;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  try {
    await fs.writeFile(tempPath, content, 'utf8');
    await fs.rename(tempPath, outputPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

async function writeStreamFile(outputPath, stream) {
  const tempPath = `${outputPath}.tmp`;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  try {
    await pipeline(stream, createWriteStream(tempPath));
    await fs.rename(tempPath, outputPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

async function syncMarkdownFile(outputPath, file, docs, targetKey) {
  const response = await docs.documents.get({ documentId: file.id });
  const importedAt = new Date().toISOString();
  const body = renderDocumentMarkdown(response.data);
  const markdown = [
    buildFrontmatter(file, importedAt, DOC_SOURCE_KIND, targetKey),
    '',
    body || '_No supported content found._',
    ''
  ].join('\n');

  await writeTextFile(outputPath, markdown);
}

async function syncExportedGoogleFile(outputPath, file, drive, exportMimeType) {
  const response = await drive.files.export(
    {
      fileId: file.id,
      mimeType: exportMimeType,
      supportsAllDrives: true
    },
    { responseType: 'stream' }
  );

  await writeStreamFile(outputPath, response.data);
}

async function syncDownloadedFile(outputPath, file, drive) {
  const response = await drive.files.get(
    {
      fileId: file.id,
      alt: 'media',
      supportsAllDrives: true
    },
    { responseType: 'stream' }
  );

  await writeStreamFile(outputPath, response.data);
}

async function syncPlannedFile(plannedFile, outputPath, drive, docs, targetKey) {
  if (plannedFile.mode === 'markdown') {
    await syncMarkdownFile(outputPath, plannedFile.file, docs, targetKey);
    return;
  }

  if (plannedFile.mode === 'export') {
    await syncExportedGoogleFile(outputPath, plannedFile.file, drive, plannedFile.exportMimeType);
    return;
  }

  await syncDownloadedFile(outputPath, plannedFile.file, drive);
}

function buildFolderSegmentPlans(folders) {
  const plannedSegments = new Map();
  const counts = new Map();

  for (const folder of folders) {
    const segment = sanitizePathSegment(folder.name);
    counts.set(segment, (counts.get(segment) || 0) + 1);
  }

  for (const folder of folders) {
    const segment = sanitizePathSegment(folder.name);
    plannedSegments.set(
      folder.id,
      counts.get(segment) > 1 ? addIdSuffix(segment, folder.id) : segment
    );
  }

  return plannedSegments;
}

function buildFilePlans(files, relativeDirSegments, warnings) {
  const plannedNames = new Map();
  const counts = new Map();
  const plannedFiles = [];

  for (const file of files) {
    const spec = getFileSyncSpec(file);
    if (!spec) {
      warnings.push(`Skipping unsupported Google-native file ${file.name} (${file.mimeType})`);
      continue;
    }

    plannedNames.set(file.id, spec);
    counts.set(spec.fileName, (counts.get(spec.fileName) || 0) + 1);
  }

  for (const file of files) {
    const spec = plannedNames.get(file.id);
    if (!spec) {
      continue;
    }

    const relativePath = path.join(
      ...relativeDirSegments,
      counts.get(spec.fileName) > 1 ? addIdSuffix(spec.fileName, file.id) : spec.fileName
    );

    plannedFiles.push({ file, relativePath, ...spec });
  }

  return plannedFiles;
}

async function collectTargetPlans(drive, folderId, recursive, warnings, relativeDirSegments = []) {
  const children = await listFolderChildren(drive, folderId);
  const folders = children.filter((entry) => entry.mimeType === GOOGLE_FOLDER_MIME_TYPE);
  const files = children.filter((entry) => entry.mimeType !== GOOGLE_FOLDER_MIME_TYPE);
  const plannedFiles = buildFilePlans(files, relativeDirSegments, warnings);

  if (!recursive || folders.length === 0) {
    return plannedFiles;
  }

  const folderSegments = buildFolderSegmentPlans(folders);
  const nestedPlans = [];

  for (const folder of folders) {
    nestedPlans.push(
      ...(await collectTargetPlans(
        drive,
        folder.id,
        recursive,
        warnings,
        [...relativeDirSegments, folderSegments.get(folder.id)]
      ))
    );
  }

  return [...plannedFiles, ...nestedPlans];
}

module.exports = {
  DEFAULT_FILE_SYNC_STATE_FILE_NAME,
  DEFAULT_FOLDER_SYNC_STATE_FILE_NAME,
  DOCS_READONLY_SCOPE,
  DOC_SOURCE_KIND,
  DRIVE_READONLY_SCOPE,
  GOOGLE_DOC_MIME_TYPE,
  GOOGLE_FOLDER_MIME_TYPE,
  GOOGLE_SHEET_MIME_TYPE,
  RAW_SOURCE_KIND,
  SHEET_SOURCE_KIND,
  XLSX_MIME_TYPE,
  addIdSuffix,
  buildFilePlans,
  buildFolderSegmentPlans,
  collectTargetPlans,
  getFileSyncSpec,
  listFolderChildren,
  loadDriveFile,
  loadSyncState,
  pathExists,
  renderDocumentMarkdown,
  sanitizePathSegment,
  slugify,
  syncPlannedFile,
  writeSyncState
};
