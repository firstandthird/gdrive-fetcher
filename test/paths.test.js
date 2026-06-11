const assert = require('node:assert/strict');
const test = require('node:test');

const {
  getConfigDir,
  getDefaultCredentialsPath,
  getDefaultTokenPath,
  resolvePath
} = require('../src/paths');

test('stores secrets under ~/.config/gdrive-fetcher', () => {
  assert.equal(getConfigDir('/home/test'), '/home/test/.config/gdrive-fetcher');
  assert.equal(
    getDefaultCredentialsPath('/home/test'),
    '/home/test/.config/gdrive-fetcher/google-oauth-client.json'
  );
  assert.equal(
    getDefaultTokenPath('/home/test'),
    '/home/test/.config/gdrive-fetcher/google-oauth-token.json'
  );
});

test('resolves relative paths against a supplied cwd', () => {
  assert.equal(resolvePath('config.json', '/repo'), '/repo/config.json');
  assert.equal(resolvePath('/tmp/config.json', '/repo'), '/tmp/config.json');
});
