#!/usr/bin/env node
/**
 * Motion capture (.bvh, as the CMU Graphics Lab Motion Capture Database's:
 * http://mocap.cs.cmu.edu, free to use) → a small .glb of the skeleton and
 * clips, for monet's retarget.ts to lay on a character.
 *
 *   node scripts/bvh-to-glb.mjs out.glb name=file.bvh:from-to[:mirror] [name=file.bvh:from-to ...]
 *   node scripts/bvh-to-glb.mjs --look file.bvh      (prints when each foot's off the ground)
 *
 * from-to are frames of the capture. Each clip is made to play on the spot,
 * facing the way the skeleton rests: the hips kept where they rest, and the
 * whole body turned so the way it was travelling is straight ahead. (The
 * game moves her; the clip only poses her.)
 */
import { readFileSync, writeFileSync } from 'node:fs';

const qmul = (a, b) => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const qrot = (q, v) => { const p = qmul(qmul(q, [v[0], v[1], v[2], 0]), [-q[0], -q[1], -q[2], q[3]]); return [p[0], p[1], p[2]]; };
const axis = (c, deg) => { const h = (deg * Math.PI) / 360, s = Math.sin(h); return [c === 'X' ? s : 0, c === 'Y' ? s : 0, c === 'Z' ? s : 0, Math.cos(h)]; };

function parse(path) {
  const lines = readFileSync(path, 'utf8').split(/\r?\n/).map((l) => l.trim());
  const joints = [], stack = [];
  let i = 0, channels = 0;
  for (; !lines[i].startsWith('MOTION'); i++) {
    const w = lines[i].split(/\s+/);
    if (w[0] === 'ROOT' || w[0] === 'JOINT') { joints.push({ name: w[1], parent: stack.length ? stack[stack.length - 1] : -1, offset: [0, 0, 0], chan: [], at: 0, end: null }); stack.push(joints.length - 1); }
    else if (w[0] === 'End') { stack.push(-2); }
    else if (w[0] === 'OFFSET') { const o = w.slice(1, 4).map(Number), top = stack[stack.length - 1]; if (top === -2) joints[stack[stack.length - 2]].end = o; else joints[top].offset = o; }
    else if (w[0] === 'CHANNELS') { const j = joints[stack[stack.length - 1]]; j.chan = w.slice(2); j.at = channels; channels += j.chan.length; }
    else if (w[0] === '}') stack.pop();
  }
  const n = Number(lines[i + 1].split(/\s+/)[1]), dt = Number(lines[i + 2].split(/\s+/)[2]);
  const frames = [];
  for (let k = 0; k < n; k++) frames.push(lines[i + 3 + k].split(/\s+/).map(Number));
  return { joints, frames, dt };
}
/** A frame's local turns, and the root's place. */
function pose(b, f) {
  const row = b.frames[f], q = [], at = [0, 0, 0];
  for (const j of b.joints) {
    let r = [0, 0, 0, 1];
    j.chan.forEach((c, k) => { const v = row[j.at + k]; if (c.endsWith('position')) at['XYZ'.indexOf(c[0])] = v; else r = qmul(r, axis(c[0], v)); });
    q.push(r);
  }
  return { q, at };
}
/** Every joint's place in the world. */
function world(b, p) {
  const Q = [], P = [];
  b.joints.forEach((j, i) => {
    if (j.parent < 0) { Q.push(p.q[i]); P.push(p.at); return; }
    const o = qrot(Q[j.parent], j.offset);
    P.push([P[j.parent][0] + o[0], P[j.parent][1] + o[1], P[j.parent][2] + o[2]]); Q.push(qmul(Q[j.parent], p.q[i]));
  });
  return P;
}

const args = process.argv.slice(2);
if (args[0] === '--look') {
  const b = parse(args[1]), ix = (n) => b.joints.findIndex((j) => j.name === n);
  const L = ix('LeftToeBase'), R = ix('RightToeBase'), H = 0;
  const rows = b.frames.map((_, f) => { const P = world(b, pose(b, f)); return [P[H], P[L][1], P[R][1]]; });
  const floor = Math.min(...rows.slice(1).flatMap((r) => [r[1], r[2]]));
  console.log(`${b.frames.length} frames at ${(1 / b.dt).toFixed(0)}/s; floor ${floor.toFixed(2)}`);
  for (let f = 0; f < rows.length; f += 4) { const [h, l, r] = rows[f]; console.log(String(f).padStart(4), 'hips', h.map((v) => v.toFixed(1).padStart(7)).join(''), ' L', (l - floor).toFixed(1).padStart(5), ' R', (r - floor).toFixed(1).padStart(5), l - floor > 2 && r - floor > 2 ? '  AIR' : ''); }
  process.exit(0);
}

const other = (n) => (n.startsWith('Left') ? 'Right' + n.slice(4) : n.startsWith('Right') ? 'Left' + n.slice(5) : /^L[A-Z]/.test(n) ? 'R' + n.slice(1) : /^R[A-Z]/.test(n) ? 'L' + n.slice(1) : n);
const out = args[0];
let skeleton = null;
const g = { asset: { version: '2.0', generator: 'soar bvh-to-glb' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [], animations: [], accessors: [], bufferViews: [], buffers: [{ byteLength: 0 }] };
const chunks = []; let length = 0;
const add = (typed, type, extra = {}) => {
  const buf = Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength);
  g.bufferViews.push({ buffer: 0, byteOffset: length, byteLength: buf.length }); chunks.push(buf); length += buf.length;
  g.accessors.push({ bufferView: g.bufferViews.length - 1, componentType: 5126, count: typed.length / { SCALAR: 1, VEC3: 3, VEC4: 4 }[type], type, ...extra });
  return g.accessors.length - 1;
};
for (const a of args.slice(1)) {
  const [, name, file, from, to, flip] = a.match(/^(\w+)=(.+):(\d+)-(\d+)(:mirror)?$/);
  const b = parse(file), f0 = Number(from), f1 = Number(to), STEP = 2;
  if (!skeleton) {
    skeleton = b;
    // (Standing height: her legs' length, straight, and the ankle's above the floor.)
    const ix = (n) => b.joints.findIndex((j) => j.name === n), len = (i) => Math.hypot(...b.joints[i].offset);
    const stand = len(ix('LeftLeg')) + len(ix('LeftFoot')) - b.joints[ix('LeftToeBase')].offset[1];
    b.stand = stand;
    b.joints.forEach((j, i) => g.nodes.push({ name: j.name, translation: j.parent < 0 ? [0, stand, 0] : j.offset, children: b.joints.flatMap((c, k) => (c.parent === i ? [k] : [])) }));
    for (const n of g.nodes) if (!n.children.length) delete n.children;
  }
  // The way she was going, over the clip: turned to straight ahead (+z, as the skeleton rests).
  const a0 = pose(b, f0).at, a1 = pose(b, f1).at, yaw = Math.atan2(a1[0] - a0[0], a1[2] - a0[2]);
  const turn = axis('Y', (-yaw * 180) / Math.PI);
  const times = [], rots = b.joints.map(() => []);
  for (let f = f0; f <= f1; f += STEP) {
    const p = pose(b, f);
    times.push((f - f0) * b.dt);
    p.q[0] = qmul(turn, p.q[0]);
    // (Mirrored: left for right, each turn reflected in the plane between them.)
    if (flip) p.q = b.joints.map((j, i) => { const o = b.joints.findIndex((k) => k.name === other(j.name)), q = p.q[o < 0 ? i : o]; return [q[0], -q[1], -q[2], q[3]]; });
    p.q.forEach((q, i) => { const last = rots[i].slice(-4); if (last.length && last[0] * q[0] + last[1] * q[1] + last[2] * q[2] + last[3] * q[3] < 0) q = q.map((v) => -v); rots[i].push(...q); });
  }
  const input = add(Float32Array.from(times), 'SCALAR', { min: [0], max: [times[times.length - 1]] });
  const anim = { name, channels: [], samplers: [] };
  b.joints.forEach((j, i) => {
    const node = g.nodes.findIndex((n) => n.name === j.name);
    anim.samplers.push({ input, output: add(Float32Array.from(rots[i]), 'VEC4'), interpolation: 'LINEAR' });
    anim.channels.push({ sampler: anim.samplers.length - 1, target: { node, path: 'rotation' } });
  });
  g.animations.push(anim);
  { const mid = pose(b, Math.round((f0 + f1) / 2)); mid.q[0] = qmul(turn, mid.q[0]); const P = world(b, mid), ix = (n) => b.joints.findIndex((j) => j.name === n); console.log(`  (${(P[ix('LeftFoot')][2] > P[ix('RightFoot')][2]) !== !!flip ? 'left' : 'right'} leg ahead mid-clip)`); }
  console.log(`${name}: frames ${f0}-${f1} of ${file}, ${times[times.length - 1].toFixed(2)} s`);
}
g.buffers[0].byteLength = length;
let json = Buffer.from(JSON.stringify(g)); json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
const bin = Buffer.concat(chunks), head = Buffer.alloc(12), jh = Buffer.alloc(8), bh = Buffer.alloc(8);
head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
jh.writeUInt32LE(json.length, 0); jh.writeUInt32LE(0x4e4f534a, 4); bh.writeUInt32LE(bin.length, 0); bh.writeUInt32LE(0x004e4942, 4);
writeFileSync(out, Buffer.concat([head, jh, json, bh, bin]));
console.log(`${out}: ${g.nodes.length} joints, ${g.animations.length} clips, ${Math.round((20 + json.length + 8 + bin.length) / 1024)} KB`);
