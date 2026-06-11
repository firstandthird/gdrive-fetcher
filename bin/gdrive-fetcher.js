#!/usr/bin/env node

const { main } = require('../src/cli');

main().catch((error) => {
  const { formatError } = require('../src/google-auth');
  console.error(formatError(error));
  process.exitCode = 1;
});
