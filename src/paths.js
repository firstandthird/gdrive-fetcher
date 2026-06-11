const os = require('node:os');
const path = require('node:path');

const APP_NAME = 'gdrive-fetcher';
const OAUTH_CLIENT_FILE_NAME = 'google-oauth-client.json';
const OAUTH_TOKEN_FILE_NAME = 'google-oauth-token.json';

function getConfigDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.config', APP_NAME);
}

function getDefaultCredentialsPath(homeDir = os.homedir()) {
  return path.join(getConfigDir(homeDir), OAUTH_CLIENT_FILE_NAME);
}

function getDefaultTokenPath(homeDir = os.homedir()) {
  return path.join(getConfigDir(homeDir), OAUTH_TOKEN_FILE_NAME);
}

function resolvePath(targetPath, cwd = process.cwd()) {
  return path.isAbsolute(targetPath) ? targetPath : path.resolve(cwd, targetPath);
}

module.exports = {
  APP_NAME,
  OAUTH_CLIENT_FILE_NAME,
  OAUTH_TOKEN_FILE_NAME,
  getConfigDir,
  getDefaultCredentialsPath,
  getDefaultTokenPath,
  resolvePath
};
