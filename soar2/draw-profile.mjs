// Assemble a single local report from two separate runs of the built game.
// A subsequent build may restore the report only for the same bundle.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const root = import.meta.dirname;
const cache = resolve(root, 'node_modules/.cache/draw-profile');
const restore = process.argv.includes('--restore');

async function assemble() {
  const read = async name => JSON.parse(await readFile(resolve(cache, name), 'utf8'));
  const gpu = await read('gpu.json');
  const frames = await read('frames.json');
  const index = await readFile(resolve(root, 'dist/index.html'), 'utf8');
  if (gpu.build !== frames.build || !index.includes('src="' + gpu.build + '"')) {
    if (restore) return;
    throw Error('Build changed between runs. Rerun the profile against a single build.');
  }
  assert.deepEqual(gpu.hardware, frames.hardware);
  assert.equal(gpu.chrome, frames.chrome);
  const pictures = {};
  for (const name of Object.keys(gpu.samples)) {
    assert.ok(frames.samples[name]?.intervals.length, 'Missing frame times for ' + name);
    const jpg = await readFile(resolve(cache, name + '.jpg'));
    pictures[name] = 'data:image/jpeg;base64,' + jpg.toString('base64');
  }
  const template = await readFile(resolve(root, 'draw-profile.html'), 'utf8');
  const data = JSON.stringify({ gpu, frames, pictures }).replaceAll('<', '\\u003c');
  await writeFile(resolve(root, 'dist/draw-profile.html'), template.replace('/* CAPTURE */', () => data));
  console.log('Wrote soar2/dist/draw-profile.html');
}

try {
  await assemble();
} catch (error) {
  if (!restore) throw error;
  if (error.code !== 'ENOENT') console.warn('Could not restore local profile', error.message);
}
