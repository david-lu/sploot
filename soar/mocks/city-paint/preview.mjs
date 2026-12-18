// Run with node mocks/city-paint/preview.mjs from soar. No changes to game files.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../', import.meta.url));
const shader = name => readFileSync(new URL(name + '.glsl', import.meta.url), 'utf8');
const patches = {
  // Keep the historical baseline for the original four-way comparison.
  'looks.ts': [
    ['{ ...look, ...BANK_SETTINGS }', '{ ...look }'],
    ['Object.assign(view.awayHaze, BANK_MIST);', ''],
  ],
  'main.ts': [
    ['function applyOptions() {', `function studyLook() { return previewOptions(options); }
function applyOptions() {
  const options = studyLook();`],
    ["try { localStorage.setItem('soar.options', JSON.stringify(options)); } catch { /* (not kept, then) */ }", ''],
  ],
  'cloudvol.ts': [
    ["import { SEA_BASE, random,", "import { SEA_BASE, SEA_SIZE, random,"],
    ["this.uniforms.set('foldWash', this.foldWash);",
      "connectBank(this.uniforms, new THREE.Vector3(SEA_SIZE, SEA_BASE, SEA_RELIEF));\n    $&"],
  ],
  // Extend the wash scale by one component for the local cloud height.
  // Both meshes and pencil ribbons receive the same value through LOD changes.
  'city.ts': [
    ['const washScale = new THREE.Vector3(1 / w, 1 / Math.sqrt(w * d), 1 / d);',
      'const washScale = new THREE.Vector4(1 / w, 1 / Math.sqrt(w * d), 1 / d, bankHeight(cx, cz));'],
    ["'washScale', new THREE.InstancedBufferAttribute(new Float32Array(room * 3), 3)",
      "'washScale', new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4)"],
    ['new Float32Array(count * 22)', 'new Float32Array(count * 23)'],
    ['InstancedInterleavedBuffer(data, 22)', 'InstancedInterleavedBuffer(data, 23)'],
    ['InterleavedBufferAttribute(instances, 3, 19)', 'InterleavedBufferAttribute(instances, 4, 19)'],
    ['scale.setXYZ(at, s.washScale.x, s.washScale.y, s.washScale.z);',
      'scale.setXYZW(at, s.washScale.x, s.washScale.y, s.washScale.z, s.washScale.w);'],
    ['uploadPrefix(scale as THREE.InstancedBufferAttribute, count * 3);',
      'uploadPrefix(scale as THREE.InstancedBufferAttribute, count * 4);'],
  ],
  'shadowColour.ts': [
    ['uniform vec3 buildingAwayShade;', `$&
    uniform vec3 studyRamp[4], studyAway[5], studyBelow;
    uniform bool studySeaOn;
    uniform float studyContact, studyDirection;`],
    ['outgoingLight *= wall.value;', '$&\n#ifdef CITY_CONCRETE\n' + shader('contact') + '\n#endif'],
  ],
  'plaster.ts': [
    ['varying vec4 vConcrete;', 'varying vec4 vConcrete; varying float vRise;'],
    ['attribute vec3 washScale;', 'attribute vec4 washScale;'],
    ['vWash = vConcrete.xyz * washScale /', 'vRise = vConcrete.y - washScale.w; vWash = vConcrete.xyz * washScale.xyz /'],
    ['shader.uniforms.gardenMap =', 'Object.assign(shader.uniforms, bank); shader.uniforms.studyFinish = studyFinish; shader.uniforms.gardenMap ='],
    ['uniform float washStrength;', 'uniform float studyFinish; uniform float washStrength;'],
    ['diffuseColor.rgb *= 1.0 + tint * brushwork * paintDetail;', '$&\n' + shader('plaster')],
  ],
  'outpostFinish.ts': [
    ['const coordinates = /* glsl */', 'shader.uniforms.studyFinish = studyFinish; const coordinates = /* glsl */'],
    ['vec2 outpostBrush(', 'uniform float studyFinish; vec2 outpostBrush('],
    ['diffuseColor.rgb = max(vec3(0.003), mix(body, paint, amount));', '$&\n' + shader('metal')],
  ],
};

const server = await createServer({
  root, server: { host: 'localhost', port: 5398, strictPort: true },
  plugins: [{
    name: 'city-paint-preview', enforce: 'pre',
    transform(code, id) {
      const file = id.slice(id.lastIndexOf('/') + 1);
      if (!Object.hasOwn(patches, file) || !id.endsWith('/src/' + file)) return;
      for (const [anchor, edit] of patches[file]) {
        if (code.split(anchor).length !== 2) throw Error('Check the preview hook in ' + file + ' at ' + anchor);
        code = code.replace(anchor, edit);
      }
      const header = "import {bank, bankHeight, connectBank, finish as studyFinish, previewOptions, installPreview} from '/mocks/city-paint/study.mjs';\n";
      if (file === 'main.ts') code += '\ninstallPreview(applyOptions);\n';
      return header + code;
    },
  }],
});
await server.listen();
server.printUrls();
