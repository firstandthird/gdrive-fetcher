const assert = require('node:assert/strict');
const test = require('node:test');

const {
  parseFetchArgs,
  parseLoginArgs,
  parseSetConsoleAppArgs,
  splitList
} = require('../src/cli');

test('parses fetch target filters', () => {
  const options = parseFetchArgs([
    '--config',
    'custom.json',
    '--only',
    'one,two',
    '--files-only',
    '--credentials',
    '/tmp/client.json',
    '--token',
    '/tmp/token.json'
  ]);

  assert.equal(options.configPath.endsWith('/custom.json'), true);
  assert.deepEqual(options.onlyKeys, ['one', 'two']);
  assert.equal(options.mode, 'files-only');
  assert.equal(options.credentialsPath, '/tmp/client.json');
  assert.equal(options.tokenPath, '/tmp/token.json');
});

test('rejects conflicting fetch modes', () => {
  assert.throws(() => parseFetchArgs(['--files-only', '--folders-only']), /cannot be used/);
  assert.throws(() => parseFetchArgs(['--emails-only', '--files-only']), /cannot be used/);
});

test('parses emails-only fetch mode', () => {
  assert.equal(parseFetchArgs(['--emails-only']).mode, 'emails-only');
});

test('parses login force flag', () => {
  assert.equal(parseLoginArgs(['--force']).force, true);
});

test('parses set-console-app source file', () => {
  const options = parseSetConsoleAppArgs(['--file', 'oauth.json']);
  assert.equal(options.sourcePath.endsWith('/oauth.json'), true);
});

test('splitList rejects empty lists', () => {
  assert.throws(() => splitList(' , '), /Expected at least one value/);
});
