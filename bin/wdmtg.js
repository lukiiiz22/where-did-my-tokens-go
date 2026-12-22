#!/usr/bin/env node
import { createRequire } from 'node:module';

const { version } = createRequire(import.meta.url)('../package.json');
try {
  const { main } = await import('../lib/cli.js');
  await main(version);
} catch (error) {
  const safe = {
    EEXIST: 'Output already exists. Choose a new name.',
    ENOENT: 'File or directory not found.',
    EACCES: 'Permission denied.',
    EISDIR: 'Expected a file.',
    EPERM: 'Permission denied.',
    ERR_MODULE_NOT_FOUND: 'Build the checkout with npm ci and npm run build first.',
    ERR_ENCODING_INVALID_ENCODED_DATA: 'Choose UTF-8 JSONL or a supported Zstandard archive.',
  };
  const message =
    safe[error.code] ||
    (error.code ? 'Cannot complete this command. Check the file and options with --help.' : error.message);
  console.error('wdmtg: ' + message);
  process.exitCode = 1;
}
