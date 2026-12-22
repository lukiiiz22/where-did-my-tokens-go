import { readFile } from 'node:fs/promises';
import type { Profile } from './types.js';

const read = (name: string) => readFile(new URL(name, import.meta.url), 'utf8');
const inlineJSON = (value: unknown) =>
  JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');

export async function buildReport(profile: Profile) {
  const [code, shell, css, manifest, english, chinese] = await Promise.all([
    read('viewer.js'),
    read('../viewer/index.html'),
    read('../viewer/style.css'),
    read('../package.json'),
    read('../viewer/locales/en.json'),
    read('../viewer/locales/zh-CN.json'),
  ]);
  if (/<\/script/i.test(code)) throw Error('Unsupported viewer source.');
  return shell
    .replace('{{VERSION}}', () => JSON.parse(manifest).version)
    .replace('/* STYLE */', () => css)
    .replace('/* APP */', () => code)
    .replace('/* LOCALES */', () => inlineJSON({ en: JSON.parse(english), 'zh-CN': JSON.parse(chinese) }))
    .replace('/* REPORT */', () => inlineJSON(profile));
}
