import { snapshotFiles } from '../src/usage-snapshot.js';
import { readProfile } from '../src/profile.js';
import { importError, startViewer } from './app.js';

if (typeof document === 'undefined') {
  self.onmessage = async ({ data }) => {
    try {
      if (Array.isArray(data)) {
        self.postMessage({ snapshot: await snapshotFiles(data, Date.now()) });
        return;
      }
      const profile = await readProfile(data.stream(), { maxBytes: 128 * 1024 * 1024 });
      self.postMessage({ profile });
    } catch (error) {
      self.postMessage({ error: importError(error) });
    }
  };
} else {
  const read = (id) => JSON.parse(document.getElementById(id).textContent);
  startViewer(read('initial'), read('translations'));
}
