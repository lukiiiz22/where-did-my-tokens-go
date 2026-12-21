import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');

// The offline report is a single native module. Only local, static, single-line
// named imports are allowed in its small set of shared source modules.
export async function buildReport(profile) {
  const sources = ['metrics.js', 'profile.js', 'demo.js', '../viewer/app.js'];
  const modules = await Promise.all(sources.map(read));
  const code = modules
    .map((source) => source.replace(/^import \{[^\n]+\} from '[./\w-]+\.js';$/gm, ''))
    .join('\n');
  if (/^import\s/m.test(code) || /<\/script/i.test(code)) throw Error('Unsupported viewer source.');
  const data = JSON.stringify(profile)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026');
  const [shell, css] = await Promise.all([read('../viewer/index.html'), read('../viewer/style.css')]);
  return shell
    .replace('/* STYLE */', () => css)
    .replace('/* APP */', () => code)
    .replace('/* REPORT */', () => data);
}
