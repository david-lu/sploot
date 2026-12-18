import type { Abr, Brush, BrushShape as AbrShape } from 'ag-psd';
import { maskModes, stampDefaults, type BrushMask, type BrushPreset, type MaskMode } from '../src/brushes/catalog';
import { MASK_SIZE } from '../src/brushes/masks';
import type { BrushShape, BrushTip, BrushControl } from '../src/types';

export interface Imports { brushes: BrushPreset[]; textures: BrushMask[]; notes: Set<string> }
export const imageTypes = '.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp';

function surface(w: number, h: number) {
  if (!(w > 0 && h > 0)) throw new Error('Empty image');
  const factor = Math.min(1, MASK_SIZE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * factor));
  canvas.height = Math.max(1, Math.round(h * factor));
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

function mask(name: string, ctx: CanvasRenderingContext2D, pixels: ImageData): BrushMask {
  ctx.putImageData(pixels, 0, 0);
  return { name, width: pixels.width, height: pixels.height, png: ctx.canvas.toDataURL('image/png') };
}

const luma = (d: Uint8Array | Uint8ClampedArray, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

/** A cut-out uses its alpha channel, a scan on paper uses dark ink.
 * Textures use lightness, with transparent areas leaving no paint. */
async function readImage(file: File, name: string, texture: boolean) {
  if (!/\.(png|jpe?g|webp)$/i.test(file.name)) throw new Error('Choose a PNG, JPEG or WebP image');
  const img = await createImageBitmap(file);
  try {
    const ctx = surface(img.width, img.height);
    const { width, height } = ctx.canvas;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    const d = pixels.data;
    let alpha = false, visible = false;
    for (let i = 3; i < d.length; i += 4) if (d[i] < 255) { alpha = true; break; }
    for (let i = 0; i < d.length; i += 4) {
      const v = texture ? luma(d, i) * d[i + 3] / 255 : alpha ? d[i + 3] : 255 - luma(d, i);
      d[i] = d[i + 1] = d[i + 2] = v;
      d[i + 3] = 255;
      visible ||= d[i] > 0;
    }
    if (!texture && !visible) throw new Error('This tip is blank. Use a transparent cut-out or dark marks on white.');
    return mask(name, ctx, pixels);
  } finally { img.close(); }
}

// Box filter directly into the final size. Avoid making a second full-sized
// RGBA bitmap for each 5000px Photoshop sample.
function abrMask(name: string, { w, h }: { w: number; h: number }, data: Uint8Array, rgba = false) {
  const ctx = surface(w, h);
  const { width, height } = ctx.canvas;
  const pixels = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let sum = 0, count = 0;
    const right = Math.floor((x + 1) * w / width), bottom = Math.floor((y + 1) * h / height);
    for (let j = Math.floor(y * h / height); j < bottom; j++) for (let i = Math.floor(x * w / width); i < right; i++) {
      const k = j * w + i;
      sum += rgba ? luma(data, k * 4) * data[k * 4 + 3] / 255 : data[k];
      count++;
    }
    const i = (y * width + x) * 4;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = sum / count;
    pixels.data[i + 3] = 255;
  }
  return mask(name, ctx, pixels);
}

function readLibrary(bytes: ArrayBuffer) {
  return new Promise<Abr>((resolve, reject) => {
    const worker = new Worker(new URL('./abr-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = ({ data }) => {
      worker.terminate();
      if (data.error) reject(new Error(data.error));
      else resolve(data.abr);
    };
    worker.onerror = () => { worker.terminate(); reject(new Error('Could not open the ABR library')); };
    worker.postMessage(bytes, [bytes]);
  });
}

export async function convertAbr(abr: Abr, name: string): Promise<Imports> {
  const notes = new Set<string>(), brushes: BrushPreset[] = [];
  const patterns = new Map<string, BrushMask>(), heads = new Map<string, BrushMask>(), used = new Set<string>();
  let last = performance.now();
  async function breathe() {
    if (performance.now() - last < 20) return;
    await new Promise(r => setTimeout(r, 0));
    last = performance.now();
  }
  for (const p of abr.patterns) {
    if (p.bounds.w && p.bounds.h) patterns.set(p.id, abrMask(p.name || name, p.bounds, p.data, true));
    await breathe();
  }
  for (const [i, s] of abr.samples.entries()) {
    heads.set(s.id, abrMask(name + ' ' + (i + 1), s.bounds, s.alpha));
    await breathe();
  }
  function mode(blend: string): MaskMode {
    const m = blend.replace(/ /g, '-') as MaskMode;
    if (maskModes.includes(m)) return m;
    notes.add('Unmapped blend modes use Multiply.');
    return 'multiply';
  }
  function shape(s: AbrShape): { shape: BrushShape; tip: BrushTip } | null {
    const tip: BrushTip = { ...stampDefaults, angle: s.angle, flipX: !!s.flipX, flipY: !!s.flipY,
      spacing: s.spacingOn ? s.spacing : 0 };
    if (s.type === 'sampled' || s.type === 'computed') {
      tip.roundness = s.roundness;
      if (s.type === 'computed') tip.hardness = s.hardness;
      else {
        const sample = heads.get(s.sampledData);
        if (!sample) { notes.add('Missing samples were skipped.'); return null; }
        tip.head = { ...sample, name: s.name || sample.name };
        used.add(s.sampledData);
      }
      return { shape: 'stamp', tip };
    }
    notes.add('Bristle and erodible tips use static approximations.');
    if (s.type === 'tips') return { shape: s.tipsType === 'erodible square' ? 'square' : 'stamp', tip: { ...tip, hardness: s.tipsHardness } };
    return { shape: s.shape.startsWith('flat') ? 'flat' : 'round', tip: { ...tip, detail: true, bristles: s.clumping, bristleDensity: s.density } };
  }
  function settings(b: Brush, t: BrushTip) {
    const { shapeDynamics: sd, colorDynamics: cd, transfer, scatter, texture, dualBrush: dual, toolOptions: tool } = b;
    Object.assign(t, { noise: b.noise, wetEdges: b.wetEdges, buildUp: b.buildUp, protectTexture: !!b.protectTexture,
      shapeDynamics: !!(sd || tool?.sizeDynamics || tool?.usePressureOverridesSize), scattering: !!scatter,
      colorDynamics: !!cd, transfer: !!(transfer || tool?.opacityDynamics || tool?.flowDynamics || tool?.usePressureOverridesOpacity) });
    if (tool) {
      t.flow = tool.flow / 100;
      t.opacity = tool.opacity / 100;
      if (tool.type !== 'brush' || tool.smoothing || tool.mode !== 'normal') notes.add('Tool blending, mixing and path smoothing are omitted.');
    }
    const pose = b.brushPose;
    if (pose) Object.assign(t, { brushPose: true, overridePressure: pose.overridePressure, posePressure: pose.pressure,
      poseTiltX: pose.overrideTiltX ? pose.tiltX : 0, poseTiltY: pose.overrideTiltY ? pose.tiltY : 0,
      poseRotation: pose.overrideAngle ? pose.angle : 0 });
    const control = (c?: string): BrushControl => {
      if (c === 'pen pressure') {
        if (!pose?.overridePressure) notes.add('Splat opacity drives pen pressure.');
        return 'pressure';
      }
      if (c === 'fade') return 'fade';
      if (c && c !== 'off') notes.add('Stylus inputs use static Brush Pose values.');
      if (c === 'pen tilt') return 'tilt';
      if (c === 'stylus wheel') return 'wheel';
      if (c === 'rotation' || c === 'initial rotation') return 'rotation';
      return 'off';
    };
    if (sd) {
      t.angleJitter = sd.angleDynamics.jitter * 180;
      t.sizeJitter = sd.sizeDynamics.jitter;
      t.minimumDiameter = sd.minimumDiameter;
      t.roundnessJitter = sd.roundnessDynamics.jitter;
      t.minimumRoundness = sd.minimumRoundness;
      t.roundnessControl = control(sd.roundnessDynamics.control);
      t.roundnessSteps = sd.roundnessDynamics.steps;
      if (!['initial direction', 'direction'].includes(sd.angleDynamics.control)) t.angleControl = control(sd.angleDynamics.control);
      t.angleSteps = sd.angleDynamics.steps;
      t.flipXJitter = sd.flipX;
      t.flipYJitter = sd.flipY;
    }
    t.sizeControl = control(tool?.usePressureOverridesSize ? 'pen pressure' : sd?.sizeDynamics.control ?? tool?.sizeDynamics?.control);
    t.sizeSteps = sd?.sizeDynamics.steps ?? tool?.sizeDynamics?.steps ?? 5;
    if (transfer || tool) {
      const opacity = transfer?.opacityDynamics ?? tool?.opacityDynamics, flow = transfer?.flowDynamics ?? tool?.flowDynamics;
      t.opacityJitter = opacity?.jitter ?? 0;
      t.flowJitter = flow?.jitter ?? 0;
      t.minimumOpacity = opacity?.minimum ?? 0;
      t.minimumFlow = flow?.minimum ?? 0;
      t.opacitySteps = opacity?.steps ?? 5;
      t.flowSteps = flow?.steps ?? 5;
      t.opacityControl = control(tool?.usePressureOverridesOpacity ? 'pen pressure' : opacity?.control);
      t.flowControl = control(flow?.control);
    }
    if (scatter) Object.assign(t, { scatter: scatter.scatterDynamics.jitter, bothAxes: scatter.bothAxes,
      count: scatter.count, countJitter: scatter.countDynamics.jitter,
      scatterControl: control(scatter.scatterDynamics.control), scatterSteps: scatter.scatterDynamics.steps,
      countControl: control(scatter.countDynamics.control), countSteps: scatter.countDynamics.steps });
    if (cd) Object.assign(t, { hueJitter: cd.hue, saturationJitter: cd.saturation, brightnessJitter: cd.brightness,
      purity: cd.purity, colorPerTip: cd.perTip, tintJitter: cd.foregroundBackground.jitter });
    if (texture) {
      const map = patterns.get(texture.id);
      if (!map) notes.add('Some textures were missing from the file.');
      else Object.assign(t, { texture: 'custom', textureMap: map, textureMode: mode(texture.blendMode), textureAngle: 0,
        textureInvert: texture.invert, textureDepth: texture.depth, textureMinDepth: texture.depthMinimum,
        depthControl: control(texture.depthDynamics.control), depthSteps: texture.depthDynamics.steps,
        textureDepthJitter: texture.depthDynamics.jitter, textureScale: texture.scale, textureEachTip: texture.textureEachTip,
        textureBrightness: texture.brightness / 100, textureContrast: texture.contrast / 100 });
    }
    if (dual) {
      const second = shape(dual.shape);
      if (second) Object.assign(t, { dualBrush: true, dualShape: second.shape, dualHead: second.tip.head ?? null,
        dualMode: mode(dual.blendMode), dualSize: dual.shape.size / Math.max(1, b.shape.size), dualFlip: !!dual.flip,
        dualCount: dual.count, dualSpacing: dual.spacing, dualAngle: dual.shape.angle,
        dualRoundness: second.tip.roundness ?? 1, dualHardness: second.tip.hardness ?? 1,
        dualScatter: dual.useScatter ? dual.scatterDynamics.jitter : 0, dualBothAxes: dual.bothAxes });
    }
    if (sd?.brushProjection) notes.add('Projection follows the splat direction.');
  }
  for (const [i, b] of abr.brushes.entries()) {
    const v = shape(b.shape);
    if (!v) continue;
    settings(b, v.tip);
    brushes.push({ ...v, name: b.name || (b.shape.type === 'sampled' && b.shape.name) || name + ' ' + (i + 1),
      group: [name, ...b.group ?? []].join(' / ') });
  }
  // Some libraries only contain a sample section or omit their descriptors.
  for (const [id, head] of heads) if (!used.has(id)) {
    brushes.push({ shape: 'stamp', name: head.name, group: name, tip: { ...stampDefaults, head } });
    notes.add('Unlinked tip samples use default settings.');
  }
  if (!brushes.length && !patterns.size) throw new Error('No readable brushes or patterns in this ABR');
  return { brushes, textures: [...patterns.values()], notes };
}

export async function readBrushFile(file: File, texture = false): Promise<Imports> {
  const name = file.name.replace(/\.[^.]+$/, '') || 'Untitled';
  if (file.size > 256 * 1024 * 1024) throw new Error('Choose a file smaller than 256 MB');
  if (/\.abr$/i.test(file.name)) return convertAbr(await readLibrary(await file.arrayBuffer()), name);
  const head = await readImage(file, name, texture);
  return {
    brushes: texture ? [] : [{ name, group: 'My tips', shape: 'stamp', tip: { ...stampDefaults, head } }],
    textures: texture ? [head] : [], notes: new Set(),
  };
}
