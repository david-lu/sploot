import * as THREE from 'three';
import { GARDEN_STENCIL, maskBuildingLines } from './actorShadows';
import { uploadPrefix } from './uploads';
import { brushTexture, leafStrokes, STROKE_ROWS } from './brushstroke';
import { SHADOW_UNIFORMS, surfaceShadows } from './shadowColour';
import { random } from './world';
import { PART, plantGeometry, type Plant } from './gardenPlants';
import { gardenShade, PLANT_SIZE, ROOT_LIGHT } from './gardenShade';
import { GARDEN_FROM, MOSS_PALETTE } from './moss';
import { seedTufts, tuftGeometry, TUFT_LIMIT, TUFT_REACH, TUFT_SLACK } from './mossTufts';
import { washField } from './plaster';

export { GARDEN_FROM };
export const GARDEN_REACH = 48;

// Sample the same roof projection as shelter. The wall shader needs only
// approximate heights, but the stems must meet the original slab exactly.
export function gardenMap(top: Float32Array, width: number, height: number) {
  const data = new Uint8Array(width * width * 4);
  const rnd = random(812);
  // Damp patches collect in the joints and around the edges of the slab.
  // A few reach across the stone wherever water would pool.
  const pools = Array.from({ length: 38 }, (_, i) => {
    const a = rnd(), b = rnd() * (i % 5 ? 0.15 : 0.5);
    const x = [a, b, a, 1 - b][i % 4], z = [b, a, 1 - b, a][i % 4];
    return { x, z, r: 0.038 + 0.105 * rnd() };
  });
  for (let i = 0; i < top.length; i++) {
    const h = top[i] / height;
    if (h < GARDEN_FROM) continue;
    const x = (i % width + 0.5) / width, z = (Math.floor(i / width) + 0.5) / width;
    let cover = 0;
    for (const p of pools) {
      const d2 = ((x - p.x) ** 2 + (z - p.z) ** 2) / (p.r * p.r);
      cover = Math.max(cover, 1 - d2);
    }
    const fleck = Math.sin(32 * x + 9 * z) * Math.cos(29 * z - 12 * x);
    const growth = THREE.MathUtils.clamp(cover + 0.18 * fleck + 0.21 * (rnd() - 0.5), 0, 1);
    data[4 * i] = Math.round(255 * growth);
    data[4 * i + 1] = Math.round(255 * h);
    // Filtering across a broken rim must distinguish bare stone from air.
    data[4 * i + 3] = 255;
  }

  const map = new THREE.DataTexture(data, width, width, THREE.RGBAFormat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return { map, top, height };
}

// Keep the seeded layout when the camera moves. Reuse these records when
// the same garden slot is assigned to another roof.
class PlantRoot {
  readonly root = new THREE.Vector4();
  readonly bloom = new THREE.Vector4(); // rotation, warmth, spread, moss density
  readonly place = new THREE.Vector3();
  readonly bounds = new THREE.Sphere();
  radius = 0;
  shadedRadius = 0;
  shade = 0;
  nearSq = 0;
  level = 0;
}

function plantBatch(geometry: THREE.InstancedBufferGeometry, material: THREE.Material, name: string, room: number) {
  const roots = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
  const blooms = new THREE.InstancedBufferAttribute(new Float32Array(room * 4), 4).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('root', roots);
  geometry.setAttribute('bloom', blooms);
  geometry.instanceCount = 0;
  const mesh = new THREE.Mesh(geometry, material);
  maskBuildingLines(mesh, GARDEN_STENCIL);
  mesh.name = name;
  mesh.frustumCulled = mesh.matrixAutoUpdate = false;
  mesh.receiveShadow = true;
  return {
    mesh,
    add({ root, bloom }: Pick<PlantRoot, 'root' | 'bloom'>) {
      const i = geometry.instanceCount++;
      roots.setXYZW(i, root.x, root.y, root.z, root.w);
      blooms.setXYZW(i, bloom.x, bloom.y, bloom.z, bloom.w);
    },
    upload() {
      mesh.visible = geometry.instanceCount > 0;
      if (!mesh.visible) return;
      uploadPrefix(roots, 4 * geometry.instanceCount);
      uploadPrefix(blooms, 4 * geometry.instanceCount);
    },
  };
}

// A building only carries the moss and the roof projection. Fill reusable
// draw buffers from its position when it comes into view, never in the map.
export class RoofGarden extends THREE.Group {
  private readonly batches;
  private readonly shade;
  private tufts?: ReturnType<typeof plantBatch>;
  private tuftCentre?: THREE.Vector3;
  private source?: ReturnType<typeof gardenMap>;

  constructor(material: THREE.Material, private readonly plantShadows = new THREE.Uniform(false),
    private readonly reach = new THREE.Uniform(GARDEN_REACH)) {
    super();
    this.visible = false;
    this.matrixAutoUpdate = false;
    const layer = (kind: Plant, patches: number, radius: number, count: number) => {
      const shape = plantGeometry(kind);
      const room = patches * count;
      const near = plantBatch(shape.near, material, kind, room);
      const far = plantBatch(shape.far, material, kind + ' distant', room);
      this.add(near.mesh, far.mesh);
      const spreadM = kind === 'dock' ? 0.62 : kind === 'grass' ? 0.56 : 0.45;
      return { near, far, shape, patches, radius, count, spreadM, plants: [] as PlantRoot[], used: 0 };
    };
    this.batches = [
      layer('grass', 142, 1.75, 11), layer('dock', 60, 1.68, 6), layer('oats', 41, 1.6, 6),
      layer('daisy', 58, 1.7, 8), layer('poppy', 45, 1.5, 6), layer('sage', 38, 1.35, 7),
      layer('buttercup', 76, 1.28, 7), layer('fern', 36, 1.15, 3),
    ];
    this.shade = gardenShade(this.batches.reduce((n, b) => n + b.patches * b.count, 0), this.reach);
    this.add(this.shade.mesh);
  }

  show(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4, eye?: THREE.Vector3, frustum?: THREE.Frustum,
       full = false, closeMoss = false) {
    const rebuild = this.source !== moss || !this.matrix.equals(matrix);
    if (rebuild) {
      this.seed(moss, matrix);
      this.tuftCentre = undefined;
    }
    if (closeMoss && (!this.tuftCentre || (eye && this.tuftCentre.distanceToSquared(eye) >= TUFT_SLACK ** 2))) {
      if (!this.tufts) {
        this.tufts = plantBatch(tuftGeometry(), this.batches[0].near.mesh.material, 'moss tufts', TUFT_LIMIT);
        this.add(this.tufts.mesh);
      }
      this.tufts.mesh.geometry.instanceCount = 0;
      this.tuftCentre ??= new THREE.Vector3();
      if (eye) this.tuftCentre.copy(eye);
      else this.tuftCentre.set(0.5, 1, 0.5).applyMatrix4(matrix);
      seedTufts(moss, matrix, this.tuftCentre, this.tufts.add);
      this.tufts.upload();
    }
    if (this.tufts) this.tufts.mesh.visible = closeMoss && this.tufts.mesh.geometry.instanceCount > 0;
    let shadeChanged = rebuild;
    for (const { plants, used, near, far } of this.batches) {
      let changed = rebuild;
      for (let i = 0; i < used; i++) {
        const plant = plants[i];
        const d2 = eye ? plant.place.distanceToSquared(eye) : 0;
        plant.bounds.radius = this.plantShadows.value ? plant.shadedRadius : plant.radius;
        const visible = d2 < this.reach.value ** 2 && (!frustum || frustum.intersectsSphere(plant.bounds));
        const level = !visible ? 0 : full || d2 < plant.nearSq ? 1 : 2;
        if (plant.level === level) continue;
        if (!plant.level || !level) shadeChanged = true;
        plant.level = level;
        changed = true;
      }
      if (!changed) continue;
      near.mesh.geometry.instanceCount = far.mesh.geometry.instanceCount = 0;
      for (let i = 0; i < used; i++) {
        const plant = plants[i];
        if (plant.level) (plant.level === 1 ? near : far).add(plant);
      }
      near.upload();
      far.upload();
    }
    // Detail switches leave the contact marks in their original order.
    if (!this.plantShadows.value) {
      if (this.shade.mesh.visible) this.shade.set(null, 0);
      return;
    }
    if (!shadeChanged && this.shade.mesh.visible) return;
    let total = 0;
    for (const { plants, used } of this.batches) {
      for (let i = 0; i < used; i++) {
        const { root, level, shade } = plants[i];
        if (level) this.shade.roots.setXYZW(total++, root.x, root.y, root.z, shade);
      }
    }
    this.shade.set(moss.map, total);
  }

  private seed(moss: ReturnType<typeof gardenMap>, matrix: THREE.Matrix4) {
    this.source = moss;
    this.matrix.copy(matrix);
    this.matrixWorldNeedsUpdate = true;
    this.visible = true;
    const x = matrix.elements[12], z = matrix.elements[14];
    // Roof position, independent of the city's random stream and visit order.
    const rnd = random(388_290_303 ^ Math.imul(Math.round(x * 10), 73856093) ^ Math.imul(Math.round(z * 10), 19349663));
    const { top, height, map } = moss;
    const width = map.image.width, data = map.image.data!;

    // Loose drifts share a species, colour and height. A thinner wash
    // produces shorter, more widely separated plants around the margins.
    const size = new THREE.Vector3().setFromMatrixScale(matrix);
    const up = new THREE.Vector3().setFromMatrixColumn(matrix, 1).normalize();
    const metres = THREE.MathUtils.clamp(Math.sqrt(size.x * size.z) / 20, 0.6, 2.4) * PLANT_SIZE;
    for (const batch of this.batches) {
      const { plants, shape, patches, radius, count, spreadM } = batch;
      let used = 0;
      for (let j = 0; j < patches; j++) {
        const cx = rnd() * width, cz = rnd() * width, angle = rnd() * 2 * Math.PI;
        const c = Math.cos(angle), s = Math.sin(angle);
        const spread = radius * (0.4 + 0.8 * rnd()), narrow = 0.34 + 0.6 * rnd();
        const warmth = rnd(), heightScale = 0.68 + 0.69 * rnd();
        const n = 1 + Math.floor(count * rnd());
        for (let k = 0; k < n; k++) {
          const a = k * 2.4 + 0.85 * rnd(), t = Math.sqrt((k + rnd()) / n);
          const dx = spread * t * Math.cos(a), dz = spread * t * Math.sin(a) * narrow;
          const u = cx + dx * c - dz * s, v = cz + dz * c + dx * s;
          if (u < 0.5 || v < 0.5 || u >= width - 0.5 || v >= width - 0.5) continue;
          // Match the filtered moss under the root, but never interpolate
          // the roof height across a step, a broken edge or a light well.
          const ix = Math.floor(u - 0.5), iz = Math.floor(v - 0.5), i = ix + width * iz;
          const y = top[i];
          if (y < GARDEN_FROM * height || top[i + 1] !== y || top[i + width] !== y || top[i + width + 1] !== y) continue;
          const a0 = i * 4, a1 = a0 + width * 4, f = u - 0.5 - ix;
          const upper = THREE.MathUtils.lerp(data[a0], data[a0 + 4], f);
          const lower = THREE.MathUtils.lerp(data[a1], data[a1 + 4], f);
          const growth = THREE.MathUtils.lerp(upper, lower, v - 0.5 - iz) / 255;
          if (growth < 0.31 + 0.34 * rnd()) continue;
          const scale = heightScale * (0.38 + 0.8 * growth) * (0.88 + 0.47 * rnd() - 0.27 * t);
          const plant = plants[used] ??= new PlantRoot();
          used++;
          plant.root.set(u / width, y / height, v / width, scale);
          plant.bloom.set(rnd() * Math.PI * 2, 0.54 * (warmth - 0.5) + 0.19 * (rnd() - 0.5), 0.76 + 0.53 * rnd(), growth);
          const breadth = 0.42 + 0.58 * scale;
          plant.shade = spreadM * breadth;
          // Centre the sphere part way up the shoot. Enclose the root as
          // well, since the distance fade pulls every vertex towards it.
          const lift = shape.height * scale * 0.39;
          let r2 = lift * lift;
          for (const band of shape.profile) {
            // Maximum gust (0.475) and lean (0.092) in gardenMaterial.
            const h = Math.max(0, band.high * scale);
            const r = band.radius * breadth * plant.bloom.z + h * (0.32 + 0.56 * h) * 0.58;
            const dy = Math.max(lift - band.low * scale, band.high * scale - lift);
            r2 = Math.max(r2, r * r + dy * dy);
          }
          plant.place.set(u / width, y / height, v / width).applyMatrix4(matrix);
          plant.bounds.center.copy(plant.place).addScaledVector(up, metres * lift);
          plant.radius = metres * Math.sqrt(r2) + 0.002;
          const cornerSq = 2 * plant.shade * plant.shade + lift * lift;
          plant.shadedRadius = metres * Math.sqrt(Math.max(r2, cornerSq)) + 0.002;
          // Stagger changes by the seeded orientation so a whole bed never
          // changes at once. Taller plants keep their folds for longer.
          plant.nearSq = (16 + 0.7 * plant.bloom.x) ** 2 * Math.max(1, metres ** 2 * scale);
        }
      }
      batch.used = used;
    }
  }

  hide() {
    this.shade.set(null, 0);
    this.source = undefined;
    this.visible = false;
    if (this.tufts) this.tufts.mesh.geometry.instanceCount = 0;
    for (const { near, far } of this.batches) near.mesh.geometry.instanceCount = far.mesh.geometry.instanceCount = 0;
  }
}

export const leafBrush = new WeakMap<THREE.Material, THREE.DataTexture>();

export function gardenMaterial(time: THREE.Uniform<number>, saturation = { value: 1 }, shadows = new THREE.Uniform(false),
  reach = new THREE.Uniform(GARDEN_REACH)) {
  const folded = SHADOW_UNIFORMS.naturalLight.value;
  const strokes = leafStrokes(folded ? 'fold' : 'shade');
  const brush = new THREE.DataTexture(strokes.data, strokes.size, strokes.size, THREE.RGFormat);
  brush.magFilter = THREE.LinearFilter;
  brush.minFilter = THREE.LinearMipmapLinearFilter;
  brush.generateMipmaps = true;
  brush.needsUpdate = true;
  // Keep the opaque draw order and depth test for overlapping leaves.
  // The roots and bristle edges blend over the shaded moss.
  const material = new THREE.MeshLambertMaterial({
    vertexColors: true, side: THREE.DoubleSide, alphaTest: 0.08,
    blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  leafBrush.set(material, brush);
  material.defines = { ...material.defines, GARDEN_SURFACE: '' };
  if (folded) material.defines.SOAR_BLADE_LIGHT = '';
  const viewport = new THREE.Vector4(), viewportHeight = new THREE.Uniform(1);
  material.onBeforeRender = renderer => {
    viewportHeight.value = renderer.getCurrentViewport(viewport).w;
  };
  material.onBeforeCompile = shader => {
    surfaceShadows(shader);
    shader.uniforms.washField = washField;
    shader.uniforms.leafPaint = { value: brushTexture() };
    shader.uniforms.buildingSpecular = { value: 0 }; // moss is matte
    shader.uniforms.saturation = saturation;
    shader.uniforms.plantShadows = shadows;
    shader.uniforms.windTime = time;
    shader.uniforms.gardenReach = reach;
    shader.uniforms.leafStroke = { value: brush };
    shader.uniforms.viewportHeight = viewportHeight;
    const varyings = /* glsl */ `
      centroid varying vec4 vStroke; // length, signed width, part, brush row or stem tilt
      ${folded ? 'centroid ' : ''}varying vec3 vLeafNormal;
      flat varying vec3 vStem;
      // Height and fade at a leaf's attachment, or sun facing and local
      // height on a flower. Width is in pixels, negative on a pollen dome.
      centroid varying vec3 vRoot;
    `;
    shader.fragmentShader = varyings + /* glsl */ `
      uniform sampler2D leafStroke, leafPaint;
      uniform float saturation;
      uniform bool plantShadows;
      ${ROOT_LIGHT}
    ` + shader.fragmentShader.replace('#include <color_fragment>', /* glsl */ `
        #include <color_fragment>
        materialKeepHue = KEEP_HUE_PLANTS;
        float t = clamp(vStroke.x, 0., 1.), side = clamp(vStroke.y, -1., 1.), part = vStroke.z;
        bool blade = part < ${PART.stem}.0 - 0.5;
        vec2 stroke = vec2(0.);
        if (part < ${PART.stem}.0 + 0.5) {
          vec3 base = max(mix(vec3(luminance(vStem)), vStem, saturation), 0.) * 0.93;
          diffuseColor.rgb = base;
          // Pick up the actual shaded moss, including overlapping root
          // shadows, in the first few centimetres of a stem or low blade.
          float fromRoot = max(vRoot.x, 0.) + (blade ? 0.40 * t : 0.);
          #ifdef SOAR_BLADE_LIGHT
            // Carry the actual shaded bed up between the leaves. Keep
            // the stems attached and let short shoots taper into it.
            float rootSpan = part < 0. ? 0.34 : blade ? 0.22 : 0.11;
            diffuseColor.a *= mix(0.12, 1., smoothstep(0., rootSpan, fromRoot));
          #else
            diffuseColor.a *= mix(0.16, 1., smoothstep(0., 0.11, fromRoot));
          #endif
          float stemShade = 1.;
          if (blade) {
            vec2 coords = vec2(t, (vStroke.w + 0.5 + 0.5 * side) / ${STROKE_ROWS}.);
            // Thin triangles give unstable UV derivatives. Filter by blade
            // width and keep at least 16 samples along the shade ramp.
            float pixel = 1. / max(vRoot.z, 1.);
            float lod = clamp(log2(${strokes.size / STROKE_ROWS}. * pixel), 0., 4.);
            stroke = textureLod(leafStroke, coords, lod).rg;
            diffuseColor.a *= mix(1., stroke.r, 1. - smoothstep(0.09, 0.44, pixel));
            #ifdef SOAR_BLADE_LIGHT
              // The second channel now moves the fold. Recover the
              // old root wash from the same length coordinate.
              stemShade = 1. - smoothstep(0., 0.68, t);
              vec3 tint = vec3(1.85, 1., 0.36) * vColor.g;
            #else
              stemShade = stroke.g;
              vec3 tint = vColor.rgb;
            #endif
            diffuseColor.rgb = base * (1. + tint * mix(t, t * t, 0.7));
          }
          if (plantShadows) {
            // Tint the pigment at the stem attachment before lighting.
            float shade = stemShade * vRoot.y * (1. - smoothstep(0., 0.25, vRoot.x));
            diffuseColor.rgb *= rootLight(vec2(0.), shadowSun, castStrength, shade);
          }
        }
        // Carry the brush along the bent strip. Fade the fine strokes
        // with projected width before they can shimmer on distant leaves.
        #ifdef SOAR_FIBRES
          float load = min(1., 1.38 * brushwork);
          float pressure = load * smoothstep(2.5, 10., vRoot.z);
          bool flower = part > ${PART.petal}.0 - 0.5 && part < ${PART.pollen}.0 - 0.5;
          // The dome and the pollen share a material. Only the little
          // strips have positive width. Keep the gold centre of a broad grain
          // and let its edges pick up the warmer colour of the cup.
          if (part > ${PART.pollen}.0 - 0.5 && vRoot.z > 0.) {
            float slant = t + (0.30 - 0.10 * vStroke.w) * side;
            float tip = smoothstep(0.26, 0.84, slant) * (1. - smoothstep(0.28, 0.95, abs(side + 0.09)));
            float gold = tip * smoothstep(0.6, 3.8, vRoot.z);
            vec3 amber = mix(vec3(0.62, 0.27, 0.29), vec3(0.98, 0.63, 0.45), t);
            diffuseColor.rgb *= mix(vec3(1.), amber, load * (1. - gold));
            float grain = load * smoothstep(1.8, 7.5, vRoot.z);
            diffuseColor.a *= 1. - 0.98 * grain * smoothstep(0.64, 0.94, abs(side) + 0.34 * (slant - 0.5));
          }
          if (pressure > 0. && flower) {
            stroke = petalStroke(t, side, pressure, diffuseColor.a);
          }
        #else
          if ((blade || (part > 2.5 && part < 5.5)) && vRoot.z > 1.5 && brushwork > 0.) {
            vec2 at = vec2(0.82 * t, 0.19 * side) + vStroke.w * vec2(0.37, 0.61);
            vec2 ink = textureLod(leafPaint, at, max(0., log2(96. / vRoot.z))).rg - 0.5;
            float amount = brushwork * smoothstep(1.5, 8., vRoot.z);
            diffuseColor.rgb *= 1. + amount * (1.38 * ink.r + vec3(0.64, 0.12, -0.42) * ink.g);
          }
        #endif
      `).replace('#include <normal_fragment_begin>', 'vec3 normal = normalize(vLeafNormal);')
      .replace('#include <lights_fragment_end>', /* glsl */ `
        #include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          float thin = blade ? t : smoothstep(0.34, 0.94, t);
          bool stalk = abs(part - ${PART.stem}.0) < 0.5;
          #ifdef SOAR_FIBRES
            vec3 l = directionalLights[0].direction;
            vec3 incident = directionalLights[0].color * (1. - soarCast);
            if (stalk) {
              stemLight(t, vColor.b, load, incident * diffuseColor.rgb,
                reflectedLight.directDiffuse, reflectedLight.indirectDiffuse);
            } else if (vRoot.z < 0.) {
              centreLight(load, incident, reflectedLight.directDiffuse, reflectedLight.indirectDiffuse);
            } else {
              // Leaf folds are stored around mid-grey. Petal strokes
              // have already been centred by petalStroke.
              float polish = blade ? stroke.g - 0.5 : stroke.g;
              float roughness = mappedRoughness(blade ? 0.47 : flower ? 0.66 : 0.83,
                0.32 * pressure * polish + 0.08 * surfaceWetness);
              vec2 fibre = fibreResponse(normal, geometryViewDir, l, roughness);
              if (pressure > 0. && (blade || flower)) {
                gardenLight(normal, geometryViewDir, l, stroke, pressure, vColor.b, fibre,
                  reflectedLight.directDiffuse, reflectedLight.indirectDiffuse);
              }
              // The painted glints on the tips share the underlying finish.
              fibre.x *= 1.5 - roughness;
              float through = max(0., -dot(normal, l));
              vec3 pigment = sqrt(max(diffuseColor.rgb, 0.)) * diffuseColor.rgb;
              reflectedLight.directDiffuse += incident * thin * (0.45 + 0.55 * abs(side))
                * (pigment * (0.1 + through) * fibre.y + 0.13 * fibre.x * surfaceSpecularity);
            }
          #else
            if (stalk) thin = 0.;
            float towardSun = max(0., -dot(geometryViewDir, directionalLights[0].direction));
            reflectedLight.directDiffuse *= 1. + vec3(0.68, 0.43, 0.06) * thin * (0.45 + 0.55 * abs(side)) * towardSun * towardSun;
          #endif
        #endif
      `);
    shader.vertexShader = varyings + /* glsl */ `
      #ifdef SOAR_BLADE_LIGHT
        uniform vec3 beamDirection;
      #endif
      uniform float windTime;
      uniform float gardenReach;
      uniform float viewportHeight;
      uniform highp sampler3D washField;
      ${MOSS_PALETTE}
      attribute vec4 root;
      attribute vec4 bloom;
      attribute vec4 ink;
    ` + shader.vertexShader
      // Keep the shadow-map offset vertical. The folds have their own
      // lighting normals, shared by both sides of each translucent leaf.
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 place = (modelMatrix * vec4(root.xyz, 1.0)).xyz;
        vec3 size = vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));
        float range = distance(place, cameraPosition);
        float fade = ink.x < 0. ? 1. - smoothstep(1.7, ${TUFT_REACH.toFixed(1)}, range)
                                : 1. - smoothstep(16., gardenReach, range);
        float scale = clamp(sqrt(size.x * size.z) / 20.0, 0.6, 2.4) * ${PLANT_SIZE.toFixed(3)};
        scale = (ink.x < 0. ? min(scale, 0.78) : scale) * fade;
        float c = cos(bloom.x), s = sin(bloom.x);
        mat2 turn = mat2(c, s, -s, c);
        float spread = bloom.z * (0.42 + 0.58 * root.w);
        vec3 stretch = vec3(spread, root.w, spread);
        vec3 p = position * stretch;
        p.xz = turn * p.xz;
        float wave = dot(place.xz, vec2(1.1, 0.64)) - windTime * 2.4;
        float gust = 0.22 + 0.19 * sin(wave) + 0.065 * sin(wave * 2.3 + bloom.x);
        // Shear the whole plant about its root, including its normals.
        // Short, springy blades move less than the seed heads above them.
        vec2 wind = vec2(0.82, 0.57);
        vec2 push = gust * vec2(dot(wind, modelMatrix[0].xz), dot(wind, modelMatrix[2].xz)) / size.xz;
        push += vec2(c, s) * (0.25 * bloom.y);
        float h = max(0., p.y);
        p.xz += h * (0.32 + 0.56 * h) * push;
        vec3 transformed = root.xyz + p * scale / size;
        vec3 n = normal / stretch;
        n.xz = turn * n.xz;
        n.y -= (0.32 + 1.12 * h) * dot(n.xz, push);
        n = normalize(n);
        vec3 tuft = normalize(vec3(p.x, 0.12 + 0.42 * h, p.z));
        // Wrap the sky around vertical blades. Keep petals facing up and
        // model the two planes of a leaf without a black reverse side.
        float form = ink.x < 1.5 ? 0.46 : 0.31;
        if (ink.x > 1.5) tuft = vec3(0., 1., 0.);
        vec3 litNormal = mix(tuft, n, form) + vec3(0., 0.13, 0.);
        vStroke = vec4(uv, ink.xy);
        vRoot = vec3(ink.z, fade, ink.w * spread * scale);
        if (ink.x <= ${PART.stem}.0) {
          // Anchor the whole gradient to the moss colour under the stem.
          vec2 facade = mat2(modelMatrix[0].xz / size.x, modelMatrix[2].xz / size.z) * (root.xz - 0.5);
          vec3 bed = washCoords(place, facade, root.y);
          float wash = ink.x < 0. ? 0.43 * bloom.y : mossWash(bed, vec3(0.), vec3(0.), 0.).r;
          float value = cushionValue(wash, bloom.w);
          vStem = mossGreen(value);
          float tip = ink.x == ${PART.stem}.0 ? 0. : uv.x;
          litNormal = mix(vec3(0., 1., 0.), litNormal, tip);
          // All blades on one plant share a positive lift, from pale green to gold.
          float light = fract(bloom.x * 1.73);
          float crown = smoothstep(-0.12, 0.16, value);
          vColor.rgb = (0.5 + (1.15 + 0.98 * crown) * light * light) * vec3(1.85, 1., 0.36);
          #ifdef SOAR_BLADE_LIGHT
            // A cooler green where a strip crosses the moss. The
            // exposed part of each leaf keeps its original colour.
            float foot = 1. - smoothstep(0.01, 0.16, ink.z);
            vStem = mix(vStem, vec3(0.060, 0.157, 0.061), 0.52 * foot);
            if (ink.x < 0.) vColor.rgb *= 0.38;
          #endif
          #ifdef SOAR_BLADE_LIGHT
            // The colour slot on a blade carries its cross-section.
            // Shear it by the derivative of the same gust that bends
            // the strip, then project it onto the incoming sunlight.
            if (ink.x < 1.5) {
              vec3 crossLeaf = color * stretch;
              crossLeaf.xz = turn * crossLeaf.xz;
              crossLeaf.xz += (0.32 + 1.12 * h) * push * crossLeaf.y;
              vColor.b = dot(beamDirection, normalize(mat3(modelMatrix) * (crossLeaf / size)));
            } else {
              // Use the projected width of each crossing strip. Both
              // give the same tilt at the same place across the stem.
              mat2 axes = mat2(modelMatrix[0].xz / size.x, modelMatrix[2].xz / size.z);
              vec2 across = axes * (turn * color.xz);
              vec3 eye = cameraPosition - (modelMatrix * vec4(transformed, 1.)).xyz;
              vec2 tangent = vec2(eye.z, -eye.x) * inversesqrt(max(dot(eye.xz, eye.xz), 0.001 + 0.12 * dot(eye, eye)));
              vColor.b = uv.y * dot(across, tangent);
              vStroke.w = vColor.b * dot(tangent, beamDirection.xz)
                + 0.075 * dot(vec2(-tangent.y, tangent.x), beamDirection.xz);
            }
          #endif
        } else {
          vColor.rgb *= vec3(1.0 + 0.22 * bloom.y, 1.0, 1.0 - 0.27 * bloom.y);
          #ifdef SOAR_BLADE_LIGHT
            if (ink.x < ${PART.pollen}.0 - 0.5) {
              // Turn each flower with its parent and shear the outward
              // normal by the same wind derivative as the cupped surface.
              float angle = ink.z + bloom.x;
              vec2 ray = vec2(cos(angle), sin(angle));
              float tilt = -(0.32 + 1.12 * h) * dot(ray, push);
              vec3 face = mat3(modelMatrix) * (vec3(ray.x, tilt, ray.y) / size);
              vRoot.x = dot(beamDirection, normalize(face));
              vRoot.y = position.y;
            } else if (ink.w < 0.) {
              // Keep the mark in flower space, and turn the crest towards
              // the world sun with the whole flower, including roof yaw.
              vRoot.xy = vec2(ink.z, uv.y);
              mat2 axes = mat2(modelMatrix[0].xz / size.x, modelMatrix[2].xz / size.z);
              vStroke.w = dot(axes * (turn * vRoot.xy), beamDirection.xz);
            }
          #endif
          if (ink.x == ${PART.poppyPetal}.) {
            // Poppies range from cool rose to warm vermilion within a bed.
            float warm = clamp(0.5 + 1.9 * bloom.y, 0., 1.);
            vColor.rgb += color.r * mix(vec3(0., 0.012, 0.14), vec3(0.17, 0.13, 0.), warm);
            vColor.rgb += smoothstep(0.6, 1., uv.x) * vec3(0.15, 0.05, 0.034);
          }
        }
        vLeafNormal = mat3(modelViewMatrix) * (litNormal / size);
      `).replace('#include <project_vertex>', /* glsl */ `
        #include <project_vertex>
        vRoot.z *= projectionMatrix[1][1] * viewportHeight / max(gl_Position.w, 1e-5);
      `);
  };
  return material;
}
