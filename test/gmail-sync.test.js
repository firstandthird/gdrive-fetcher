const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DEFAULT_EMAIL_SYNC_STATE_FILE_NAME,
  buildEmailFileName,
  decodeBase64Url,
  encodeBase64Url,
  listMessageRefs,
  renderMarkdownEmail,
  syncEmailTarget
} = require('../src/gmail-sync');

function makeRawEmail(headers, body) {
  return [
    ...Object.entries(headers).map(([key, value]) => `${key}: ${value}`),
    '',
    body
  ].join('\r\n');
}

function makeGmail(messagesById, pages) {
  const listCalls = [];
  return {
    listCalls,
    users: {
      messages: {
        list: async (params) => {
          listCalls.push(params);
          const page = pages.shift() || { messages: [] };
          return { data: page };
        },
        get: async ({ id }) => ({
          data: {
            id,
            threadId: `thread-${id}`,
            labelIds: ['INBOX'],
            internalDate: messagesById[id].internalDate,
            raw: encodeBase64Url(messagesById[id].raw)
          }
        })
      }
    }
  };
}

test('encodes and decodes Gmail base64url raw messages', () => {
  const raw = 'Subject: Test\r\n\r\nHello';
  assert.equal(decodeBase64Url(encodeBase64Url(raw)).toString('utf8'), raw);
});

test('lists Gmail message refs with pagination and maxResults', async () => {
  const gmail = makeGmail({}, [
    { messages: [{ id: 'one' }, { id: 'two' }], nextPageToken: 'next' },
    { messages: [{ id: 'three' }] }
  ]);

  const refs = await listMessageRefs(gmail, 'label:test', 3);
  assert.deepEqual(refs.map((ref) => ref.id), ['one', 'two', 'three']);
  assert.equal(gmail.listCalls.length, 2);
  assert.equal(gmail.listCalls[0].q, 'label:test');
});

test('builds stable email file names', async () => {
  const raw = makeRawEmail(
    {
      Subject: 'Project Update!',
      Date: 'Wed, 10 Jun 2026 12:00:00 -0700'
    },
    'Hello'
  );
  const { simpleParser } = require('mailparser');
  const parsed = await simpleParser(Buffer.from(raw));

  assert.equal(
    buildEmailFileName(parsed, { id: 'abc123', internalDate: '1781118000000' }, 'md'),
    '2026-06-10-project-update--abc123.md'
  );
});

test('renders plain text email as Markdown with frontmatter', async () => {
  const raw = makeRawEmail(
    {
      Subject: 'Hello',
      From: 'Sender <sender@example.com>',
      To: 'Recipient <recipient@example.com>',
      Date: 'Wed, 10 Jun 2026 12:00:00 -0700',
      'Message-ID': '<message@example.com>'
    },
    'Plain body'
  );
  const rendered = await renderMarkdownEmail(
    Buffer.from(raw),
    {
      id: 'gmail-id',
      threadId: 'thread-id',
      labelIds: ['INBOX'],
      internalDate: '1781118000000'
    },
    'target'
  );

  assert.match(rendered.content, /gmail_message_id: "gmail-id"/);
  assert.match(rendered.content, /from: "Sender <sender@example.com>"/);
  assert.match(rendered.content, /Plain body/);
});

test('renders HTML-only email body as Markdown', async () => {
  const raw = makeRawEmail(
    {
      Subject: 'HTML',
      'Content-Type': 'text/html; charset=utf-8'
    },
    '<h1>Hello</h1><p><strong>World</strong></p>'
  );
  const rendered = await renderMarkdownEmail(
    Buffer.from(raw),
    { id: 'gmail-id', threadId: '', labelIds: [], internalDate: '0' },
    'target'
  );

  assert.match(rendered.content, /# Hello/);
  assert.match(rendered.content, /\*\*World\*\*/);
});

test('syncs email target as eml and then skips unchanged message', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gdrive-fetcher-gmail-'));
  const raw = makeRawEmail(
    {
      Subject: 'Sync Me',
      Date: 'Wed, 10 Jun 2026 12:00:00 -0700'
    },
    'Body'
  );
  const target = {
    key: 'mail',
    query: 'label:test',
    outputDir: tmpDir,
    absoluteOutputDir: tmpDir,
    format: 'eml',
    maxResults: null
  };

  const first = await syncEmailTarget(
    target,
    makeGmail(
      { one: { raw, internalDate: '1781118000000' } },
      [{ messages: [{ id: 'one' }] }]
    )
  );

  assert.deepEqual(first, { synced: 1, skipped: 0, warnings: 0, failures: 0 });

  const files = await fs.readdir(tmpDir);
  assert.equal(files.includes('2026-06-10-sync-me--one.eml'), true);
  assert.equal(files.includes(DEFAULT_EMAIL_SYNC_STATE_FILE_NAME), true);

  const second = await syncEmailTarget(
    target,
    makeGmail(
      { one: { raw, internalDate: '1781118000000' } },
      [{ messages: [{ id: 'one' }] }]
    )
  );

  assert.deepEqual(second, { synced: 0, skipped: 1, warnings: 0, failures: 0 });
});
