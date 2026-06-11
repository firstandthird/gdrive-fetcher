const fs = require('node:fs/promises');
const path = require('node:path');
const process = require('node:process');

const {
  DEFAULT_CREDENTIALS_PATH,
  DEFAULT_TOKEN_PATH,
  authorize,
  validateOAuthClientFile
} = require('./google-auth');
const { DEFAULT_CONFIG_PATH, loadSyncTargets, resolvePath } = require('./config');
const { DOCS_READONLY_SCOPE, DRIVE_READONLY_SCOPE } = require('./drive-sync');
const { GMAIL_READONLY_SCOPE } = require('./gmail-sync');
const { fetchTargets } = require('./fetch');

function printHelp() {
  console.log(`Fetch configured Google Drive files, folders, and Gmail messages.

Usage:
  gdrive-fetcher set-console-app --file ./oauth-client.json
  gdrive-fetcher login
  gdrive-fetcher fetch --config ./gdrive-fetcher.config.json

Commands:
  set-console-app   Save a Google OAuth client JSON under ~/.config/gdrive-fetcher.
  login             Run Google OAuth and cache a refresh token.
  fetch             Fetch configured files, folders, and emails.

Global options:
  -h, --help        Show this help message.
`);
}

function printFetchHelp() {
  console.log(`Fetch configured Google Drive and Gmail targets.

Usage:
  gdrive-fetcher fetch --config ./gdrive-fetcher.config.json
  gdrive-fetcher fetch --only invoices,docs

Options:
  --config <path>       Config file path. Defaults to ./gdrive-fetcher.config.json.
  --only <keys>         Comma-separated target keys to fetch.
  --files-only          Fetch only fileSyncs targets.
  --folders-only        Fetch only folderSyncs targets.
  --emails-only         Fetch only emailSyncs targets.
  --credentials <path>  OAuth client JSON path.
  --token <path>        Cached OAuth token path.
  -h, --help            Show this help message.
`);
}

function printLoginHelp() {
  console.log(`Authenticate with Google.

Usage:
  gdrive-fetcher login

Options:
  --credentials <path>  OAuth client JSON path.
  --token <path>        Cached OAuth token path.
  --force              Force a new OAuth login even if a token exists.
  -h, --help            Show this help message.
`);
}

function printSetConsoleAppHelp() {
  console.log(`Save a Google OAuth client JSON.

Usage:
  gdrive-fetcher set-console-app --file ./oauth-client.json

Options:
  --file <path>         Google OAuth client JSON downloaded from Google Cloud.
  --credentials <path>  Destination path. Defaults to ~/.config/gdrive-fetcher/google-oauth-client.json.
  -h, --help            Show this help message.
`);
}

function splitList(value, flagName = '--only') {
  const items = value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

  if (items.length === 0) {
    throw new Error(`Expected at least one value after ${flagName}.`);
  }

  return items;
}

function readValue(argv, index, flagName) {
  const value = argv[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(`Missing value for ${flagName}.`);
  }

  return value;
}

function setFetchMode(options, nextMode, flagName) {
  if (options.mode !== 'all' && options.mode !== nextMode) {
    throw new Error(`${flagName} cannot be used with another --*-only mode.`);
  }

  options.mode = nextMode;
}

function parseFetchArgs(argv) {
  const options = {
    configPath: DEFAULT_CONFIG_PATH,
    onlyKeys: null,
    mode: 'all',
    credentialsPath: DEFAULT_CREDENTIALS_PATH,
    tokenPath: DEFAULT_TOKEN_PATH,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--config') {
      options.configPath = resolvePath(readValue(argv, index, '--config'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--config=')) {
      options.configPath = resolvePath(arg.slice('--config='.length));
      continue;
    }
    if (arg === '--only') {
      options.onlyKeys = splitList(readValue(argv, index, '--only'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--only=')) {
      options.onlyKeys = splitList(arg.slice('--only='.length));
      continue;
    }
    if (arg === '--files-only') {
      setFetchMode(options, 'files-only', '--files-only');
      continue;
    }
    if (arg === '--folders-only') {
      setFetchMode(options, 'folders-only', '--folders-only');
      continue;
    }
    if (arg === '--emails-only') {
      setFetchMode(options, 'emails-only', '--emails-only');
      continue;
    }
    if (arg === '--credentials') {
      options.credentialsPath = resolvePath(readValue(argv, index, '--credentials'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--credentials=')) {
      options.credentialsPath = resolvePath(arg.slice('--credentials='.length));
      continue;
    }
    if (arg === '--token') {
      options.tokenPath = resolvePath(readValue(argv, index, '--token'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--token=')) {
      options.tokenPath = resolvePath(arg.slice('--token='.length));
      continue;
    }

    throw new Error(`Unknown fetch argument: ${arg}`);
  }

  return options;
}

function parseLoginArgs(argv) {
  const options = {
    credentialsPath: DEFAULT_CREDENTIALS_PATH,
    tokenPath: DEFAULT_TOKEN_PATH,
    force: false,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--force') {
      options.force = true;
      continue;
    }
    if (arg === '--credentials') {
      options.credentialsPath = resolvePath(readValue(argv, index, '--credentials'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--credentials=')) {
      options.credentialsPath = resolvePath(arg.slice('--credentials='.length));
      continue;
    }
    if (arg === '--token') {
      options.tokenPath = resolvePath(readValue(argv, index, '--token'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--token=')) {
      options.tokenPath = resolvePath(arg.slice('--token='.length));
      continue;
    }

    throw new Error(`Unknown login argument: ${arg}`);
  }

  return options;
}

function parseSetConsoleAppArgs(argv) {
  const options = {
    sourcePath: null,
    credentialsPath: DEFAULT_CREDENTIALS_PATH,
    help: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--file') {
      options.sourcePath = resolvePath(readValue(argv, index, '--file'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--file=')) {
      options.sourcePath = resolvePath(arg.slice('--file='.length));
      continue;
    }
    if (arg === '--credentials') {
      options.credentialsPath = resolvePath(readValue(argv, index, '--credentials'));
      index += 1;
      continue;
    }
    if (arg.startsWith('--credentials=')) {
      options.credentialsPath = resolvePath(arg.slice('--credentials='.length));
      continue;
    }

    throw new Error(`Unknown set-console-app argument: ${arg}`);
  }

  return options;
}

async function runSetConsoleApp(argv) {
  const options = parseSetConsoleAppArgs(argv);
  if (options.help) {
    printSetConsoleAppHelp();
    return;
  }
  if (!options.sourcePath) {
    throw new Error('Missing required --file <path>.');
  }

  await validateOAuthClientFile(options.sourcePath);
  await fs.mkdir(path.dirname(options.credentialsPath), { recursive: true });
  await fs.copyFile(options.sourcePath, options.credentialsPath);
  console.log(`Saved Google OAuth client to ${options.credentialsPath}`);
}

async function runLogin(argv) {
  const options = parseLoginArgs(argv);
  if (options.help) {
    printLoginHelp();
    return;
  }

  await authorize(
    options.credentialsPath,
    options.tokenPath,
    [DRIVE_READONLY_SCOPE, DOCS_READONLY_SCOPE, GMAIL_READONLY_SCOPE],
    { forceLogin: options.force }
  );
}

async function runFetch(argv) {
  const options = parseFetchArgs(argv);
  if (options.help) {
    printFetchHelp();
    return;
  }

  const configDir = path.dirname(options.configPath);
  const { fileTargets, folderTargets, emailTargets } = await loadSyncTargets(options.configPath, {
    cwd: configDir
  });
  await fetchTargets({
    authorize,
    credentialsPath: options.credentialsPath,
    tokenPath: options.tokenPath,
    fileTargets,
    folderTargets,
    emailTargets,
    onlyKeys: options.onlyKeys,
    mode: options.mode,
    cwd: configDir
  });
}

async function main(rawArgv = process.argv.slice(2)) {
  const [command, ...argv] = rawArgv;

  if (!command || command === '-h' || command === '--help') {
    printHelp();
    return;
  }

  if (command === 'set-console-app') {
    await runSetConsoleApp(argv);
    return;
  }
  if (command === 'login') {
    await runLogin(argv);
    return;
  }
  if (command === 'fetch') {
    await runFetch(argv);
    return;
  }

  throw new Error(`Unknown command: ${command}`);
}

module.exports = {
  main,
  parseFetchArgs,
  parseLoginArgs,
  parseSetConsoleAppArgs,
  runFetch,
  runLogin,
  runSetConsoleApp,
  splitList
};
