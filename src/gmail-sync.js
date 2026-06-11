const fs = require('node:fs/promises');
const path = require('node:path');

const { simpleParser } = require('mailparser');
const TurndownService = require('turndown');

const {
  loadSyncState,
  pathExists,
  slugify,
  writeSyncState
} = require('./drive-sync');

const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const DEFAULT_EMAIL_SYNC_STATE_FILE_NAME = '.gdrive-fetcher-gmail-state.json';

function decodeBase64Url(value) {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padding = '='.repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(`${normalized}${padding}`, 'base64');
}

function encodeBase64Url(value) {
  return Buffer.from(value)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function writeBufferFile(outputPath, content) {
  const tempPath = `${outputPath}.tmp`;
  await fs.mkdir(path.dirname(outputPath), { recursive: true });

  try {
    await fs.writeFile(tempPath, content);
    await fs.rename(tempPath, outputPath);
  } catch (error) {
    await fs.rm(tempPath, { force: true });
    throw error;
  }
}

async function writeTextFile(outputPath, content) {
  await writeBufferFile(outputPath, Buffer.from(content, 'utf8'));
}

async function listMessageRefs(gmail, query, maxResults) {
  const messages = [];
  let pageToken;

  do {
    const remaining = maxResults === null ? 500 : Math.min(500, maxResults - messages.length);
    if (remaining <= 0) {
      break;
    }

    const response = await gmail.users.messages.list({
      userId: 'me',
      q: query,
      maxResults: remaining,
      pageToken
    });

    messages.push(...(response.data.messages || []));
    pageToken = response.data.nextPageToken || null;
  } while (pageToken && (maxResults === null || messages.length < maxResults));

  return messages;
}

async function loadRawMessage(gmail, messageId) {
  const response = await gmail.users.messages.get({
    userId: 'me',
    id: messageId,
    format: 'raw'
  });

  if (!response.data.raw) {
    throw new Error(`Gmail message ${messageId} did not include raw content.`);
  }

  return {
    id: response.data.id,
    threadId: response.data.threadId || '',
    labelIds: response.data.labelIds || [],
    internalDate: response.data.internalDate || '',
    raw: response.data.raw,
    rawBuffer: decodeBase64Url(response.data.raw)
  };
}

function getMessageDate(parsed, message) {
  if (parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime())) {
    return parsed.date;
  }

  const internalDate = Number.parseInt(message.internalDate, 10);
  if (!Number.isNaN(internalDate)) {
    return new Date(internalDate);
  }

  return new Date(0);
}

function formatDatePrefix(date) {
  return date.toISOString().slice(0, 10);
}

function buildEmailFileName(parsed, message, format) {
  const datePrefix = formatDatePrefix(getMessageDate(parsed, message));
  const subject = slugify(parsed.subject || 'no-subject');
  return `${datePrefix}-${subject}--${message.id}.${format}`;
}

function headerValue(addressObject) {
  if (!addressObject) {
    return '';
  }

  if (Array.isArray(addressObject.value)) {
    return addressObject.value
      .map((entry) => entry.name ? `${entry.name} <${entry.address}>` : entry.address)
      .filter(Boolean)
      .join(', ');
  }

  if (addressObject.text) {
    return addressObject.text;
  }

  return String(addressObject);
}

function quoteYamlValue(value) {
  return JSON.stringify(value ?? '');
}

function buildEmailFrontmatter(parsed, message, targetKey) {
  return [
    '---',
    `title: ${quoteYamlValue(parsed.subject || '')}`,
    `source_type: ${quoteYamlValue('gmail_message')}`,
    `gmail_message_id: ${quoteYamlValue(message.id)}`,
    `gmail_thread_id: ${quoteYamlValue(message.threadId || '')}`,
    `message_id: ${quoteYamlValue(parsed.messageId || '')}`,
    `from: ${quoteYamlValue(headerValue(parsed.from))}`,
    `to: ${quoteYamlValue(headerValue(parsed.to))}`,
    `cc: ${quoteYamlValue(headerValue(parsed.cc))}`,
    `date: ${quoteYamlValue(getMessageDate(parsed, message).toISOString())}`,
    `gmail_labels: ${quoteYamlValue((message.labelIds || []).join(', '))}`,
    `attachments: ${quoteYamlValue((parsed.attachments || []).map((attachment) => attachment.filename || 'attachment').join(', '))}`,
    `sync_target: ${quoteYamlValue(targetKey)}`,
    `imported_at: ${quoteYamlValue(new Date().toISOString())}`,
    '---'
  ].join('\n');
}

function rawHasPlainTextPart(rawBuffer) {
  const raw = rawBuffer.toString('utf8');
  const hasContentType = /^content-type:/im.test(raw);

  return !hasContentType || /^content-type:\s*text\/plain\b/im.test(raw);
}

function getMarkdownBody(parsed, options = {}) {
  if (parsed.text && parsed.text.trim() && options.preferPlainText !== false) {
    return parsed.text.trim();
  }

  if (parsed.html && parsed.html.trim()) {
    const turndown = new TurndownService({ headingStyle: 'atx' });
    return turndown.turndown(parsed.html).trim();
  }

  return '_No supported email body found._';
}

async function renderMarkdownEmail(rawBuffer, message, targetKey) {
  const parsed = await simpleParser(rawBuffer);
  return {
    parsed,
    content: [
      buildEmailFrontmatter(parsed, message, targetKey),
      '',
      getMarkdownBody(parsed, { preferPlainText: rawHasPlainTextPart(rawBuffer) }),
      ''
    ].join('\n')
  };
}

async function planMessageOutput(message, format) {
  const parsed = await simpleParser(message.rawBuffer);
  return {
    parsed,
    fileName: buildEmailFileName(parsed, message, format)
  };
}

async function syncEmailTarget(target, gmail) {
  console.log(`Syncing ${target.key} -> ${target.outputDir}`);

  const statePath = path.join(target.absoluteOutputDir, DEFAULT_EMAIL_SYNC_STATE_FILE_NAME);
  const state = await loadSyncState(statePath);
  const nextState = { version: 1, files: {} };
  const refs = await listMessageRefs(gmail, target.query, target.maxResults);
  const summary = { synced: 0, skipped: 0, warnings: 0, failures: 0 };

  if (refs.length === 0) {
    await writeSyncState(statePath, nextState);
    console.log('  No matching email messages found.');
    return summary;
  }

  for (const ref of refs) {
    try {
      const message = await loadRawMessage(gmail, ref.id);
      const plan = await planMessageOutput(message, target.format);
      const outputPath = path.join(target.absoluteOutputDir, plan.fileName);
      const previousState = state.files[message.id];
      const previousPath = previousState
        ? path.join(target.absoluteOutputDir, previousState.relativePath)
        : null;
      const outputExists = await pathExists(outputPath);

      if (
        previousState &&
        previousState.relativePath === plan.fileName &&
        previousState.internalDate === message.internalDate &&
        previousState.format === target.format &&
        outputExists
      ) {
        summary.skipped += 1;
        nextState.files[message.id] = previousState;
        console.log(`  Skipping ${plan.fileName} (unchanged)`);
        continue;
      }

      process.stdout.write(`  Syncing ${plan.fileName}... `);

      if (target.format === 'eml') {
        await writeBufferFile(outputPath, message.rawBuffer);
      } else {
        const rendered = await renderMarkdownEmail(message.rawBuffer, message, target.key);
        await writeTextFile(outputPath, rendered.content);
      }

      if (previousPath && previousPath !== outputPath) {
        await fs.rm(previousPath, { force: true });
      }

      nextState.files[message.id] = {
        relativePath: plan.fileName,
        internalDate: message.internalDate,
        threadId: message.threadId,
        labelIds: message.labelIds,
        format: target.format
      };
      summary.synced += 1;
      console.log('ok');
    } catch (error) {
      summary.failures += 1;
      console.log('failed');
      console.error(`    ${ref.id}: ${error.message || String(error)}`);
    }
  }

  await writeSyncState(statePath, nextState);
  console.log(
    `  Finished ${refs.length} email(s): ${summary.synced} synced, ${summary.skipped} skipped, ${summary.failures} failed.`
  );

  return summary;
}

async function syncEmailTargets(emailTargets, gmail) {
  const summary = { synced: 0, skipped: 0, warnings: 0, failures: 0 };

  for (const target of emailTargets) {
    const result = await syncEmailTarget(target, gmail);
    summary.synced += result.synced;
    summary.skipped += result.skipped;
    summary.warnings += result.warnings;
    summary.failures += result.failures;
  }

  return summary;
}

module.exports = {
  DEFAULT_EMAIL_SYNC_STATE_FILE_NAME,
  GMAIL_READONLY_SCOPE,
  buildEmailFileName,
  decodeBase64Url,
  encodeBase64Url,
  getMarkdownBody,
  listMessageRefs,
  renderMarkdownEmail,
  rawHasPlainTextPart,
  syncEmailTarget,
  syncEmailTargets
};
