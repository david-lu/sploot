// Build the same seeded city as main.ts. Work one page at a time so a build
// never needs the whole city's full geometry and shelter volumes in memory.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createServer } from 'vite';
import { Mesh, Vector3 } from 'three';
import { MeshoptSimplifier } from 'meshoptimizer/simplifier';

export async function cityBake(root, command) {
  // Track the generator's actual dependencies. Editing the HUD or flight
  // controls should not invalidate a player's cached city.
  const inputs = new Set(['scripts/bake-soar2.mjs', 'package-lock.json']);
  const server = await createServer({
    root, configFile: false, server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: 'city-inputs',
      transform(_, id) {
        if (id.startsWith(root + '/src/')) inputs.add(relative(root, id.split('?')[0]));
      },
    }],
  });
  const load = async () => {
    const { makeWorld } = await server.ssrLoadModule('/src/world.ts');
    const { usedKinds, pack, PAGE_SIZE, meshData, detailData, encodeVolume, roofSeat } = await server.ssrLoadModule('/src/cityPack.ts');
    const { kindGeometry, indexedRuin } = await server.ssrLoadModule('/src/ruinMeshes.ts');
    const { buildingShelter, WIDTH } = await server.ssrLoadModule('/src/shelter.ts');
    const { simplifyWall } = await server.ssrLoadModule('/src/simplifyWall.ts');
    return async dir => {
      await MeshoptSimplifier.ready;
      const kinds = usedKinds(makeWorld(undefined, { ruins: true }).ruins);
      const save = (name, value) => writeFile(join(dir, name + '.bin'), gzipSync(pack(value), { level: 4 }));
      const bounds = box => [...box.min.toArray(), ...box.max.toArray()];
      console.log('Baking Soar2 city (' + kinds.length + ' models)');
      for (let first = 0; first < kinds.length; first += PAGE_SIZE) {
        const page = [];
        for (const spec of kinds.slice(first, first + PAGE_SIZE)) {
          const [full, middle, far] = [0, 1, 2].map(lod => kindGeometry(spec, lod).building);
          const detail = detailData(spec, full, middle);
          await save('detail-' + spec.id, detail);
          const body = new Mesh(full), box = full.boundingBox;
          const shell = indexedRuin(far);
          const shelter = buildingShelter(body);
          page.push({
            id: spec.id, seat: roofSeat(body, box, box.getSize(new Vector3())),
            fullBounds: bounds(box), bounds: bounds(box.clone().union(middle.boundingBox).union(far.boundingBox)),
            solidCount: detail.contacts.length / 3, far: meshData(shell),
            skyline: simplifyWall({ positions: shell.attributes.position.array, indices: shell.index.array }),
            volume: encodeVolume(shelter.texture.image.data, WIDTH), top: shelter.garden.top, depths: shelter.depths,
          });
        }
        await save('page-' + first, page);
      }
    };
  };
  const bake = await load().finally(() => server.close());
  const hash = createHash('sha256');
  for (const f of [...inputs].sort()) {
    hash.update(f).update(readFileSync(join(root, f)));
  }
  const version = hash.digest('hex').slice(0, 16);
  const cache = join(root, '.city-cache'), dir = join(cache, version);
  const path = 'city/' + version + '/';
  return {
    path: command === 'build' ? path : existsSync(dir) ? '.city-cache/' + version + '/' : '',
    plugin: {
      name: 'soar2-city', apply: 'build',
      async buildStart() {
        if (existsSync(dir)) return;
        await mkdir(cache, { recursive: true });
        const tmp = await mkdtemp(join(cache, 'bake-'));
        // Only publish a completed directory so a retry after a failed
        // build can never use a partial result.
        await bake(tmp);
        await rename(tmp, dir);
      },
      async writeBundle({ dir: out }) {
        await cp(dir, join(out, path), { recursive: true });
      },
    },
  };
}
