/**
 * soar: the sky, from a photograph. A panorama of a real sky (equirectangular,
 * as Poly Haven's HDRIs are: public/sky.jpg) on a great sphere about the
 * camera, in place of the flat blue. The haze the distance fades into takes
 * the picture's colour at the horizon, and the sun lights the world from
 * where it stands in the picture. Without the file the sky stays as it was.
 */
import * as THREE from 'three';

export class Sky {
  readonly mesh: THREE.Mesh;
  private material = new THREE.MeshBasicMaterial({ side: THREE.BackSide, fog: false, depthWrite: false, depthTest: false });
  /** How rich its colours are drawn (1: as photographed; more, more so). */
  readonly saturation = { value: 1.35 };

  constructor() {
    this.material.onBeforeCompile = (shader) => {
      shader.uniforms.saturation = this.saturation;
      shader.fragmentShader = shader.fragmentShader
        .replace('void main() {', 'uniform float saturation;\nvoid main() {')
        .replace('#include <map_fragment>', '#include <map_fragment>\n\tdiffuseColor.rgb = max(mix(vec3(dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))), diffuseColor.rgb, saturation), 0.0);');
    };
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 64, 32), this.material);
    this.mesh.renderOrder = -1000;
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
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
    this.mesh.visible = true;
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
  follow(camera: THREE.PerspectiveCamera) {
    this.mesh.position.copy(camera.position);
    this.mesh.scale.setScalar(camera.far * 0.9);
  }
}
