const fs = require('node:fs/promises');
const path = require('node:path');

const { resolvePath } = require('./paths');

const DEFAULT_CONFIG_PATH = path.join(process.cwd(), 'gdrive-fetcher.config.json');
const PLACEHOLDER_ID_PATTERN = /(PASTE_|YOUR_|TODO_)/i;

async function loadRawConfig(configPath) {
  let raw;
  try {
    raw = await fs.readFile(configPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`Config file not found at ${configPath}`);
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Config file is not valid JSON: ${error.message}`);
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Config file must contain a top-level JSON object.');
  }

  return parsed;
}

function assertString(value, fieldName) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${fieldName} must be a non-empty string.`);
  }

  return value.trim();
}

function assertOptionalBoolean(value, fieldName, defaultValue = false) {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value !== 'boolean') {
    throw new Error(`${fieldName} must be a boolean when provided.`);
  }

  return value;
}

function assertOptionalString(value, fieldName) {
  if (value === undefined || value === null) {
    return null;
  }

  return assertString(value, fieldName);
}

function assertOptionalPositiveInteger(value, fieldName) {
  if (value === undefined) {
    return null;
  }

  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${fieldName} must be a positive integer when provided.`);
  }

  return value;
}

function extractDriveFileId(value) {
  const trimmed = value.trim();
  const match =
    trimmed.match(/\/d\/([a-zA-Z0-9-_]+)/) ||
    trimmed.match(/[?&]id=([a-zA-Z0-9-_]+)/);

  return match ? match[1] : trimmed;
}

function extractDriveFolderId(value) {
  const trimmed = value.trim();
  const match = trimmed.match(/\/folders\/([a-zA-Z0-9-_]+)/);

  return match ? match[1] : trimmed;
}

function normalizeFileSyncs(parsed, cwd = process.cwd()) {
  const fileSyncs = parsed.fileSyncs;
  if (fileSyncs === undefined) {
    return [];
  }
  if (!Array.isArray(fileSyncs)) {
    throw new Error('Config file field "fileSyncs" must be an array when provided.');
  }

  const seenKeys = new Set();
  const normalized = [];

  fileSyncs.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`fileSyncs[${index}] must be an object.`);
    }

    const key = assertString(entry.key, `fileSyncs[${index}].key`);
    const name = assertString(entry.name, `fileSyncs[${index}].name`);
    const enabled = assertOptionalBoolean(entry.enabled, `fileSyncs[${index}].enabled`, true);
    const once = assertOptionalBoolean(entry.once, `fileSyncs[${index}].once`, false);
    const outputPath = assertString(entry.outputPath, `fileSyncs[${index}].outputPath`);
    const rawFileId = assertOptionalString(entry.fileId, `fileSyncs[${index}].fileId`);

    if (seenKeys.has(key)) {
      throw new Error(`Duplicate sync key "${key}" in fileSyncs.`);
    }
    seenKeys.add(key);

    if (!enabled) {
      normalized.push({
        key,
        name,
        enabled,
        once,
        outputPath,
        absoluteOutputPath: resolvePath(outputPath, cwd),
        fileId: null,
        type: 'file'
      });
      return;
    }

    if (!rawFileId) {
      throw new Error(`fileSyncs[${index}].fileId must be set when enabled.`);
    }
    if (PLACEHOLDER_ID_PATTERN.test(rawFileId)) {
      throw new Error(`fileSyncs[${index}].fileId still uses a placeholder value.`);
    }

    normalized.push({
      key,
      name,
      enabled,
      once,
      outputPath,
      absoluteOutputPath: resolvePath(outputPath, cwd),
      fileId: extractDriveFileId(rawFileId),
      type: 'file'
    });
  });

  return normalized.filter((entry) => entry.enabled);
}

function normalizeFolderSyncs(parsed, cwd = process.cwd()) {
  const folderSyncs = parsed.folderSyncs;
  if (folderSyncs === undefined) {
    return [];
  }
  if (!Array.isArray(folderSyncs)) {
    throw new Error('Config file field "folderSyncs" must be an array when provided.');
  }

  const seenKeys = new Set();
  const normalized = [];

  folderSyncs.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`folderSyncs[${index}] must be an object.`);
    }

    const key = assertString(entry.key, `folderSyncs[${index}].key`);
    const name = assertString(entry.name, `folderSyncs[${index}].name`);
    const enabled = assertOptionalBoolean(entry.enabled, `folderSyncs[${index}].enabled`, true);
    const recursive = assertOptionalBoolean(entry.recursive, `folderSyncs[${index}].recursive`, true);
    const outputDir = assertString(entry.outputDir, `folderSyncs[${index}].outputDir`);
    const rawDriveFolderId = assertOptionalString(
      entry.driveFolderId,
      `folderSyncs[${index}].driveFolderId`
    );

    if (seenKeys.has(key)) {
      throw new Error(`Duplicate sync key "${key}" in folderSyncs.`);
    }
    seenKeys.add(key);

    if (!enabled) {
      normalized.push({
        key,
        name,
        enabled,
        recursive,
        outputDir,
        absoluteOutputDir: resolvePath(outputDir, cwd),
        driveFolderId: null,
        type: 'folder'
      });
      return;
    }

    if (!rawDriveFolderId) {
      throw new Error(`folderSyncs[${index}].driveFolderId must be set when enabled.`);
    }
    if (PLACEHOLDER_ID_PATTERN.test(rawDriveFolderId)) {
      throw new Error(`folderSyncs[${index}].driveFolderId still uses a placeholder value.`);
    }

    normalized.push({
      key,
      name,
      enabled,
      recursive,
      outputDir,
      absoluteOutputDir: resolvePath(outputDir, cwd),
      driveFolderId: extractDriveFolderId(rawDriveFolderId),
      type: 'folder'
    });
  });

  return normalized.filter((entry) => entry.enabled);
}

function normalizeEmailSyncs(parsed, cwd = process.cwd()) {
  const emailSyncs = parsed.emailSyncs;
  if (emailSyncs === undefined) {
    return [];
  }
  if (!Array.isArray(emailSyncs)) {
    throw new Error('Config file field "emailSyncs" must be an array when provided.');
  }

  const seenKeys = new Set();
  const normalized = [];

  emailSyncs.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`emailSyncs[${index}] must be an object.`);
    }

    const key = assertString(entry.key, `emailSyncs[${index}].key`);
    const name = assertString(entry.name, `emailSyncs[${index}].name`);
    const enabled = assertOptionalBoolean(entry.enabled, `emailSyncs[${index}].enabled`, true);
    const query = assertOptionalString(entry.query, `emailSyncs[${index}].query`);
    const outputDir = assertString(entry.outputDir, `emailSyncs[${index}].outputDir`);
    const format = entry.format === undefined ? 'eml' : assertString(entry.format, `emailSyncs[${index}].format`);
    const maxResults = assertOptionalPositiveInteger(
      entry.maxResults,
      `emailSyncs[${index}].maxResults`
    );

    if (seenKeys.has(key)) {
      throw new Error(`Duplicate sync key "${key}" in emailSyncs.`);
    }
    seenKeys.add(key);

    if (!['eml', 'md'].includes(format)) {
      throw new Error(`emailSyncs[${index}].format must be "eml" or "md".`);
    }

    if (!enabled) {
      normalized.push({
        key,
        name,
        enabled,
        query: null,
        outputDir,
        absoluteOutputDir: resolvePath(outputDir, cwd),
        format,
        maxResults,
        type: 'email'
      });
      return;
    }

    if (!query) {
      throw new Error(`emailSyncs[${index}].query must be set when enabled.`);
    }

    normalized.push({
      key,
      name,
      enabled,
      query,
      outputDir,
      absoluteOutputDir: resolvePath(outputDir, cwd),
      format,
      maxResults,
      type: 'email'
    });
  });

  return normalized.filter((entry) => entry.enabled);
}

async function loadSyncTargets(configPath, options = {}) {
  const parsed = await loadRawConfig(configPath);
  const cwd = options.cwd || process.cwd();
  const fileTargets = normalizeFileSyncs(parsed, cwd);
  const folderTargets = normalizeFolderSyncs(parsed, cwd);
  const emailTargets = normalizeEmailSyncs(parsed, cwd);

  if (fileTargets.length + folderTargets.length + emailTargets.length === 0) {
    throw new Error('Config file has no enabled sync targets.');
  }

  return { fileTargets, folderTargets, emailTargets };
}

module.exports = {
  DEFAULT_CONFIG_PATH,
  extractDriveFileId,
  extractDriveFolderId,
  loadSyncTargets,
  normalizeEmailSyncs,
  normalizeFileSyncs,
  normalizeFolderSyncs,
  resolvePath
};
