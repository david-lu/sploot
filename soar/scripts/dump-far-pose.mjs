/**
 * Dump the idle pose the game itself gives a rifleman and a launcher soldier, as plain triangles, for scripts/bake-far.py.
 * Run from soar with the dev server up: node scripts/dump-far-pose.mjs farpose.json [http://localhost:5181]
 */
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const out = process.argv[2], base = process.argv[3] ?? 'http://localhost:5181';
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-gpu', '--use-angle=metal'] });
const page = await browser.newPage({ baseURL: base, viewport: { width: 900, height: 700 } });
page.setDefaultTimeout(120000); page.on('pageerror', e => console.log('PAGEERROR', e.message)); page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE', m.text().slice(0, 300)); });
await page.goto('/?gallery&debug=1');
await page.waitForFunction(() => window.soar && !document.querySelector('#loading'));
// (Stopped where they stand, with nothing on their minds: the pose is the one they rest in.)
await page.evaluate(() => { soar.gunners.step = () => null; soar.mechs.step = () => null; for (const g of soar.gunners.gunners) { g.speed = 0; g.sees = false; g.lastSeen = null; g.aim = 0; } soar.goTo({ pos: [0, 163, -26], noclip: true, vel: [0, 0, 0], camera: { orbit: [180, 10, 2] } }); });
await page.waitForFunction(() => ['rifle', 'rocket'].every(k => soar.gunnerBodies.bodies.some(b => b.who?.kind === k))); await page.waitForTimeout(2000);
const data = await page.evaluate(() => {
  const res = {};
  for (const kind of ['rifle', 'rocket']) {
    const b = soar.gunnerBodies.bodies.find(b => b.who?.kind === kind);
    if (!b) { res[kind] = null; res.why = { ready: soar.gunnerBodies.ready, who: soar.gunnerBodies.bodies.map(b => b.who?.kind), eye: soar.camera.position.toArray().map(Math.round) }; continue; }
    b.root.updateMatrixWorld(true);
    let skinned; b.root.traverse(o => { if (o.isSkinnedMesh) skinned = o; });
    const V = skinned.position.constructor, inv = b.root.matrixWorld.clone().invert(), v = new V();
    const dump = (mesh, pose) => {
      const g = mesh.geometry, n = g.attributes.position.count, pos = [], m = inv.clone().multiply(mesh.matrixWorld);
      for (let i = 0; i < n; i++) { pose ? mesh.getVertexPosition(i, v) : v.fromBufferAttribute(g.attributes.position, i); v.applyMatrix4(m); pos.push(+v.x.toFixed(5), +v.y.toFixed(5), +v.z.toFixed(5)); }
      const arr = a => a ? Array.from(a.array, x => +x.toFixed(5)) : null;
      return { pos, index: Array.from(g.index.array), uv: arr(g.attributes.uv), col: g.attributes.color ? Array.from({ length: n * 3 }, (_, k) => +g.attributes.color.getComponent(k / 3 | 0, k % 3).toFixed(4)) : null };
    };
    const prop = b.props[kind];
    const tip = v.set(0, 0.05, 0.4).applyMatrix4(inv.clone().multiply(prop.matrixWorld)).toArray();
    res[kind] = { body: dump(skinned, true), prop: dump(prop, false), tip, yaw: b.who.yaw, mind: b.who.mind, flipY: skinned.material.map?.flipY };
  }
  return res;
});
console.log('why', JSON.stringify(data.why)); delete data.why; for (const k in data) console.log(k, data[k] && { verts: data[k].body.pos.length / 3, tris: data[k].body.index.length / 3, prop: data[k].prop.pos.length / 3, tip: data[k].tip, mind: data[k].mind, flipY: data[k].flipY });
fs.writeFileSync(out, JSON.stringify(data));
await browser.close();
