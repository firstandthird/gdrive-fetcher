const fs = require('node:fs/promises');
const path = require('node:path');

const { formatError, resolvePath } = require('./google-auth');
const {
  DEFAULT_FILE_SYNC_STATE_FILE_NAME,
  DEFAULT_FOLDER_SYNC_STATE_FILE_NAME,
  DOCS_READONLY_SCOPE,
  DRIVE_READONLY_SCOPE,
  collectTargetPlans,
  getFileSyncSpec,
  loadDriveFile,
  loadSyncState,
  pathExists,
  syncPlannedFile,
  writeSyncState
} = require('./drive-sync');
const {
  GMAIL_READONLY_SCOPE,
  syncEmailTargets
} = require('./gmail-sync');

function selectTargets(targets, onlyKeys, typeName) {
  if (!onlyKeys) {
    return targets;
  }

  const byKey = new Map(targets.map((entry) => [entry.key, entry]));
  return onlyKeys.flatMap((key) => {
    const match = byKey.get(key);
    return match ? [match] : [];
  });
}

function validateOnlyKeys(onlyKeys, fileTargets, folderTargets, emailTargets = []) {
  if (!onlyKeys) {
    return;
  }

  const allKeys = new Set([
    ...fileTargets.map((target) => target.key),
    ...folderTargets.map((target) => target.key),
    ...emailTargets.map((target) => target.key)
  ]);
  const missing = onlyKeys.filter((key) => !allKeys.has(key));

  if (missing.length > 0) {
    throw new Error(`Unknown sync key(s): ${missing.join(', ')}`);
  }
}

async function syncFileTarget(target, drive, docs, state, nextState, forceRefresh) {
  console.log(`Syncing ${target.key} -> ${target.outputPath}`);

  const previousState = state.files[target.key] || null;
  const outputExists = await pathExists(target.absoluteOutputPath);

  if (!forceRefresh && target.once && outputExists) {
    if (previousState) {
      nextState.files[target.key] = previousState;
    }
    console.log(`  Skipping ${target.key} (once=true, file exists)`);
    return { synced: 0, skipped: 1, warnings: 0, failures: 0 };
  }

  const file = await loadDriveFile(drive, target.fileId);
  const spec = getFileSyncSpec(file);

  if (!spec) {
    console.warn(`  Warning: Skipping unsupported Google-native file ${file.name} (${file.mimeType})`);
    return { synced: 0, skipped: 1, warnings: 1, failures: 0 };
  }

  if (
    !forceRefresh &&
    previousState &&
    previousState.fileId === file.id &&
    previousState.outputPath === target.outputPath &&
    previousState.modifiedTime === file.modifiedTime &&
    outputExists
  ) {
    nextState.files[target.key] = previousState;
    console.log(`  Skipping ${target.key} (unchanged)`);
    return { synced: 0, skipped: 1, warnings: 0, failures: 0 };
  }

  process.stdout.write(`  Syncing ${target.key}... `);

  await syncPlannedFile(
    {
      file,
      mode: spec.mode,
      exportMimeType: spec.exportMimeType,
      sourceKind: spec.sourceKind
    },
    target.absoluteOutputPath,
    drive,
    docs,
    target.key
  );

  if (previousState?.outputPath && previousState.outputPath !== target.outputPath) {
    await fs.rm(resolvePath(previousState.outputPath), { force: true });
  }

  nextState.files[target.key] = {
    fileId: file.id,
    outputPath: target.outputPath,
    modifiedTime: file.modifiedTime,
    mimeType: file.mimeType,
    sourceKind: spec.sourceKind
  };

  console.log('ok');
  return { synced: 1, skipped: 0, warnings: 0, failures: 0 };
}

async function syncFileTargets(fileTargets, drive, docs, options = {}) {
  if (fileTargets.length === 0) {
    return { synced: 0, skipped: 0, warnings: 0, failures: 0 };
  }

  const statePath = path.join(options.cwd || process.cwd(), DEFAULT_FILE_SYNC_STATE_FILE_NAME);
  const state = await loadSyncState(statePath);
  const nextState = { version: 1, files: { ...(state.files || {}) } };
  const summary = { synced: 0, skipped: 0, warnings: 0, failures: 0 };

  for (const target of fileTargets) {
    try {
      const result = await syncFileTarget(
        target,
        drive,
        docs,
        state,
        nextState,
        options.forceRefresh || false
      );
      summary.synced += result.synced;
      summary.skipped += result.skipped;
      summary.warnings += result.warnings;
    } catch (error) {
      summary.failures += 1;
      console.error(`  ${target.key}: ${formatError(error)}`);
    }
  }

  await writeSyncState(statePath, nextState);
  return summary;
}

async function syncFolderTarget(target, drive, docs) {
  console.log(`Syncing ${target.key} -> ${target.outputDir}`);

  const warnings = [];
  const plannedFiles = await collectTargetPlans(
    drive,
    target.driveFolderId,
    target.recursive,
    warnings
  );
  const statePath = path.join(target.absoluteOutputDir, DEFAULT_FOLDER_SYNC_STATE_FILE_NAME);
  const state = await loadSyncState(statePath);
  const nextState = { version: 1, files: {} };

  if (plannedFiles.length === 0) {
    warnings.forEach((warning) => console.warn(`  Warning: ${warning}`));
    console.log('  No supported files found.');
    return { synced: 0, skipped: 0, warnings: warnings.length, failures: 0 };
  }

  const summary = { synced: 0, skipped: 0, warnings: warnings.length, failures: 0 };

  for (const plannedFile of plannedFiles) {
    const { file, relativePath, mode, exportMimeType, sourceKind } = plannedFile;
    const outputPath = path.join(target.absoluteOutputDir, relativePath);
    const previousState = state.files[file.id];
    const previousPath = previousState
      ? path.join(target.absoluteOutputDir, previousState.relativePath)
      : null;
    const outputExists = await pathExists(outputPath);

    if (
      previousState &&
      previousState.relativePath === relativePath &&
      previousState.modifiedTime === file.modifiedTime &&
      outputExists
    ) {
      summary.skipped += 1;
      nextState.files[file.id] = previousState;
      console.log(`  Skipping ${relativePath} (unchanged)`);
      continue;
    }

    process.stdout.write(`  Syncing ${relativePath}... `);

    try {
      await syncPlannedFile(
        {
          file,
          mode,
          exportMimeType,
          sourceKind
        },
        outputPath,
        drive,
        docs,
        target.key
      );

      if (previousPath && previousPath !== outputPath) {
        await fs.rm(previousPath, { force: true });
      }

      nextState.files[file.id] = {
        relativePath,
        modifiedTime: file.modifiedTime,
        mimeType: file.mimeType,
        sourceKind
      };
      summary.synced += 1;
      console.log('ok');
    } catch (error) {
      summary.failures += 1;
      console.log('failed');
      console.error(`    ${relativePath}: ${formatError(error)}`);
    }
  }

  await writeSyncState(statePath, nextState);
  warnings.forEach((warning) => console.warn(`  Warning: ${warning}`));

  console.log(
    `  Finished ${plannedFiles.length} file(s): ${summary.synced} synced, ${summary.skipped} skipped, ${summary.warnings} warnings, ${summary.failures} failed.`
  );

  return summary;
}

async function syncFolderTargets(folderTargets, drive, docs) {
  const summary = { synced: 0, skipped: 0, warnings: 0, failures: 0 };

  for (const target of folderTargets) {
    const result = await syncFolderTarget(target, drive, docs);
    summary.synced += result.synced;
    summary.skipped += result.skipped;
    summary.warnings += result.warnings;
    summary.failures += result.failures;
  }

  return summary;
}

function mergeSummaries(...summaries) {
  return summaries.reduce(
    (total, summary) => ({
      synced: total.synced + summary.synced,
      skipped: total.skipped + summary.skipped,
      warnings: total.warnings + summary.warnings,
      failures: total.failures + summary.failures
    }),
    { synced: 0, skipped: 0, warnings: 0, failures: 0 }
  );
}

async function fetchTargets({
  authorize,
  credentialsPath,
  tokenPath,
  fileTargets,
  folderTargets,
  emailTargets = [],
  onlyKeys,
  mode,
  cwd
}) {
  validateOnlyKeys(onlyKeys, fileTargets, folderTargets, emailTargets);

  const selectedFileTargets =
    ['folders-only', 'emails-only'].includes(mode) ? [] : selectTargets(fileTargets, onlyKeys, 'file');
  const selectedFolderTargets =
    ['files-only', 'emails-only'].includes(mode) ? [] : selectTargets(folderTargets, onlyKeys, 'folder');
  const selectedEmailTargets =
    ['files-only', 'folders-only'].includes(mode) ? [] : selectTargets(emailTargets, onlyKeys, 'email');

  if (selectedFileTargets.length + selectedFolderTargets.length + selectedEmailTargets.length === 0) {
    console.log('No matching sync targets selected.');
    return { synced: 0, skipped: 0, warnings: 0, failures: 0 };
  }

  const scopes = [
    DRIVE_READONLY_SCOPE,
    DOCS_READONLY_SCOPE
  ];
  if (selectedEmailTargets.length > 0) {
    scopes.push(GMAIL_READONLY_SCOPE);
  }

  const { auth, google } = await authorize(credentialsPath, tokenPath, scopes);
  const drive = google.drive({ version: 'v3', auth });
  const docs = google.docs({ version: 'v1', auth });
  const gmail = selectedEmailTargets.length > 0
    ? google.gmail({ version: 'v1', auth })
    : null;
  const fileSummary = await syncFileTargets(selectedFileTargets, drive, docs, {
    cwd,
    forceRefresh: onlyKeys !== null
  });
  const folderSummary = await syncFolderTargets(selectedFolderTargets, drive, docs);
  const emailSummary = gmail
    ? await syncEmailTargets(selectedEmailTargets, gmail)
    : { synced: 0, skipped: 0, warnings: 0, failures: 0 };
  const total = mergeSummaries(fileSummary, folderSummary, emailSummary);

  if (total.failures > 0) {
    console.error(
      `Finished with ${total.failures} failed sync(s), ${total.synced} synced, ${total.skipped} skipped, ${total.warnings} warnings.`
    );
    process.exitCode = 1;
    return total;
  }

  console.log(
    `Finished sync: ${total.synced} synced, ${total.skipped} skipped, ${total.warnings} warnings.`
  );
  return total;
}

module.exports = {
  fetchTargets,
  mergeSummaries,
  selectTargets,
  syncFileTarget,
  syncFileTargets,
  syncFolderTarget,
  syncFolderTargets,
  validateOnlyKeys
};
