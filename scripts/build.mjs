import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('lib/vendor', { recursive: true });
await copyFile('src/vendor/fzstd.js', 'lib/vendor/fzstd.js');
// The page and its file: worker share this bundle. Neither needs a module loader.
await build({
  entryPoints: ['viewer/entry.js'],
  bundle: true,
  outfile: 'lib/viewer.js',
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  legalComments: 'inline',
  charset: 'utf8',
});
