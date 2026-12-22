import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { readProfile, readObservation } from './profile.js';

export function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

export async function regularFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile()) throw Error('Choose a regular file. Symbolic links are skipped.');
  const handle = await open(
    path,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || info.dev !== stat.dev || info.ino !== stat.ino)
      throw Error('The file changed while opening. Try again.');
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function analyzeFile(path: string) {
  return readFileWith(path, readProfile);
}
export function previewFile(path: string, options: Parameters<typeof readObservation>[1]) {
  return readFileWith(path, (stream) => readObservation(stream, options));
}

async function readFileWith<T>(path: string, consume: (stream: AsyncIterable<Uint8Array>) => Promise<T>) {
  const { handle } = await regularFile(path);
  try {
    return await consume(handle.createReadStream({ autoClose: false }));
  } finally {
    await handle.close();
  }
}
