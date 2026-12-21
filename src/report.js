import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const readJSON = async (path) => JSON.parse(await read(path));
const inlineJSON = (value) =>
  JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');

// The same source must also run as a classic worker from a file: URL.
// Inline only local named imports and remove module syntax at build time.
export async function buildReport(profile) {
  const sources = [
    'vendor/fzstd.js',
    'metrics.js',
    'scan.js',
    'accounting.js',
    'profile.js',
    'summary.js',
    'demo.js',
    '../viewer/app.js',
  ];
  const modules = await Promise.all(sources.map(read));
  const code = modules
    .map((source) => source.replace(/^import \{[^\n]+\} from '[./\w-]+\.js';$/gm, ''))
    .join('\n')
    .replace(/^export \{ Decompress \};$/m, '')
    .replace(/^export (?=(?:async )?(?:function|const|var) )/gm, '');
  if (/^(?:import|export)\s/m.test(code) || /<\/script/i.test(code))
    throw Error('Unsupported viewer source.');
  const [shell, css, manifest, english, chinese] = await Promise.all([
    read('../viewer/index.html'),
    read('../viewer/style.css'),
    readJSON('../package.json'),
    readJSON('../viewer/locales/en.json'),
    readJSON('../viewer/locales/zh-CN.json'),
  ]);
  return shell
    .replace('{{VERSION}}', () => manifest.version)
    .replace('/* STYLE */', () => css)
    .replace('/* APP */', () => code)
    .replace('/* LOCALES */', () => inlineJSON({ en: english, 'zh-CN': chinese }))
    .replace('/* REPORT */', () => inlineJSON(profile));
}
