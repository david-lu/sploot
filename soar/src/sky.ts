/**
 * soar: the sky, from a photograph. A panorama of a real sky (equirectangular,
 * as Poly Haven's HDRIs are: public/sky.jpg) on a great sphere about the
 * camera, in place of the flat blue. The haze the distance fades into takes
 * the picture's colour at the horizon, and the sun lights the world from
 * where it stands in the picture. Without the file it's the plain sky: blue paling to the haze at the horizon, with
 * the sun drawn in it where the light comes from (a disc, its glare and a wide glow), behind the buildings and the
 * clouds.
 */
import * as THREE from 'three';

/** How many colours the plain sky's gradient can have. */
export const STOPS = 8;

export class Sky {
  readonly mesh: THREE.Mesh;
  private material = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false, depthTest: false });
  /** How rich its colours are drawn (1: as photographed; more, more so). */
  readonly saturation = { value: 1 };

  /** The sun in it: which way it is (world, unit), its colour, and how big its disc is across (degrees). */
  readonly sun = { dir: { value: new THREE.Vector3(0.5, 0.8, 0.3).normalize() }, colour: { value: new THREE.Color(1, 0.93, 0.8) }, size: { value: 3.2 } };
  /** Whether it's the plain sky (no photograph): the sun's drawn in it, and it pales to the haze at the horizon. */
  private plain = { value: 1 };
  /** The plain sky's colours, from the horizon up to overhead: up to STOPS of them, each at a height (0-1), and how many are in use. */
  private stops = { colours: { value: Array.from({ length: STOPS }, () => new THREE.Color()) }, at: { value: new Array<number>(STOPS).fill(1) }, count: { value: 2 } };
  /** How strong the sun's glow in the sky is. */
  readonly glow = { value: 1 };

  /** `colour`: the sky's overhead, till there's a photograph of one; `haze`: its colour at the horizon (the fog's). */
  constructor(colour: THREE.ColorRepresentation = 0x7fb0e8, haze: THREE.ColorRepresentation = 0xd6e0e8) {
    this.material.color.set(0xffffff);
    this.setGradient([{ at: 0, colour: `#${new THREE.Color(haze).getHexString()}` }, { at: 0.3, colour: `#${new THREE.Color(colour).getHexString()}` }, { at: 1, colour: `#${new THREE.Color(colour).multiplyScalar(0.8).getHexString()}` }]);
    this.material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, { saturation: this.saturation, sunDir: this.sun.dir, sunColour: this.sun.colour, sunSize: this.sun.size, plainSky: this.plain, skyStops: this.stops.colours, skyStopAt: this.stops.at, skyStopCount: this.stops.count, sunGlow: this.glow });
      shader.vertexShader = shader.vertexShader
        .replace('void main() {', 'varying vec3 vSkyDir;\nvoid main() {\n\tvSkyDir = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', `uniform float saturation, sunSize, plainSky, sunGlow;\nuniform vec3 sunDir, sunColour;\nuniform vec3 skyStops[${STOPS}];\nuniform float skyStopAt[${STOPS}];\nuniform int skyStopCount;\nvarying vec3 vSkyDir;\nvoid main() {`)
        .replace('#include <map_fragment>', `#include <map_fragment>
	diffuseColor.rgb = max(mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, saturation), 0.0);
	if (plainSky > 0.5) {
		// The plain sky: its colours from the horizon up to overhead, each run into the next; and the sun in it, a
		// disc with a hot core, a bright ring of glare close round it and a wide soft glow.
		vec3 skyDir = normalize(vSkyDir);
		float up = asin(clamp(skyDir.y, 0.0, 1.0)) / 1.5707963;
		vec3 sky = skyStops[0];
		for (int i = 1; i < ${STOPS}; i++) {
			if (i >= skyStopCount) break;
			sky = mix(sky, skyStops[i], clamp((up - skyStopAt[i - 1]) / max(skyStopAt[i] - skyStopAt[i - 1], 1e-4), 0.0, 1.0));
		}
		diffuseColor.rgb = sky;
		float toSun = dot(skyDir, normalize(sunDir)), across = radians(sunSize) * 0.5;
		float away = acos(clamp(toSun, -1.0, 1.0));
		float disc = 1.0 - smoothstep(across * 0.85, across * 1.1, away);
		float glare = exp(-away / (across * 2.2)) * 0.9 + exp(-away / (across * 9.0)) * 0.28 + pow(max(toSun, 0.0), 8.0) * 0.1;
		diffuseColor.rgb += sunColour * (disc * 4.0 + glare * sunGlow);
	}`);
    };
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), this.material);
    this.mesh.renderOrder = -1000;
    this.mesh.frustumCulled = false;
    // (Always there: the plain sky and its sun, till a photograph takes its place.)
    this.mesh.visible = true;
  }

  /** The plain sky's colours: each at a height from the horizon (0) to overhead (1), run into one another between. */
  setGradient(stops: { at: number; colour: string }[]) {
    const k = [...stops].sort((a, b) => a.at - b.at).slice(0, STOPS);
    k.forEach((s, i) => { this.stops.colours.value[i].set(s.colour); this.stops.at.value[i] = s.at; });
    this.stops.count.value = k.length;
  }

  /** The picture, if it's there: on the sphere, and the haze and the sun set from it. */
  async load(url: string, renderer: THREE.WebGLRenderer, scene: THREE.Scene, sun: THREE.DirectionalLight) {
    let image: ImageBitmap;
    try {
      const res = await fetch(url);
      if (!res.ok || !(res.headers.get('content-type') ?? '').startsWith('image/')) return false;
      image = await createImageBitmap(await res.blob(), { imageOrientation: 'flipY' });
    } catch { return false; }
    const map = new THREE.Texture(image as unknown as HTMLImageElement);
    map.colorSpace = THREE.SRGBColorSpace;
    map.flipY = false;
    map.generateMipmaps = true;
    map.minFilter = THREE.LinearMipmapLinearFilter;
    map.anisotropy = renderer.capabilities.getMaxAnisotropy();
    map.needsUpdate = true;
    this.material.map = map;
    this.material.needsUpdate = true;
    this.material.color.set(0xffffff);
    this.plain.value = 0;
    scene.background = null;

    // A small copy to read: the horizon's colour (the band just over it, all the way round) and where the sun is
    // (the middle of the brightest of it).
    const w = 256, h = 128, canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext('2d')!;
    // (The bitmap's flipped for the GPU: drawn back upright here, the zenith in row 0.)
    ctx.translate(0, h); ctx.scale(1, -1);
    ctx.drawImage(image, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data;
    const lum = (i: number) => px[i] * 0.2126 + px[i + 1] * 0.7152 + px[i + 2] * 0.0722;
    const haze = [0, 0, 0];
    let n = 0;
    for (let y = Math.round(h * 0.44); y < h / 2; y++) for (let x = 0; x < w; x++, n++) for (let c = 0; c < 3; c++) haze[c] += px[(y * w + x) * 4 + c];
    const colour = new THREE.Color().setRGB(haze[0] / n / 255, haze[1] / n / 255, haze[2] / n / 255, THREE.SRGBColorSpace);
    if (scene.fog) (scene.fog as THREE.Fog).color.copy(colour);
    renderer.setClearColor(colour);
    let top = 0;
    for (let i = 0; i < w * (h / 2) * 4; i += 4) top = Math.max(top, lum(i));
    let sx = 0, sz = 0, sy = 0, sn = 0;
    for (let y = 0; y < h / 2; y++) for (let x = 0; x < w; x++) {
      if (lum((y * w + x) * 4) < top - 4) continue;
      // (As three's sphere lays a picture out: u round from -x through +z, v up from the nadir.)
      const phi = ((x + 0.5) / w) * Math.PI * 2, theta = ((y + 0.5) / h) * Math.PI;
      sx += -Math.cos(phi) * Math.sin(theta); sy += Math.cos(theta); sz += Math.sin(phi) * Math.sin(theta); sn++;
    }
    const sl = Math.hypot(sx, sy, sz);
    // (A sun that's up, and one place: not an overcast sky's glare all round.)
    if (sn && sl / sn > 0.9 && sy / sl > 0.15) sun.position.set(sx / sl, sy / sl, sz / sl);
    return true;
  }

  /** About the camera, out near as far as it sees. */
  follow(camera: THREE.PerspectiveCamera, sun?: THREE.Vector3) {
    if (sun) this.sun.dir.value.copy(sun).normalize();
    this.mesh.position.copy(camera.position);
    this.mesh.scale.setScalar(camera.far * 0.9);
  }
}
