import * as THREE from 'three';
import { CLOUD_VISIBILITY_GLSL } from './cloudDepth';
import { random, type Block, type Vec3 } from './world';

const DROPS = 18000, REACH = 18, ROOFS = 8;

/** One repeating volume of falling drops. Only the boundary follows the camera,
 * so a turn, a dive or a pause keeps each streak in the right place. */
export function makeRain(blocks: Block[], depth: Record<string, THREE.IUniform>, sky: THREE.IUniform) {
  const randomDrop = random(630), quad = new THREE.PlaneGeometry(2, 1);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setIndex(quad.index);
  geometry.setAttribute('position', quad.attributes.position);
  geometry.setAttribute('drop', new THREE.InstancedBufferAttribute(Float32Array.from({ length: DROPS * 4 }, randomDrop), 4));
  const roofMin = Array.from({ length: ROOFS }, () => new THREE.Vector3());
  const roofMax = Array.from({ length: ROOFS }, () => new THREE.Vector3());
  const uniforms = {
    ...depth, sky, seconds: { value: 0 }, travel: { value: new THREE.Vector3() },
    roofMin: { value: roofMin }, roofMax: { value: roofMax }, roofs: { value: 0 },
  };
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false, uniforms,
    vertexShader: /* glsl */ `
      attribute vec4 drop;
      uniform float seconds;
      uniform vec3 travel;
      uniform vec2 uRes;
      uniform int roofs;
      uniform vec3 roofMin[${ROOFS}], roofMax[${ROOFS}];
      varying vec3 vView;
      varying vec2 vAcross;
      varying float vAlpha;
      void main() {
        const float reach = ${REACH}.0;
        vec3 fall = vec3(2.1, -8.0 - 4.0 * drop.w, 1.45);
        vec3 p = mod(drop.xyz * (2.0 * reach) + fall * seconds - cameraPosition + reach, 2.0 * reach) - reach;
        vec3 centre = mat3(viewMatrix) * p;
        float range = length(p);
        gl_Position = vec4(2., 2., 2., 1.);
        if (centre.z > -0.6 || range >= reach) return;
        // Depth hides drops behind a wall. Also keep the rooms on this
        // side of the wall dry, using nearby tower footprints.
        vec3 world = p + cameraPosition;
        for (int i = 0; i < roofs; ++i) {
          if (all(greaterThan(world, roofMin[i])) && all(lessThan(world, roofMax[i]))) return;
        }
        // Stretch along the projected relative motion. Shorten the exposure
        // in a dive and keep the thinnest drops wide enough for MSAA.
        vec3 relative = mat3(viewMatrix) * (fall - travel);
        vec3 trail = relative * ((0.018 + 0.014 * drop.w) / (1.0 + 0.042 * length(travel)));
        vec2 tangent = trail.xy * -centre.z + centre.xy * trail.z;
        vec2 across = vec2(tangent.y, -tangent.x) / max(length(tangent), 1e-5);
        float pixel = -2.0 * centre.z / (projectionMatrix[1][1] * uRes.y);
        float width = max(0.0065, 0.87 * pixel);
        vView = centre + position.y * trail;
        vView.xy += position.x * across * width;
        vAcross = vec2(position.x, position.y + 0.5);
        vAlpha = smoothstep(0.7, 2.8, range) * (1.0 - smoothstep(7.0, reach, range))
               * (0.065 + 0.21 * drop.w * drop.w);
        gl_Position = projectionMatrix * vec4(vView, 1.);
      }`,
    fragmentShader: /* glsl */ `
      #include <logdepthbuf_pars_fragment>
      ${CLOUD_VISIBILITY_GLSL}
      uniform vec2 uRes;
      uniform vec3 sky;
      varying vec3 vView;
      varying vec2 vAcross;
      varying float vAlpha;
      void main() {
        vec2 uv = gl_FragCoord.xy / uRes;
        if (-vView.z > sceneViewDepth(uv)) discard;
        float shape = (1.0 - vAcross.x * vAcross.x) * smoothstep(0., 0.8, vAcross.y);
        float alpha = vAlpha * shape * throughCloud(uv, length(vView), 0.5);
        gl_FragColor = vec4(max(sky, 0.0) * 0.72, alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.visible = false;
  return {
    mesh,
    setAmount(amount: number) {
      geometry.instanceCount = Math.round(DROPS * THREE.MathUtils.clamp(amount, 0, 1));
      mesh.visible = geometry.instanceCount > 0;
    },
    update(time: number, eye: THREE.Vector3, velocity: Vec3) {
      if (!mesh.visible) return;
      uniforms.seconds.value = time;
      uniforms.travel.value.fromArray(velocity);
      let count = 0;
      for (const { min, max } of blocks) {
        if (max[1] < eye.y - REACH || min[1] > eye.y + REACH ||
            max[0] < eye.x - REACH || min[0] > eye.x + REACH ||
            max[2] < eye.z - REACH || min[2] > eye.z + REACH) continue;
        roofMin[count].fromArray(min);
        roofMax[count].fromArray(max);
        if (++count === ROOFS) break;
      }
      uniforms.roofs.value = count;
    },
  };
}
