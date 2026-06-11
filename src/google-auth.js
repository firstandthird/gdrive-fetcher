const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const process = require('node:process');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const {
  getDefaultCredentialsPath,
  getDefaultTokenPath,
  resolvePath
} = require('./paths');

const AUTH_TIMEOUT_MS = 5 * 60 * 1000;
const DEFAULT_CREDENTIALS_PATH = getDefaultCredentialsPath();
const DEFAULT_TOKEN_PATH = getDefaultTokenPath();

function formatError(error) {
  if (!error) {
    return 'Unknown error.';
  }

  if (typeof error === 'string') {
    return error;
  }

  const apiMessage = error.response?.data?.error?.message;
  if (apiMessage) {
    return apiMessage;
  }

  if (Array.isArray(error.errors) && error.errors[0]?.message) {
    return error.errors[0].message;
  }

  if (error.message) {
    if (error.code === 'EPERM' && error.syscall === 'listen') {
      return `Could not start the local OAuth callback listener on ${error.address || 'localhost'}. Check whether local listener sockets are blocked, then rerun login.`;
    }
    return error.message;
  }

  return String(error);
}

function loadGoogleLibraries() {
  try {
    // eslint-disable-next-line global-require
    const { OAuth2Client } = require('google-auth-library');
    // eslint-disable-next-line global-require
    const { google } = require('googleapis');
    return { OAuth2Client, google };
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') {
      throw new Error('Missing dependencies. Run "npm install" before using gdrive-fetcher.');
    }
    throw error;
  }
}

async function loadSavedCredentialsIfExist(google, tokenPath) {
  try {
    const content = await fs.readFile(tokenPath, 'utf8');
    return google.auth.fromJSON(JSON.parse(content));
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

function normalizeRedirectUri(redirectUriValue) {
  const redirectUri = new URL(redirectUriValue || 'http://localhost');

  if (!['localhost', '127.0.0.1'].includes(redirectUri.hostname)) {
    throw new Error('OAuth client redirect URI must use localhost or 127.0.0.1.');
  }

  redirectUri.hostname = 'localhost';
  if (redirectUri.pathname === '') {
    redirectUri.pathname = '/';
  }

  return redirectUri;
}

async function loadOAuthClientInfo(credentialsPath) {
  let content;
  try {
    content = await fs.readFile(credentialsPath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(
        `Google OAuth client file not found at ${credentialsPath}. Run "gdrive-fetcher set-console-app --file <path>" first.`
      );
    }
    throw error;
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(`OAuth client file is not valid JSON: ${error.message}`);
  }

  const keys = parsed.installed || parsed.web;
  if (!keys?.client_id || !keys?.client_secret) {
    throw new Error(
      'OAuth client file must contain an "installed" or "web" client with client_id and client_secret.'
    );
  }

  return {
    clientId: keys.client_id,
    clientSecret: keys.client_secret,
    redirectUri: normalizeRedirectUri(keys.redirect_uris?.[0])
  };
}

async function validateOAuthClientFile(credentialsPath) {
  await loadOAuthClientInfo(credentialsPath);
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      resolve(server.address());
    });
  });
}

async function openBrowser(url) {
  const execFileAsync = promisify(execFile);
  const commandByPlatform = {
    darwin: ['open'],
    win32: ['cmd', ['/c', 'start', '', url]],
    linux: ['xdg-open']
  };
  const entry = commandByPlatform[process.platform];

  if (!entry) {
    return false;
  }

  const [command, extraArgs = []] = entry;
  const args = process.platform === 'win32' ? extraArgs : [...extraArgs, url];

  try {
    await execFileAsync(command, args);
    return true;
  } catch {
    return false;
  }
}

async function getAuthorizationCode(oauth2Client, redirectUri, scopes) {
  const server = http.createServer();
  let timeoutId;

  const codePromise = new Promise((resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`Timed out waiting for Google OAuth callback after ${AUTH_TIMEOUT_MS / 60000} minutes.`));
    }, AUTH_TIMEOUT_MS);

    server.on('request', (req, res) => {
      const requestUrl = new URL(req.url, redirectUri);

      if (requestUrl.pathname !== redirectUri.pathname) {
        res.statusCode = 404;
        res.end('Not found.');
        return;
      }

      if (requestUrl.searchParams.has('error')) {
        const message =
          requestUrl.searchParams.get('error_description') ||
          requestUrl.searchParams.get('error') ||
          'Authorization rejected.';
        res.statusCode = 400;
        res.end('Authorization rejected. You can close this tab.');
        reject(new Error(message));
        return;
      }

      const code = requestUrl.searchParams.get('code');
      if (!code) {
        res.statusCode = 400;
        res.end('No authentication code received. You can close this tab.');
        reject(new Error('Google OAuth callback did not include a code.'));
        return;
      }

      res.end('Authentication successful. You can close this tab.');
      resolve(code);
    });
  });

  try {
    console.log('Starting local OAuth callback listener...');
    const address = await listen(server, 0, '127.0.0.1');
    if (!address || typeof address === 'string') {
      throw new Error('Could not determine local OAuth callback port.');
    }

    redirectUri.port = String(address.port);
    const authUrl = oauth2Client.generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: scopes,
      redirect_uri: redirectUri.toString()
    });

    console.log(`Waiting for OAuth login at ${redirectUri.toString()}`);
    console.log(`Open this URL if your browser does not launch automatically:\n${authUrl}\n`);

    const browserOpened = await openBrowser(authUrl);
    if (browserOpened) {
      console.log('Opened the Google login page in your browser.');
    } else {
      console.log('Could not open a browser automatically. Paste the URL above into your browser.');
    }

    return { code: await codePromise, redirectUri: redirectUri.toString() };
  } finally {
    clearTimeout(timeoutId);
    await new Promise((resolve) => server.close(resolve));
  }
}

async function saveCredentials(client, credentialsPath, tokenPath) {
  const key = await loadOAuthClientInfo(credentialsPath);

  if (!client.credentials?.refresh_token) {
    console.warn('Authenticated successfully, but no refresh token was returned, so the session could not be cached.');
    return;
  }

  const payload = JSON.stringify(
    {
      type: 'authorized_user',
      client_id: key.clientId,
      client_secret: key.clientSecret,
      refresh_token: client.credentials.refresh_token
    },
    null,
    2
  );

  await fs.mkdir(path.dirname(tokenPath), { recursive: true });
  await fs.writeFile(tokenPath, payload, 'utf8');
}

async function authorize(credentialsPath, tokenPath, scopes, options = {}) {
  const { OAuth2Client, google } = loadGoogleLibraries();
  const savedClient = await loadSavedCredentialsIfExist(google, tokenPath);

  if (savedClient && !options.forceLogin) {
    console.log(`Using cached Google OAuth token from ${tokenPath}`);
    return { auth: savedClient, google };
  }

  const oauthInfo = await loadOAuthClientInfo(credentialsPath);
  const oauth2Client = new OAuth2Client({
    clientId: oauthInfo.clientId,
    clientSecret: oauthInfo.clientSecret
  });
  const { code, redirectUri } = await getAuthorizationCode(
    oauth2Client,
    new URL(oauthInfo.redirectUri.toString()),
    scopes
  );
  const { tokens } = await oauth2Client.getToken({
    code,
    redirect_uri: redirectUri
  });

  oauth2Client.setCredentials(tokens);
  await saveCredentials(oauth2Client, credentialsPath, tokenPath);
  console.log(`Saved Google OAuth token to ${tokenPath}`);

  return { auth: oauth2Client, google };
}

module.exports = {
  DEFAULT_CREDENTIALS_PATH,
  DEFAULT_TOKEN_PATH,
  authorize,
  formatError,
  loadOAuthClientInfo,
  resolvePath,
  validateOAuthClientFile
};
