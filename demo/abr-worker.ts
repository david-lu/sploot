import { readAbr } from 'ag-psd';

// ABR libraries may contain hundreds of compressed samples. Do the parsing
// off the UI thread and transfer the decoded pixels without another copy.
self.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    const abr = readAbr(new Uint8Array(data), { totalMemoryLimit: 256 * 1024 * 1024 });
    const buffers = [...abr.samples.map(s => s.alpha.buffer), ...abr.patterns.map(p => p.data.buffer)];
    self.postMessage({ abr }, { transfer: [...new Set(buffers)] });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : 'Could not read ABR' });
  }
};
