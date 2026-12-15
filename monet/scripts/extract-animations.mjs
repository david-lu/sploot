#!/usr/bin/env node
/**
 * Pulls animation loops out of a rigged glTF into a small .glb (the
 * skeleton and the clips, nothing else). Made for the locomotion loops of
 * Quaternius's Universal Animation Library
 * (CC0; https://quaternius.com/packs/universalanimationlibrary.html, the
 * standard edition's AnimationLibrary_Godot_Standard.gltf + .bin) into a
 * small .glb for monet: the skeleton (no mesh, no skin), the body's and
 * fingers' bones, and the clips monet's characters use.
 *
 *   node scripts/extract-animations.mjs path/to/AnimationLibrary_Godot_Standard.gltf public/animations/ual.glb
 *
 * The clips are the animator's keys as they are: monet retargets them onto
 * a character when it loads one (src/retarget.ts).
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const [src, out, clipList] = process.argv.slice(2);
if (!src || !out) {
  console.error('usage: node scripts/extract-animations.mjs <in.gltf|in.glb> <out.glb> [Clip,Names,...]');
  process.exit(1);
}
const KEEP = clipList ? clipList.split(',') : ['Idle_Loop', 'Walk_Loop', 'Jog_Fwd_Loop', 'Sprint_Loop', 'Jump_Start', 'Jump_Loop', 'Jump_Land'];

let g, bins;
const file = readFileSync(src);
if (file.toString('latin1', 0, 4) === 'glTF') {
  // (A .glb: its JSON chunk and its one binary chunk.)
  let at = 12;
  while (at < file.length) {
    const len = file.readUInt32LE(at), type = file.readUInt32LE(at + 4), body = file.subarray(at + 8, at + 8 + len);
    if (type === 0x4e4f534a) g = JSON.parse(body.toString('utf8'));
    else if (type === 0x004e4942) bins = [body];
    at += 8 + len;
  }
} else {
  g = JSON.parse(file.toString('utf8'));
  bins = g.buffers.map((b) => readFileSync(resolve(dirname(src), b.uri)));
}
const COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
const read = (i) => {
  const a = g.accessors[i], v = g.bufferViews[a.bufferView];
  if (a.componentType !== 5126) throw new Error(`accessor ${i}: not float`);
  const n = COUNT[a.type], stride = v.byteStride ?? n * 4, buf = bins[v.buffer];
  const base = (v.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const outv = new Float32Array(a.count * n);
  for (let k = 0; k < a.count; k++) for (let c = 0; c < n; c++) outv[k * n + c] = buf.readFloatLE(base + k * stride + c * 4);
  return { data: outv, type: a.type };
};

// The skeleton: every node from 'root' down, the rig's controls left out.
const control = (n) => /IK|control-|slot/.test(n.name ?? '');
const rootIndex = g.nodes.findIndex((n) => n.name === 'root' && n.mesh === undefined);
const keep = [];
const visit = (i) => {
  keep.push(i);
  for (const c of g.nodes[i].children ?? []) if (!control(g.nodes[c])) visit(c);
};
visit(rootIndex);
const newIndex = new Map(keep.map((i, k) => [i, k]));
const nodes = keep.map((i) => {
  const n = g.nodes[i];
  const node = { name: n.name };
  for (const k of ['translation', 'rotation', 'scale']) if (n[k]) node[k] = n[k];
  const children = (n.children ?? []).filter((c) => newIndex.has(c)).map((c) => newIndex.get(c));
  if (children.length) node.children = children;
  return node;
});

// The data, re-packed as plain float arrays.
const chunks = [];
let length = 0;
const bufferViews = [], accessors = [];
// Tracks exported on the same frames can share one time accessor.
const shared = new Map();
const add = ({ data, type }, minmax) => {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  const key = type + ':' + bytes.toString('base64');
  if (shared.has(key)) return shared.get(key);
  shared.set(key, accessors.length);
  bufferViews.push({ buffer: 0, byteOffset: length, byteLength: bytes.length });
  chunks.push(bytes);
  length += bytes.length;
  const acc = { bufferView: bufferViews.length - 1, componentType: 5126, count: data.length / COUNT[type], type };
  if (minmax) { acc.min = [Math.min(...data)]; acc.max = [Math.max(...data)]; }
  accessors.push(acc);
  return accessors.length - 1;
};
const animations = [];
for (const name of KEEP) {
  const a = g.animations.find((x) => x.name === name);
  if (!a) throw new Error(`no ${name} in ${src}`);
  const samplers = [], channels = [];
  for (const ch of a.channels) {
    if (!newIndex.has(ch.target.node)) continue;
    const s = a.samplers[ch.sampler];
    samplers.push({ input: add(read(s.input), true), output: add(read(s.output)), interpolation: s.interpolation ?? 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node: newIndex.get(ch.target.node), path: ch.target.path } });
  }
  animations.push({ name, samplers, channels });
}

const json = {
  asset: { version: '2.0', generator: 'monet extract-ual', copyright: g.asset?.copyright ?? process.env.COPYRIGHT ?? '' },
  scene: 0, scenes: [{ nodes: [0] }],
  nodes, animations, accessors, bufferViews,
  buffers: [{ byteLength: length }],
};
const pad = (b, fill) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4, fill)]);
const jsonBytes = pad(Buffer.from(JSON.stringify(json)), 0x20);
const binBytes = pad(Buffer.concat(chunks), 0);
const header = Buffer.alloc(12);
header.writeUInt32LE(0x46546c67, 0);
header.writeUInt32LE(2, 4);
header.writeUInt32LE(12 + 8 + jsonBytes.length + 8 + binBytes.length, 8);
const chunk = (type, b) => { const h = Buffer.alloc(8); h.writeUInt32LE(b.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, b]); };
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, Buffer.concat([header, chunk(0x4e4f534a, jsonBytes), chunk(0x004e4942, binBytes)]));
console.log(`${out}: ${nodes.length} joints, ${animations.length} clips, ${(12 + 16 + jsonBytes.length + binBytes.length) / 1024 | 0} KB`);
