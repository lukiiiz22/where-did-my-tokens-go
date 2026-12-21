import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(path, import.meta.url), 'utf8');
const readJSON = async (path) => JSON.parse(await read(path));
const inlineJSON = (value) =>
  JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');

// The offline report is a single native module. Only local, static, single-line
// named imports are allowed in its small set of shared source modules.
export async function buildReport(profile) {
  const sources = ['metrics.js', 'profile.js', 'demo.js', '../viewer/app.js'];
  const modules = await Promise.all(sources.map(read));
  const code = modules
    .map((source) => source.replace(/^import \{[^\n]+\} from '[./\w-]+\.js';$/gm, ''))
    .join('\n');
  if (/^import\s/m.test(code) || /<\/script/i.test(code)) throw Error('Unsupported viewer source.');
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
