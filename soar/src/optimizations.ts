/** Renderer optimizations, each with a switch under Debug → Optimizations so a
 * suspected pop-in, flicker or change of look can be traced to one of them.
 * Every switch keeps the picture the same when it's working as intended;
 * turning one off restores the slower path it replaced.
 *
 * Overrides persist in localStorage. `?opt=name:0,other:1` in the address bar
 * sets them for one page load without saving, for A/B links. */
export const OPTIMIZATIONS = {
  shaderClasses: {
    label: 'Material shaders by class',
    tip: 'Compile walls, figures, plants and plain meshes as separate shaders. One shader for every material holds enough registers for the largest of them, which slows the walls the most.',
  },
  mossTable: {
    label: 'Moss axes from a table',
    tip: 'Read the three moss projections from a table. Written as a switch, Apple GPUs shaded every wall three or four times slower, with moss or without.',
    shader: true,
  },
  lightFieldFrozen: {
    label: 'Bounce light: fixed boxes kept',
    tip: 'When rooftop props stream in, rebuild the bounce-light tree from stored boxes for the buildings, which never move, instead of transforming all of them again.',
  },
  lightFieldThrottle: {
    label: 'Bounce light: rebuild 4× a second',
    tip: 'Rebuild the bounce-light tree at most every quarter second as props stream in and out. In flight it was rebuilt every eighth frame, about 5 ms each time.',
  },
  directReads: {
    label: 'Direct attribute reads',
    tip: 'Copy plain vertex and instance attributes straight from their arrays when repacking animated meshes, instead of one accessor call per value.',
  },
  sharedAir: {
    label: 'Soar2: reuse sunlight for the atmosphere',
    tip: 'Share the sunlight calculated for light shafts with the atmosphere. Keep the original cloud, mist and brush passes.',
  },
  linearHaze: {
    label: 'Soar2: specialize six-stop haze',
    tip: 'Use a smaller atmosphere shader for one palette and six linear haze stops. Editing the stops keeps their exact values. Extra layers and gradients use the general shader.',
  },
  airTable: {
    label: 'Soar2: physical air from a table',
    tip: 'Work out the physical haze and the open sky once per degree of view and read them at every pixel. Distances, edges and the sun disc stay at full resolution. Night uses the full shader.',
  },
  airVolume: {
    label: 'Soar2: haze on a grid of distances',
    tip: 'Light the haze at 24 distances on a grid of 80 by 96 view rays, then read it at each pixel\'s own depth. Walls and clouds keep their native edges. Used while haze takes the full sky colour.',
  },
  skyRays: {
    label: 'Soar2: sky and mist per ray',
    tip: 'Work out the sky colour and the full column of mist behind the scene on a coarse grid of view rays. Haze in front of clouds and walls still uses each pixel\'s own distance.',
  },
  skipHiddenScenery: {
    label: 'Soar2: skip scenery behind dense clouds',
    tip: 'Skip hidden sky mist, the distant deck and the skyline at 99.5% cloud opacity. Keep the full background at building edges.',
  },
  cloudMeshCulling: {
    label: 'Soar2: draw only the cloud surface in view',
    tip: 'Skip the kilometre blocks of cloud surface that are behind or beside the camera. The same surface is drawn.',
  },
  cloudSparseRays: {
    label: 'Soar2: fill smooth cloud between rays',
    tip: 'March every fourth cloud ray each way, then every second, and fill in the rest where the cloud between them is smooth. Silhouettes, folds and shadow edges still get a ray for every pixel.',
  },
  wallRanges: {
    label: 'Soar2: separate skyline shader',
    tip: 'Draw walls past 465 m with a program that holds only the skyline shading, instead of leaving the complete concrete shader early at every pixel.',
  },
  wallOrder: {
    label: 'Soar2: near walls first',
    tip: 'Draw the nearest storeys first so that depth testing rejects the walls behind them before they are shaded. Distance is grouped in steps, so the order seldom changes in flight.',
  },
  idleCity: {
    label: 'Soar2: set aside buildings out of view',
    tip: 'Take the draws of buildings that are out of view, and the shadow casters between shadow updates, out of the scene that every pass walks through. The same picture with less work on the main thread.',
  },
  sunVolume: {
    label: 'Soar2: keep sunlight through low clouds',
    tip: 'Store how much sun the low clouds let through at each point. Walls, contact light and light shafts read it once instead of taking six samples toward the sun.',
  },
  singleSampleEffects: {
    label: 'Soar2: draw air and wisps once per pixel',
    tip: 'Keep four samples for the world and clouds only. The atmosphere fills the whole screen, and wisps, rain and sparks soften their own edges, so storing and resolving four copies of each pixel twice more changed nothing but the memory traffic.',
  },
  freshTargets: {
    label: 'Soar2: clear targets before filling them',
    tip: 'Clear each full-screen target just before a pass covers all of it, and drop depth and colour that nothing reads again. Tile-based GPUs otherwise read the old contents back from memory first and write the unused ones out. The same picture.',
  },
  leanKuwahara: {
    label: 'Soar2: compact Kuwahara filter',
    tip: 'Read the brush disc with 13 filtered samples instead of 29 overlapping ones, and keep four running sums per sector instead of six.',
  },
  foldedSmaa: {
    label: 'Soar2: smooth edges in the paint pass',
    tip: 'Follow each edge in the paint filter itself and draw straight to the screen, instead of three more full-screen passes through two more targets.',
  },
  strokesTogether: {
    label: 'Soar2: lay both stroke sizes in one visit',
    tip: 'Move the broad and the fine strokes first, then draw both. The picture is loaded from memory and stored once instead of twice.',
  },
  tightWisps: {
    label: 'Soar2: trim updraft wisps to their strokes',
    tip: 'Pinch each ribbon shut between its moving strokes and trim it to their width, instead of shading the empty part and discarding it.',
  },
  tracedSky: {
    label: 'Soar2: trace skylight through the real walls',
    tip: 'Shade ledges, recesses and overhangs near the camera by tracing cones through a distance field of the walls, and pick up sunlight from the walls they meet. Off uses only what is on the screen.',
  },
  softSun: {
    label: 'Soar2: shadows soften with distance',
    tip: 'Keep a building shadow crisp beside its caster and widen its edge farther away, like the sun\'s disc does. Off uses one narrow filter. High and Ultra only.',
  },
  shadowExits: {
    label: 'Soar2: stop soft shadow reads early',
    tip: 'Skip Fey\'s shadow map where her shadow cannot fall, and stop measuring how soft a building shadow is once the answer is known. The same picture with fewer texture reads.',
  },
  nearRelief: {
    label: 'Soar2: trace wall relief up close only',
    tip: 'Trace the depth of moss and concrete in full within 3 m and ease it out by 7 m. Farther away the painted moss keeps its colour and light but no longer shifts as you move past. Changes the picture.',
    off: true,
  },
  wallPrepass: {
    label: 'Soar2: depth of nearby walls first',
    tip: 'Draw the depth of nearby walls before their paint and light, so the sides hidden behind them skip the concrete shader. The same picture.',
  },
  sceneScale: {
    label: 'Soar2: lower-resolution scene',
    tip: 'Draw the world, air, clouds and wisps at 0.6 of the canvas each way, rebuild their edges at full size, then lay the strokes and the paint filter over that. Away from sharp displays the scene keeps every pixel.',
  },
  shortPaint: {
    label: 'Soar2: lay the paint in less memory',
    tip: 'Enlarge the scene and lay both stroke sizes in one visit to the canvas, keep the finished colours in 32 bits a pixel instead of 64, and leave flat areas out of the enlargement and the paint filter. Used while the scene is drawn smaller than the canvas. Needs a reload to take the blending off the canvas itself.',
  },
  cloudIndexOrder: {
    label: 'Cloud triangles in cache order',
    tip: 'Draw each cloud puff mesh\'s triangles in an order that reuses recently lit vertices, so the per-vertex cloud lighting runs fewer times. The same triangles, so the same picture.',
  },
  cloudNoiseCache: {
    label: 'Cloud displacement cache',
    tip: 'Keep the two noise samples that shape each listed cloud puff in slots, as WebGL does, instead of sampling the noise volume for every tap of every vertex each repaint.',
  },
  soldierCasters: {
    label: 'Soldier shadows: one scene walk',
    tip: 'Find the meshes that cast soldier shadows once a frame and reuse the list for all three soldier cascades, instead of walking the whole scene for each.',
  },
  simplePicture: {
    label: 'Soar2: one short pass for clouds, air and light',
    tip: 'Replace the cloud, atmosphere and grading passes with a short pipeline in the manner of Unity HDRP: one half-size cloud march, one small volume of lit air, and one pass that lays both over the scene. Looks with blurred haze add the blur and the tone curve after it. The brush passes on top are the same.',
  },
  hiddenClouds: {
    label: 'Soar2: skip clouds behind walls',
    tip: 'Draw the distance of nearby walls at the size of the cloud march first, and leave out every cloud ray that ends at one of them before it meets a cloud. A rim of spare rays stays around each wall for the brushes that reach past its edge. The same picture.',
  },
} satisfies Record<string, { label: string; tip: string; off?: boolean; shader?: boolean }>;

export type Optimization = keyof typeof OPTIMIZATIONS;
export const OPTIMIZATION_KEYS = Object.keys(OPTIMIZATIONS) as Optimization[];

const KEY = 'soar.optimizations';
const state = Object.fromEntries(OPTIMIZATION_KEYS.map((k) => [k, !(OPTIMIZATIONS[k] as { off?: boolean }).off])) as Record<Optimization, boolean>;
const listeners = new Set<(key: Optimization) => void>();

function read() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    for (const k of OPTIMIZATION_KEYS) if (typeof saved[k] === 'boolean') state[k] = saved[k];
  } catch {
    // Storage can be disabled in embedded browsers.
  }
  const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('opt');
  for (const pair of query?.split(',') ?? []) {
    const [k, v] = pair.split(':');
    if (OPTIMIZATION_KEYS.includes(k as Optimization)) state[k as Optimization] = v !== '0';
  }
}
if (typeof localStorage !== 'undefined') read();

export function optimized(key: Optimization) {
  return state[key];
}

export function setOptimized(key: Optimization, on: boolean, save = true) {
  if (state[key] === on) return;
  state[key] = on;
  overrideKey = undefined;
  if (save) {
    try {
      const defaults = !(OPTIMIZATIONS[key] as { off?: boolean }).off;
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      if (on === defaults) delete saved[key];
      else saved[key] = on;
      localStorage.setItem(KEY, JSON.stringify(saved));
    } catch {
      // Keep the change for this page.
    }
  }
  for (const fn of listeners) fn(key);
}

const shaderKeys = OPTIMIZATION_KEYS.filter((k) => (OPTIMIZATIONS[k] as { shader?: boolean }).shader);
/** The switches that choose code inside the shaders, as override constants
 * of the same name. Pipelines must include them in their cache key. */
export function shaderOverrides(): Record<string, number> {
  return Object.fromEntries(shaderKeys.map((k) => [k, +state[k]]));
}
// Every draw reads this, so build it again only when a switch changes.
let overrideKey: string | undefined;
export function shaderOverrideKey() {
  return (overrideKey ??= shaderKeys.map((k) => +state[k]).join(''));
}
export const isShaderOptimization = (key: Optimization) => shaderKeys.includes(key);

export function onOptimization(fn: (key: Optimization) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** For the console and benchmarks: soar.optimizations.set('shaderClasses', false). */
export const optimizationControls = {
  get: optimized,
  set: (key: Optimization, on: boolean) => setOptimized(key, on, false),
  list: () => ({ ...state }),
};
