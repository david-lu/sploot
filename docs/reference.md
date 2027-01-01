# sploot reference

[Installation](../README.md#use-sploot-in-your-app) · [Demo guide](demo.md) · [Public exports](../src/index.ts)

- [Viewer](#viewer) · [Supported formats](#supported-formats) · [Camera](#camera) · [Sky](#sky)
- [Brush settings](#brush-settings) · [Built-in styles](demo.md#built-in-styles) · [Effects](#effects) · [Fill gaps](#fill-gaps) · [Volumetric](#volumetric)
- [Simplify](#simplify-merge-similar-splats) · [Layers](#layers-meshes-among-the-splats)
- [WebGPU](#webgpu) · [Performance](#performance) · [Scripts and tests](#scripts)

## Viewer

This example loads a scene, draws long, thin splats in pencil and adds haze in the distance.

```ts
import { SplootViewer, effect } from 'sploot';

// 1. A viewer in a container of your own; it fills it and follows its size.
const viewer = new SplootViewer({ container: document.getElementById('app')!, brush: 'watercolor' });

// 2. A scene: a URL (.ply, .splat, .spz, SOG meta.json), or a File from an <input> or a drop.
await viewer.load('https://huggingface.co/cakewalk/splat-data/resolve/main/train.splat', { up: [0, -1, 0] });

// 3. The brush: changes over the current one (a `tip` or `rules` given replaces its own whole).
//    Needle-like splats become pencil lines.
viewer.setBrush({
  shape: 'oil',
  rules: [{ brush: 'pencil', when: [{ on: 'ratio', op: '>', value: 10 }] }],
  tip: { width: 1.2, colorJitter: 0.5 },
});

// 4. Colour, depth and gaps.
viewer.setEffects([effect('vibrance', { vibrance: 0.3 }), effect('exposure', { exposure: 0.1 })]);
viewer.setVolumetric({
  enabled: true,
  keys: [
    { position: 0, opacity: 0, tint: null },                                     // nothing right at the lens
    { position: 0.1, opacity: 1, tint: null },
    { position: 1, opacity: 0.6, tint: { color: '#dfe8f0', amount: 0.5 } },      // far off: a pale haze
  ],
});
viewer.setFill({ gaps: 24, backgroundBlend: 60 });

// 5. A picture: a PNG data URL of the current view.
const png = await viewer.snapshot();
```

### Change brushes and animate strokes

The following examples use a local scene. Pass a preset name to replace the brush or an object to change individual settings.

```ts
import { SplootViewer } from 'sploot';

const viewer = new SplootViewer({
  container: document.getElementById('app')!,
  brush: 'impressionist',  // or a Partial<BrushSettings>
  background: '#f3ede2',
});

await viewer.load('scene.ply', { up: [0, -1, 0] });  // .ply, .splat or .spz (URL, File, Blob or ArrayBuffer), or a SOG meta.json / lod-meta.json URL

viewer.setBrush({ shape: 'flat', brushSizes: [2, 6, 18], tip: { sizeJitter: 0.5 } });  // brush sets: procedural brushes only
viewer.setBrush({                                   // first matching rule picks the brush
  shape: 'oil',                                     // ...for splats no rule matches
  rules: [
    { brush: 'pencil', when: [{ on: 'ratio', op: '>', value: 10 }],     // longer than 10:1
      tip: { width: 0.8, tint: '#3a3d45', tintAmount: 0.8 } },          // each brush has its own settings
    { brush: 'sweep', when: [
      { on: 'ratio', op: '>', value: 2.5 },
      { on: 'ratio', op: '<', value: 10 },
      { on: 'opacity', op: '>', value: 0.5 },
    ] },
    { brush: 'watercolor', when: [{ on: 'opacity', op: '<', value: 0.25 }] },
  ],
});
viewer.setBrush('hatching');                        // switch preset
viewer.setMode('splat');                            // plain Gaussians for reference; 'sploot' for strokes
viewer.setAnimation({
  fps: 6,
  turnBy: 'screen', turnPx: 0.4,
  moveBy: 'screen', movePx: 0.4,
  sizeBy: 'screen', sizePx: 0.4,
  curve: 0.08, hue: 3, saturation: 0.05, brightness: 0,
});
viewer.setAnimation({ turnBy: 'object', turn: 1 }); // ±1°. Move and Size stay in pixels.
viewer.setAnimation({ moveBy: 'object', move: 0.04, sizeBy: 'object', size: 0.02 });
viewer.setAnimation(null); // stop animation
```

For compatibility, the library's `defaultAnimation` and older saved looks use Object for Turn and Size. Move defaults to Screen and still accepts `moveBy: 'width'` for Object. On very small strokes, Turn is limited to ±90° and Size to ±95%. Curve remains a fraction of stroke width for brushes that bend.

Calling `load()` or `setSplats()` supersedes any earlier pending scene request. Pass `{ signal: controller.signal }` to cancel explicitly. The viewer checks for cancellation after file reads, decoding and worker preparation. A superseded request rejects with `AbortError`. The previous scene remains active if preparation fails.

### Supply your own splats

Render your own splats with `await viewer.setSplats(data)`, where `data` is a `SplatData`:

```ts
interface SplatData {
  count: number;
  positions: Float32Array;  // xyz
  scales: Float32Array;     // per-axis std-dev (linear)
  rotations: Float32Array;  // quaternion w,x,y,z
  colors: Uint8Array;       // rgba 0-255, alpha = opacity
}
```

`createDemoScene()` returns the demo landscape as `SplatData`.

## Supported formats

`viewer.load` decodes PLY, SPLAT and SPZ inputs of at least 1 MiB in a worker. Starting another load or aborting the supplied `signal` stops that worker. You can reuse an `ArrayBuffer` you pass in. A failed import leaves the current scene in place.

For a streamed SOG, `lod` accepts either a level number or a function that receives the level counts, the suggested level and the environment's splat count (zero if skipped). The counts and `maxSplats` refer to the level alone. The suggestion reserves room for the environment within the GPU limit. The picker uses this to show the available levels without a second manifest request. The `onProgress(loaded, total)` callback reports bytes across all texture downloads, with `total` set to zero while the size is unknown.

- **PLY**: binary PLY as written by the reference 3D Gaussian Splatting trainer (`x y z f_dc_* opacity scale_* rot_*`). Higher-order SH is ignored; strokes use the base colour. Plain coloured point clouds also load, as small round splats.
- **.splat**: the 32-byte-per-splat format from antimatter15/splat, and Polycam's, which puts a 64-byte header (`splat`, a version, the count and the bounds) before the same rows.
- **.spz** (Niantic; Scaniverse, StorySplat and others): versions 1–3 (gzip) and 4 (a zstd stream per attribute). SPZ is stored right-up-back, so it's turned to right-down-front like a `.ply`, and loads Y-down; an `SPZ_ADOBE_coordinate_system` extension naming another frame is followed. Higher-order SH is ignored.
- **SOG** (PlayCanvas / SuperSplat, as written by splat-transform): a `meta.json` URL, or a streamed scene's `lod-meta.json`, of which one level of detail is loaded (`lod`, or by default the finest with at most `maxSplats`, 1.5M), plus its environment if it has one. Higher-order SH is ignored.
- **Skies**: Radiance `.hdr` (RGBE) and any image the browser decodes, as equirectangular panoramas (`setSky`).

The viewer loads [fzstd](https://github.com/101arrowz/fzstd) only when opening a version 4 `.spz` file.

## Camera

Use `viewer.controls.mode = 'fly'` to move along the line of sight. The default is `'walk'`. Set the lens and roll with `controls.set({ fov, roll })`, position the camera with `controls.setEye([x, y, z])` and aim it with `controls.turn(yaw, pitch, roll)`, where `controls` is `viewer.controls`.

`controls.drag` and `controls.dragMoving` set the [drag behaviour](demo.md#camera-controls). Set `controls.firstPerson` to toggle mouse look or `controls.firstPersonKey` to `null` to handle the shortcut yourself. The default turn speed is 0.005 radians per pixel (`controls.rotateSpeed`). Below a 50° vertical field of view it scales down with the lens for finer adjustments.

Movement and clipping distances depend on the distance from the camera to its target. Some SuperSplat fly cameras put the target only 0.0001 units ahead, making movement very slow. After applying a scene's opening view, the demo calls `viewer.targetScene()` to move the target out into the scene if it is less than 1% of the way there. The eye stays in place.

The demo then sets `controls.speed = viewer.suggestedSpeed()`. The multiplier is half the scene depth divided by the target distance, clamped to 0.1×–100×. `viewer.sceneDepth()` measures the near end of the splats within 20° of the viewing direction. With the default move speed, the keys cover about 30% of that depth per second. For example, Cobb Cave starts at about 4.3× and SuperSplat's Shibuya crossing at 42×.

## Sky

```ts
await viewer.setSky('sky.hdr', { exposure: 0.5, rotation: 90 });  // .hdr, JPEG, PNG, WebP or AVIF; URL, File, Blob or ArrayBuffer
viewer.setSkyOptions({ exposure: -1 });  // stops; rotation in degrees around the up axis
await viewer.setSky(null);               // back to plain paper
await viewer.showEnvironment(false);     // hide the scene's own sky (see below), without reloading
```

The panorama's centre faces the camera at yaw 0 and its top is the viewer's `up`. A `.hdr` is exposed and tone mapped (ACES); an ordinary image isn't tone mapped (exposure still scales it, clipped at white). Panoramas wider than 4096 px are shrunk as they load. The grain and vignette still go over the sky, and gap filling treats it like paper.

Some streamed SuperSplat scenes provide a separate sky and distant surroundings in the `environment` field of `lod-meta.json`. The viewer loads this set at every level of detail and draws it behind the scene. `data.environment` counts these splats at the end of the data. Pass `environment: false` to `load()` to skip them. All other splats use ordinary depth order.

## How strokes work

Each splat is projected exactly as in a regular 3DGS renderer (3D covariance → 2D screen-space covariance). Then, instead of an ellipse with Gaussian falloff, sploot lays a stroke along it:

- **Width** comes from the splat's on-screen extent *across* the stroke, so small detailed splats become fine strokes and large splats become broad ones. You can also snap every stroke to a fixed **brush set** (e.g. `[2, 6, 18]` px), so the image is built from a few distinct thicknesses, like a painter switching brushes.
- **Length and direction** come from the extent *along* the splat's major axis. Round splats get a fixed random direction in world space, so they don't flicker as the camera moves, except, with the procedural brushes, along an edge in the picture (a trunk against the ground), where they follow the edge instead of crossing it; a procedural stroke much longer than its splat also stops short of a colour change. Scanned brushes are simply the splat's ellipse. Each brush can turn its strokes from the splat's direction or lay them all at one angle on screen, like hatching.
- **Paint**: by default each stroke is a **scanned brush stroke**: real ink and paint strokes whose opacity (bristle gaps, dry edges) is part of the scan, stretched straight over the splat's ellipse. The texture is drawn in the stroke's own coordinates and mipmapped, so it moves with the stroke instead of shimmering. Pencil head uses a grainy round tip. Scratch and Crosshatch use scanned bundles of strokes. The procedural brushes include flat, round and comet oil strokes, watercolour, and cut-outs: flat circles, squares, clusters and blobs, solid, their opacity a halftone. Any brush can have a texture, like Photoshop's: a texture of dots, squares, lines, charcoal or blue noise combined with the stroke as a halftone (solid, marks growing with opacity), AND, subtract or multiply.
- **Mixed media**: a list of **brush rules** picks each splat's brush from its 3D elongation, opacity, colour, projected shape or a random value, first match wins, e.g. pencil for splats longer than 10:1, then oil for ones over 5:2 that are more than half opaque, then a default brush for the rest. By default the faintest splats (opacity < 0.2) aren't painted, needles longer than about 19:1 become **pencil** lines, faint ones (opacity < 0.37) grainy **watercolour**, the most needle-like 30% charcoal-grained **dry-brush streaks** (`dry`), the roundest 30% round **blots** (`dab`), and the rest loaded **oil** strokes. Only screen angle and screen size depend on the camera.
- **Colour and visibility** come from samples of a low-resolution Gaussian render. Each stroke can take some of the scene colour around its splat (`sampleColor`). Optional occlusion (`occlusion: true`) fades strokes behind closer surfaces. Both ease over about 90 ms to limit flicker as the camera moves. Occlusion defaults to off. Turning off colour sampling (`colorSampling: false`) leaves the per-splat opacity and shape controls available.

## Brush settings

For a custom brush, use `shape: 'stamp'` and set `tip.head` to a `BrushMask`. A mask contains `name`, `width`, `height` and `png`, a base64 PNG data URL with opaque greyscale pixels. White deposits paint. A null head gives a computed round tip with `hardness` from 0 to 1. The same format works for `tip.dualHead` and `tip.textureMap`. This example uses two masks from an exported look.

```ts
viewer.setBrush({
  shape: 'stamp',
  rules: [],
  tip: {
    head, spacing: 0.25, scatter: 0.1, count: 2,
    texture: 'custom', textureMap, textureMode: 'multiply', textureDepth: 0.7,
  },
});
```

The package exports `builtInBrushes`, `brushHeads`, `textures`, `textureModes`, `maskModes`, `BrushPreset`, `BrushTip`, `BrushMask`, `defaultTip` and `tipDefaults(shape)`. Each rule can use its own tip. See [the type definitions](../src/types.ts) for individual controls.

**From Gaussians** sets three independent weights on each tip, from 0 to 1.

| Property | Effect at 1 | Pencil head default | Other brush defaults |
| --- | --- | --- | --- |
| `sampleColor` | Samples the Gaussian render around the splat | 0.7 | 0.7 |
| `sampleOpacity` | Uses the splat’s original opacity and Gaussian falloff across the tip | 1 | 0 |
| `sampleShape` | Fits the tip to the projected three-sigma ellipse, overriding stroke angle, bend, size limits and animated motion | 1 | 0 |

The brush mask still determines where ink lands. Lower `sampleShape` to restore the tip’s geometry and lower `sampleOpacity` to restore the opacity multiplier and curve. Pencil head also defaults to zero bend and angle jitter.

Use `sampleShapeParts` to override length, width, angle, straightness or position independently. A length or width amount between 1 and 2 scales the corresponding Gaussian axis. For instance, `sampleShapeParts: { width: { amount: 1.5 } }` sets width to 150% of the projected Gaussian width.

| Setting | Meaning |
| --- | --- |
| `shape` | Main brush. Use `'stamp'` for a custom mask or computed round tip. Scanned: `'oil'` (loaded flat brush), `'sweep'` (curved, tapering), `'dry'` (streaky dry brush), `'dab'` (round blot), `'splatter'` (ink splat); each is the scan stretched over the splat's 2σ ellipse (× the tip's `width` across, × `length` along). Pencil brushes include `'pencil'` (a round graphite point with a grainy edge), `'scratch'` (a bundle of strokes over it), `'crosshatch'` (a bundle laid at 45° on screen, turned by the tip's angle, over round splats, along long ones, with a second one across it where the colour is dark). Procedural: `'flat'`, `'round'` (tapers at both ends), `'comet'` (blunt head, thin tail), `'watercolor'`, cut-outs, flat shapes stretched over the splat, made to be solid with a halftone texture (set `tip.texture`, e.g. `'dots'`, with the default `textureMode: 'halftone'`; the demo does this when you pick one; see Texture below): `'circle'`, `'square'`, `'cluster'` (a few circles), `'blob'` (soft and grainy, fading out, so all halftone toward its edge). Or `'splat'` (plain Gaussians, for comparison), or `'none'`: not painted at all (in a rule, it hides the splats the rule matches) |
| `rules` | The first matching [brush rule](#brush-rules) chooses the brush. Each rule has its own `tip`. Set `off: true` to skip the rule and keep its settings. |
| `tip` | The default brush's own settings, like Photoshop's brush panel; each rule has its own. Omitted settings come from `tipDefaults(shape)`. **Shape:** `width`, `length` (multipliers on the splat's projected size, default 1); `angle` in degrees, counter-clockwise, turning each stroke from its splat's direction; `angleLock` (0-1, default 0) locks strokes to that angle on screen instead: 1 lays every stroke at it, like hatching, and in between each turns that share of the way from its splat's direction (like Photoshop's angle control, set to Direction at 0 and off at 1); `bend` (0-1, default 0.25). **Jitter:** `sizeJitter` (in octaves, default 0.35), `angleJitter` (± degrees, default 9), `colorJitter` (hue, saturation and brightness per stroke, plus unmixed-paint streaks, default 0.35). **Colour:** `sampleColor` (0-1, default 0.7: how much each stroke takes the colour the plain Gaussian render has where its splat lies, instead of the splat's own; overlapping transparent splats blend into one even colour as Gaussians, but painted one by one each shows its own colour as a blotch); `tint`, a hex colour (`'#rrggbb'`) blended in like Photoshop's Color mode (its hue and saturation, the splat's lightness), by `tintAmount` (0-1); `opacity` and `opacityGamma` (multiplier and curve, below 1 making faint splats more solid; defaults 1 and 0.8). **Paint:** `detail` (default false: every stroke is a solid shape, which stays steady while the camera moves; true adds paint texture inside strokes: bristles, dry brush, relief, watercolour blooms and rims, pencil tooth); `bristles` and `bristleDensity` (*detail*); `roughness` (ragged edges and ends); `dryness` (paint running out toward the end, *detail*); `impasto` (relief shading, *detail*); `softness` (edge feather); `wash` and `rim` (watercolour wash opacity and pooled edge, *detail*). **Texture** (like Photoshop's brush Texture, on any brush): `texture` (`'none'`, `'dots'`, `'squares'`, `'lines'`, `'charcoal'` (scanned charcoal hatching), `'noise'` (blue-noise grain), `'custom'` (an imported pattern), default `'none'`), laid in the stroke's own coordinates, its pitch `textureScale` × the stroke's width (default 0.2: bigger strokes, bigger marks), at `textureAngle` degrees (default 45) from each stroke, or from the screen with `textureFrom: 'screen'` (it runs the same way across the picture, still moving with its stroke); combined with the stroke by `textureMode`: `'halftone'` (default: solid wherever the stroke's opacity beats the texture, so marks grow with opacity and nothing is see-through; strokes too narrow for a few cells show whole or not at all, as often as their opacity), `'and'` (only on the texture's marks, which cover `textureDepth` of each cell, default 0.5), `'subtract'` (everywhere but on them) or a mode from `maskModes` such as `'multiply'` (the texture fades the stroke by `textureDepth`). The demo edits it per brush, with a dial you drag for the angle and width |
| `pencilWidth` | Maximum pencil width in CSS px at `sampleShape: 0`, before the tip’s `width` and size jitter |
| `brushSizes` | Brush set in CSS px; strokes snap to the nearest size (log scale). Empty = continuous. Procedural brushes only |
| `minWidth` / `maxWidth` | Clamp on stroke width, CSS px. Splats that would be much wider fade out (near-camera floaters) |
| `thinning` | 0–1 (default 0.5). Splats smaller than the minimum stroke are randomly thinned out so they paint about 1/`thinning` × their own area instead of a full stroke each. Large scenes are mostly such splats, so this is the main speed control; 0 keeps them all |
| `minAspect` | Strokes are at least this many times longer than wide (procedural brushes only) |
| `maxLength` | Clamp on stroke length, CSS px |
| `effects` | Colour effects that come with the brush, a preset's look (see Effects below). `setBrush` applies them to the viewer rather than keeping them in the brush; switching to a preset without any clears them. The demo saves your presets with the effects on at the time |
| `volumetric` | Opacity, tint and blur by distance that come with the brush (see Volumetric below), like `effects`: `setBrush` applies it to the viewer; switching to a preset without it turns volumetric off, keeping its keypoints. The demo saves it in your presets too |

See the [brush library](demo.md#brush-library) for importing tips, textures and Photoshop brushes, and [built-in styles](demo.md#built-in-styles) for preset keys.

## Brush rules

Each rule has a `brush` and an optional `when` list. An empty list matches every splat. Conditions join with AND by default. Set `or: true` on a condition to join it to the previous one with OR. AND binds more tightly. Use `{ on: 'group', when: [...] }` for parentheses, including nested groups. A group can itself have `or: true`.

This paints roughly 30% of large, nearly horizontal splats in dry brush. The two angle tests share one set of parentheses, so the size and random tests apply on both sides of horizontal.

```ts
viewer.setBrush({
  shape: 'oil',
  rules: [{ brush: 'dry', when: [
    { on: 'screenSize', op: '>', value: 20 },
    { on: 'group', when: [
      { on: 'screenAngle', op: '<', value: 15 },
      { on: 'screenAngle', op: '>', value: 165, or: true },
    ] },
    { on: 'random', op: '>', value: 0.7 },
  ] }],
});
```

Numeric conditions use strict `>` or `<` comparisons. Combine two comparisons with AND for a range.

| `on` | Measurement |
| --- | --- |
| `screenAngle` | Direction of the projected long axis in degrees counter-clockwise from the right, in [0, 180). Horizontal is 0°, vertical is 90°. |
| `screenSize` | Projected long-axis length from −2σ to +2σ in CSS pixels, before the brush, jitter, size limits and pixel filter. |
| `random` | One stable value in [0, 1) per splat index. All rules use the same draw. Changing the camera, sort order or animation step keeps the slice stable. |
| `ratio` | 3D elongation, longest axis divided by middle axis. |
| `rank` | Rank of that elongation within the scene, from 0 to 1. |
| `opacity` | Original splat opacity, from 0 to 1. |

A colour condition uses `{ on: 'color', hue?, saturation?, brightness?, lightness?, opacity? }`. Each active channel must fall within its `{ min, max, off? }` range, including both ends. Hue uses degrees and can wrap past red, as in `{ min: 330, max: 30 }`. Greys have no hue. Saturation and brightness use HSV, lightness uses luma, and all three range from 0 to 1.

The renderer supports eight rules and 16 alternatives across all active rules after expansion. For example, `(A OR B) AND (C OR D)` uses four alternatives. The [block editor](demo.md#brush-rule-blocks) checks this limit while you edit.

`viewer.ruleShares()` returns each rule’s share in order, followed by the default brush’s share. `await viewer.ruleSharesAsync(signal)` runs large counts in a worker and accepts an optional abort signal. With screen rules, both count scene splats whose centres are in the current viewport, before occlusion. Otherwise they count the whole scene. For the standalone `ruleShares(data, rules, camera)`, screen rules need positions, rotations and a `RuleView` with `view` and `proj` matrices and CSS `width` and `height`.

## Effects

Effects apply to the finished picture in sploot mode. Each effect works on the result of the ones above it. Any effect can appear more than once, and `enabled: false` switches one off without losing its settings. Splat mode shows the plain Gaussians.

```ts
import { colorGradePresets, effect, hueSpan } from 'sploot';

viewer.setEffects('vivid');      // Restore the two Hue / saturation cards used by every built-in brush preset.
viewer.setEffects('warm film');  // Other stacks include spring wash, rose mist, faded, cool night, noir and sepia.
viewer.setEffects([
  effect('surfaceBlur', { radius: 4, threshold: 40, strength: 0.75 }),
  effect('exposure', { exposure: 0.2 }),
  effect('curves', { rgb: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], b: [[0, 0.08], [1, 0.95]] }),
  effect('colorBalance', { shadows: { yellowBlue: 0.2 }, highlights: { cyanRed: 0.15 } }),
  effect('hueSaturation', { range: hueSpan('greens'), hue: -15, saturation: 0.3 }),
  colorGradePresets['Teal & orange'](),
  { ...effect('vibrance', { vibrance: 0.4 }), enabled: false },
]);
viewer.setEffects(null);          // none
viewer.effects;                   // the current stack
```

| Type | Settings |
| --- | --- |
| `colorGrade` | `exposure`, `contrast`, `saturation`, `temperature`, `tint`, per-channel `lift`, `gamma` and `gain` (each `{ r, g, b }`), `palette` (five hex colours), `paletteMix` (0–1), `amount` (0–1) |
| `exposure` | `exposure` (stops), `gamma` |
| `brightnessContrast` | `brightness`, `contrast` |
| `whiteBalance` | `temperature`, `tint` |
| `vibrance` | `vibrance`, `saturation` |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` |
| `curves` | `rgb`, `r`, `g`, `b`: points through a monotone cubic spline |
| `colorBalance` | `shadows`, `midtones`, `highlights` (`cyanRed`, `magentaGreen`, `yellowBlue`), `preserveLuminosity` |
| `hueSaturation` | `range` (null for all colours or a span such as `hueSpan('blues')`), `hue`, `saturation`, `lightness` |
| `tint` | `black`, `white` (hex), `amount` |
| `posterize` | `levels` per channel (2-32) |
| `surfaceBlur` | `radius` (0–24 CSS px, default 4), `threshold` (0–255, default 40), `strength` (0–1, default 1) |

For a single grade, try `effect('colorGrade', { exposure: 0.2, lift: { b: 0.06 }, gain: { r: 1.08 } })` or `colorGradePresets['Teal & orange']()`. Each grade preset creates a fresh editable effect. Exposure and white balance operate in linear light. Contrast, saturation and the grading wheels work in display RGB. After contrast, the palette maps luminance through five colours at 0%, 25%, 50%, 75% and 100%. `paletteMix` blends the map into the image before saturation and the wheels. It defaults to zero. `amount` blends the entire grade.

Surface blur smooths nearby pixels of similar colour and leaves edges sharp. It gives more weight to close neighbours and ignores differences at or above `threshold`, measured as the root mean square of the red, green and blue differences. `strength` blends the result with the image entering the card. Setting any control to zero skips the effect.

The blur takes 25 samples per pixel at any radius. For wider radii it reads them from a copy of the picture reduced to a half, a quarter and so on, down to 1/32 at the widest. Detail finer than those samples counts as a difference too, so thin strokes that contrast with their surroundings survive.

Consecutive colour adjustments share one 33³ lookup table. An active Surface blur separates those groups. The renderer applies the next table in the same pass as the blur. `bakeEffectsLUT` alone skips spatial filters. Use `viewer.setEffects` to render the full stack.

`effect(type, settings)` fills in the defaults. The library also exports `defaultEffect(type)` and `effectTypes` (with display names). In the demo's Effects panel, add effects from the searchable **+ Add effect** menu or pick a thumbnail from the preset menu to replace the whole stack. Drag a card’s grip to reorder it or click **fx** to switch it off. In the curves editor, click to add a point. Drag it off the graph or double-click to remove it.

## Fill gaps

`viewer.setFill({ gaps: 24 })` fills the bare paper the strokes leave, in gaps up to that many CSS px across, with the average of the colours around them (`gaps: 0` is off, the default; also `fill` on `SplootViewer`). Larger empty areas stay paper, the fill fading out into them along the paint's outline. It's apart from the brush: `setBrush` and presets leave it as it is, and it's for sploot mode only. How much of a pixel is gap comes from how covered the paper is round it, the paint's coverage averaged over about the gap size from the layer's mipmaps (3 × 3 samples with tent weights); the same samples give the colour, the paint's average within about that many px. About 0.2 ms at 1160×1416. `opacity` (0-1, default 1) lets the paper show through like a thin wash; `spread` (× the gap size, default 1) sets how far around the colours are averaged; `softness` (0-1) feathers the edge to bare paper; `texture` (0-1) breaks the fill up with a grainy, scumbled texture. `enclosedOnly` (default false) fills only gaps the strokes close all the way round: otherwise notches and bays along an outline (between a figure's legs, say) fill too, and with it on, paper with a way out to the open paper beyond stays paper. Open paper (farther than the gap size from paint, by a jump flood at quarter resolution) spreads through the bare paper in 12 more passes at quarter resolution, a few tenths of a ms, up to about 6 gap sizes along the way, so the far end of a longer crack still fills. `backfill` (default false) also underpaints the bare paper that isn't a gap with the plain Gaussian render (from its low-resolution copy, wherever it's at least slightly covered): it fills holes too big for `gaps` where a scan is thin, but the Gaussians' soft edges reach past the strokes, so it leaves a solid rim, 10-15 px at 2× DPR, round a subject's outline. `backgroundBlend` (CSS px, default 0: off) is background interpolation: the paper still empty after that fades from the colour of the paint beside it into the background (the paper colour or the sky) over about that many px, so the painting's edges melt into what's behind instead of stopping. (`enclosedOnly`, `backfill` and `backgroundBlend` need `gaps` above 0.) How strongly is the paint's coverage blurred over that distance (half at a long straight edge, falling to none about that far out), so the fade is smooth and a lone fleck barely glows; nothing reaches past it, by the distance to the paint from a jump flood at quarter resolution. The colour is the paint's average within about each pixel's distance from it, so it gets smoother farther out. The demo has them under Rendering (**Only enclosed gaps** is `enclosedOnly`, **Underpaint from Gaussians** is `backfill`, **Background px** is `backgroundBlend`), off until you turn them on, and keeps them when you switch presets.

## Crease shading

`viewer.setAmbientOcclusion({ strength: 0.6 })` darkens the strokes in creases, corners and under things (`strength` 0-1, 0 is off, the default; also `ambientOcclusion` on `SplootViewer`). It's worked out from the depth of the low-resolution Gaussian render that colour sampling already draws, as volumetric obscurance: how much of a small sphere round each point lies behind the surface the render shows (half on a flat surface, more in a crease), so it needs no normals, which splat depth makes noisy. `radius` (default 0.1) is the sphere's size as a share of the camera's distance to what it orbits. Each stroke takes it at its splat's centre and darkens its own colour, so it stays in the painting's style; about 0.15 ms at 1418×1536. Photographed scenes already have their real shadowing in their colours, so this deepens it rather than adding light that wasn't there. With colour sampling and occlusion both off, it turns on the Gaussian render (about 3 ms on a 1M-splat scene). The demo has it as **Crease shading** under Rendering: a checkbox, with its strength and radius.

## Volumetric

`viewer.setVolumetric({ enabled: true, keys })` sets splats' opacity and tint by their distance from the camera, with keypoints like a gradient's stops: fade out what's right in front of the lens, or tint the far distance toward a haze. The gradient runs from the camera out to `range` (default 4.45), a multiple of the camera's distance to what it orbits, measured along the view direction, so it keeps its place in the picture as you zoom; changing `range` stretches the whole gradient. Each keypoint has a `position` along it (0-1), an `opacity` multiplying each splat's own, and a `tint` (`{ color, amount }`, mixing the splat's colour toward it). Each can also have a `blur` (0-1, 1 is a 24 CSS px radius). Any of the three can be `null`, off: splats there keep their own opacity or colour, or stay sharp. Values blend between keypoints (`blend`: `'smooth'`, `'linear'` or `'step'`) and stay at the first and last one's beyond them. It's baked into a 256-sample lookup texture that the Gaussian render and the strokes both read by each splat's depth, so the colour sampling, occlusion and underpaint follow it; opacity and tint cost nothing measurable, and splats it fades out entirely are skipped. Blur is drawn stroke by stroke, not over the finished picture, so near things blur over what's behind them: each stroke is drawn as if blurred by its splat's amount (its quad grown by it, its outline box-blurred, scanned brushes read from a coarser mip, bristles and texture faded out), and strokes far smaller than their blur become a soft patch of their paint. Each stroke's blur is jittered (0.35× to 1.65×, and moved by about half of it), so neighbours' soft edges don't line up into even bars along a shape. A blurred stroke covers far more pixels, so only a share of them is drawn (always the same ones), each stronger, keeping about four overlapping anywhere: about 5-8 ms a frame on a 1M-splat scene at 1418×1536. The Gaussian render doesn't blur. The demo has it as a **Volumetric** section: a gradient bar (click to add a keypoint, drag one along to move it, off the bar to remove it), the selected keypoint's opacity, tint and blur, each on or off for that keypoint, and the range and blend.

## Simplify (merge similar splats)

`simplify` merges nearby splats of similar colour into fewer, bigger ones, so the painting uses fewer, bolder strokes. It runs in a worker, in about 0.5 s for the train scan:

- At 0.5 it turns 815k splats into 255k and the lettering still reads.
- At 0.85 it leaves about 50k splats, for a loose, blocky study.

```ts
await viewer.load(url, { simplify: 0.5 });
await viewer.setSimplify({ amount: 0.8, colorTolerance: 0.25 });  // 0 turns it off
await viewer.setSimplify({ amount: 0, smoothColor: 0.6, smoothTolerance: 0.3 });  // smooth colour only
```

`smoothColor` (0-1, default 0) evens out colour without removing any splats: each splat takes the average colour of the splats around it whose colour is within `smoothTolerance` (default: `colorTolerance`, merging's) of its own, closer ones counting more, so similar areas flatten into one colour while edges between different colours stay sharp. While it's on, each brush's colour jitter is keyed on the splat's (smoothed) colour instead of being random per stroke, so a smoothed patch shifts as one and different patches still vary. Its neighbourhood grows like `amount`'s. With both on, colours are smoothed first, then merged. In the demo they're under **Simplify** with the **Merge splats** and **Smooth colour** checkboxes, each with its own **Amount** and **Colour tolerance** (`colorTolerance` and `smoothTolerance`), each with a **?** that says what it does.

How it works:
- **Grid:** splats are bucketed into a 3D grid whose cells double in size with each doubling of distance beyond the median radius.
- **Grouping:** inside each cell, splats are grouped by colour and by the brush they will get. Brushes are picked by how a splat's elongation ranks in the scene, so only splats in the same tenth of that ranking merge, and watercolour splotches never merge into pencil lines. Elongated splats also only merge with others pointing the same way, so railings and wires stay thin.
- **Merging:** each group is merged by moment matching: weighted mean position and colour, a covariance that covers the members and the gaps between them, and opacity that keeps the total amount of paint. The merged splat keeps its members' elongation rank (`SplatData.elongationRank`), so it is painted with their brush.

## Layers (meshes among the splats)

`viewer.addLayer(layer)` draws triangles in among the strokes: a character, a prop. The strokes have no depth of their own (they're sorted and drawn in order), so each of a layer's parts is sorted among the splats as one item, by its centre: the renderer finds where that depth falls in the current order (a binary search, in the frame it's drawn: on the CPU with the worker's sort, about 0.015 ms for 19 parts; on the GPU with the GPU sort, read back at once) and draws the part there, between the strokes behind it and those in front, in every drawing mode (front to back, back to front, gap filling, splat mode). Moving a part needs no new sort. Between them the parts hide each other with an ordinary 24-bit depth buffer: all of them go into it first, then each draws its colour at its place in the order where it's the front one. A part is all in front of or all behind each splat, so split something big into a few parts (feet, legs, body, arms, head) sorted on their own. A layer's `nearer()` (optional) sorts each part that much nearer than its centre, world units: for something standing on the ground, whose strokes round a foot would otherwise be sorted in front of its centre and paint over the boot.

`viewer.seeThrough = { to, radius, stop, opacity }` fades what's between the camera and a point, so it never hides a character: the splats reaching into the cone from the camera to a circle of `radius` round `to` (facing the camera), up to `stop` short of it, keep `opacity` of theirs (each splat's reach counted, about two of its longest spreads, so a long trunk stroke centred just outside fades too). Both the strokes and the Gaussian render (occlusion, gap filling) fade, so what's behind shows through. `null` turns it off.

`viewer.castShadow = { map, matrix, depth, width, color, blend, strength, softness, reach, bias, fade, fadeOver }` lays a shadow cast by something (a character) on the splats, from a shadow map: `map` is a depth texture (on WebGL2, `DEPTH_COMPONENT` with `NEAREST` filtering) of the caster drawn from the light with `matrix` (world to the map's clip space, column-major: an orthographic projection looking along the light), whose depth spans `depth` world units and is `width` across. A splat whose centre is behind the caster, seen from the light (by more than `bias` world units), gets `color` (RGB, 0-1) blended over it by `blend` (`CAST_SHADOW_BLENDS`: `'normal'`, `'multiply'`, `'darken'`, `'color-burn'`, `'linear-burn'`, `'overlay'`, `'soft-light'`, `'color'`, `'luminosity'`, `'screen'`, `'lighten'`, as Photoshop's), as strong as `strength`. The edge is as soft as the light is wide: `softness` world units wider for each world unit between the caster and the splat (the tangent of the light's angular radius; 0: hard), found from the blockers round it, so it's sharp where they touch and softer further off; and at least as wide as the splat itself, so a big splat on the edge is shaded by how much of it is covered. It fades out over the second half of `reach` world units past the caster, and with `fade` (0-1) gets lighter the further it falls from the caster, to (1 - `fade`) of `strength` at `fadeOver` world units past it along the light (default `reach`; the gap under the top of the caster, its height over the sine of the light's elevation, makes the shadow of its far end the lightest): darkest where they touch. It's over both the strokes and the Gaussian render they take colour from; a brush is still picked by the splat's own colour, and layers' own splats (a character's pseudo-splats) aren't touched. `null` turns it off.

```ts
import { MeshLayer, boxGeometry } from 'sploot';

const layer = new MeshLayer();                       // plain lit meshes, a model matrix per part
const body = layer.addPart(boxGeometry(0.3, 0.6, 0.2, [0.8, 0.2, 0.2]));
viewer.addLayer(layer);
viewer.onFrame = (dt) => {                           // every animation frame
  layer.setMatrix(body, matrix);                     // column-major
  viewer.layerChanged();                             // redraw, and no cross-fade while it moves
};
```

### WebGPU layers and shadows

A WebGPU layer implements `centers()` and one or more of the hooks below. A layer with only splats can return `[]` for its centres. Implement the corresponding WebGL2 hooks too if you want to support both backends. Code using `ctx.gl` runs only on WebGL2.

| WebGPU hook | WebGL2 hook | When it runs |
| --- | --- | --- |
| `splatsWebGPU(ctx)` | `splats(ctx)` | Once before drawing, to supply packed splats for GPU sorting and projection |
| `drawDepthWebGPU(count, ctx)` | `drawDepth(count, ctx)` | Optional single depth draw for the first `count` parts |
| `drawWebGPU(part, ctx)` | `draw(part, ctx)` | Once per part for colour and, without a batched depth draw, for depth |
| `overWebGPU(ctx)` | `over(ctx)` | Once at the nearest part, in front of its strokes |

For triangle draws, use `ctx.depthStencil` and `ctx.targets` in the pipeline descriptor, cache the pipelines per device, pass and `ctx.frontToBack`, and record draws on `ctx.encoder`. Leave the pass open. See [WebGPULayerDrawContext](../src/layers.ts) for clip coordinates.

For splats, return `{ texture, count }` or `null`. Supply a layer-owned `rgba32uint` texture with `GPUTextureUsage.TEXTURE_BINDING` and the layout returned by `packSplats`. Use the frame's command encoder to generate or copy the texture before the sort. The viewer submits the commands and the layer retains ownership of its texture.

For `viewer.castShadow.map`, pass a single-sample 2D `GPUTexture` with `GPUTextureUsage.TEXTURE_BINDING`. It can be a depth attachment or contain depth in the red channel of `r8unorm`, `r16float`, `r32float`, `rgba8unorm` or `rgba16float`. The default matrix for external WebGPU maps uses a 0–1 depth range and top-down rows. Set `clipSpace: 'webgl'` for a −1 to 1 projection and bottom-up rows. A supplied map takes precedence over the built-in character shadow.

### WebGL2 layers

Anything with `centers()` (x y z per part) and `draw(part, ctx)` is a layer: the renderer binds the target and sets the viewport, blending, depth test and colour mask, and `draw` binds its own program and vertex array and draws with `ctx.view` and `ctx.proj` (skinned meshes, say). Its fragment shader writes premultiplied colour. At 1528×1536 with 1.2M splats, the test figure (10 parts) took 0.12 ms to draw, 100 parts 0.28 ms and a 160k-triangle mesh 0.18 ms, and the strokes pass got no slower (a little faster: what a part covers hides the strokes behind it). The real cost of something moving is that the picture is redrawn every frame instead of only when the camera moves. [monet](../monet/)'s character is a layer of its own: a skinned low-poly mesh split into a part per bone.

## Lower-level pieces

`StrokeRenderer` (WebGL2 draw), `DepthSorter` (worker sort), `GpuSorter` (GPU sort), `OrbitControls`, `packSplats`, and the parsers `parsePly` / `parseSplat` / `parseSpz` (async) / `parseSplatBuffer` (any of them, by content) / `loadSplatUrl` are all exported, so you can embed the stroke renderer in your own render loop.

## WebGPU

The [demo](https://www.gsploot.com/) tries WebGPU first and falls back to WebGL2. Use **Rendering → Renderer** or add `?backend=webgl2` or `?backend=webgpu` to the URL. Switching reloads the page. For a sample or URL, the viewer keeps the current scene, detail level, camera and shareable settings. Reopen local scene and sky files after switching. WebGPU requires localhost or HTTPS. [Monet](../monet/) and the `SplootViewer` constructor still default to WebGL2.

```ts
import { SplootViewer, requestWebGPU } from 'sploot';

const viewer = new SplootViewer({ webgpu: await requestWebGPU() });
console.log(viewer.backend); // 'webgpu' or 'webgl2'
```

Request a separate device for each viewer. The renderer and its shaders load on demand. With WebGPU, **Auto** uses a stable GPU radix sort at all scene sizes. **Worker** still runs the CPU sorter. WebGL2's Auto switches to the worker above 524,288 splats, which can give it an advantage in large scenes where a slightly older order is acceptable.

The WebGPU path projects splats and removes invisible strokes with compute shaders. Indirect draws place mesh parts between ranges of strokes without waiting for the GPU to send the order back. It supports `MeshLayer` and monet's skinned character. WebGPU loads the alternate shaders for **Slim stroke varyings** and **Per-stroke texture scale** when selected. Brushes with per-dab dynamics always pass their modified colours and sizes to the fragment shader.

Both apps can load SOG scenes and render their built-in layers with WebGL disabled. A viewer reuses its device for SOG decoding. Standalone `loadSogUrl` chooses WebGPU when available. Pass `{ device: viewer.gpuDevice }` to reuse a viewer's device, or `{ device: null }` for the WebGL2 reader.

For [custom layers](#layers-meshes-among-the-splats) and shadow maps, create resources on `viewer.gpuDevice`. The viewer owns that device. After device loss, discard cached handles in `contextLost()`, create resources on the replacement device and reassign any external shadow map.

Run `npm run test:webgpu` with Chrome installed for sorting, image comparisons and device recovery. It also checks lossless SOG decoding, brush previews, external shadows, packed layer splats and the monet character with WebGL disabled. Add `-- --benchmark` to stream Ginkgo, Utrecht and Cyborg and time the same turns on both renderers. The benchmark reports uncapped throughput from the median of seven 16-frame batches after warm-up.

The generated WGSL in `src/webgpu/programs.ts` and `src/webgpu/variants.ts` comes from the shared shader sources. After changing GLSL, run `npm run shaders:webgpu` from the repository root with Node 24 or later. The shader compilers are development dependencies.

## Performance

Large captures (millions of splats) are limited by the GPU. The renderer:

1. **Projects each splat once per frame.** A pass with one fragment per splat projects it, picks its brush and works out its stroke, and packs the result into two textures (and a third that holds each splat's eased occlusion). The stroke quads then only read that back, instead of redoing the projection at every quad corner.
2. **Renders the Gaussian occluders at half resolution, or not at all.** The plain Gaussian render that strokes take their opacity and colour from is drawn at half a pixel per CSS pixel (a quarter of the CSS pixels), halving its cost with no visible change. It serves two things: **occlusion** (off by default; `occlusion: true` on `SplootViewer`, or `viewer.setOcclusion(true)`, fades strokes the surfaces in front hide, which otherwise paint through) and **colour sampling** (on by default; `colorSampling: false`, or `viewer.setColorSampling(false)`: every stroke keeps its splat's own colour, blotchier; this is the one that shows most). With both off the pass is skipped, about 1.8 ms a frame (12%) at 3210 × 2060 with 1.2M splats, and round splats' strokes no longer follow edges; with either on it still runs, so one alone saves next to nothing.
3. **Skips noise where it can't show.** It discards a quad's padding before any noise is computed, skips bristle and tint noise on strokes a few pixels wide, and reads its value noise from a small texture.
4. **Works out once a stroke what holds over the whole stroke.** The pixel shader is most of a frame, and some of its work gave the same answer at every pixel of a stroke: which scan layer it draws (an integer modulo, slow on GPUs), and its texture's angle (with its cosine and sine), pitch and small-stroke fade. The vertex shader works these out at the quad's corners instead, which made the stroke pass 6-20% faster across the presets (15% on a five-brush rule set). Watercolour quads are also no bigger than their most ragged edge.
5. **Compiles only the brushes in use.** The stroke shader is built with just the brush styles, textures and texture modes the current brush uses (10-35% faster than one holding them all). A new combination compiles in the background while the one with everything draws, so changing brushes never waits.
6. **Thins tiny splats** (`thinning`, see the brush settings above). Most splats in a large scene are smaller than the smallest stroke, and drawing each one as a full stroke is most of the cost.
7. **Can render at a lower resolution.** With `renderScale: 0.5` (on `SplootViewer`, or `viewer.setRenderScale(0.5)`) it renders half the canvas's pixels across, a quarter of them in all, and scales the picture up; brush sizes follow, so the painting keeps its look, only softer. On a 1920×1080 retina window that took turning the camera from 43 to 73 fps. The demo has Full, ¾, ½, ⅓ and ¼ under **Rendering** (or `?scale=0.5`).
8. **Can lower the resolution while the camera moves.** Off by default. With `motionPixelRatio: 1` (on `SplootViewer`, or `viewer.motionPixelRatio = 1`), high-DPI screens render the moving picture at 1 pixel per CSS pixel and sharpen once the camera stops; the demo has a checkbox for it under **Rendering**.
9. **Sorts on the GPU or in a worker** (`sort: 'auto' | 'gpu' | 'cpu'`, or `viewer.sortMode`). WebGL2 has no compute shaders, so the GPU sort is a bitonic sort in fragment-shader passes over (index, depth key) pairs, several steps per pass and unrolled in registers: 75 passes for a million splats. It computes the keys from the splats already on the GPU, so nothing is uploaded, and the order is always that of the frame being drawn. Its time comes out of the frame, though: on an M5 Pro, 1.2 ms for 256k splats, 2.3 ms for 512k, 4.9 ms for 1M and 8 ms for 2M. The worker's radix sort takes longer (about 19 ms for 1.2M, plus 1 ms to upload the order) but runs on another core, so frames don't wait for it. Turning the camera over a 1M scene, the GPU sort drew 10-15% fewer frames. So `'auto'` sorts on the GPU up to half a million splats and in the worker above. The demo has Auto, GPU and Worker under **Rendering** (or `?sort=gpu`).

Changes that would pop are smoothed instead:
- **Draw order:** splats are depth-sorted exactly (32-bit keys; see 9 above), so overlapping strokes only swap when they really cross in depth. When a new order lands with the camera still, it fades in over about 300 ms. The same fade covers the sharpening after the camera stops.
- **Thinned strokes:** they fade in as they grow instead of appearing at once.
- **Big strokes at the screen edge:** they are kept while any part of them is on screen.
- **Strokes near the camera:** they fade out instead of disappearing at the near plane.
- **Strokes behind others:** how much of each the surfaces in front let through, and the colour it samples, ease over about 90 ms (see above).

**Frame pacing.** When frames take longer than the display's refresh, the viewer draws them on an even fraction of it (60, 40 or 30 fps on a 120 Hz screen) rather than as soon as each is done, so every frame stays on screen equally long. Unpaced, 70 fps on a 120 Hz screen shows frames for one refresh or two at random, which reads as stutter however high the average. The pace adapts: it slows a step when over a quarter of recent frames run late, and tries a step faster after a second and a half without. `framePacing: false` (or `viewer.framePacing = false`) draws as fast as it can instead; `viewer.framePace` says the pace now. A new draw order from the worker is uploaded when the next frame starts, not when it arrives, since uploading while the GPU is still drawing with the old one can hold up the page.

To watch the frame rate, the demo shows one in the picture's top-right corner (Rendering → Show frame rate, or `?fps=1`): frames per second, the average and longest gap between frames in the last second (a hitch the average hides), and the pace. A page of your own can count `viewer.onDraw`, which is called after each frame. The picture is only redrawn when something changes, so a still view draws nothing.

**Strokes drawn.** `viewer.countStrokes = true` counts how many strokes (Gaussians, in splat mode) each frame draws into `viewer.strokesDrawn`: what's left of the scene's splats (`viewer.splatCount`) once those off screen, faded out, thinned or hidden by a rule are culled. A small GPU pass adds a point per drawn stroke into a 64×64 float target, at most four times a second, read back a frame or two later without waiting on the GPU. The demo turns it on and shows it at the bottom of the panel, as drawn / total.

For more speed, raise `thinning` toward 1, set `simplify` when loading, or lower `pixelRatio`.

### Splat resolution by depth

Splat resolution by depth is off by default. To enable it, check **Splat resolution by depth** just below **Rendering**. The demo remembers your choice on this device. Click the bar to add a point, drag it to set the depth, then choose a resolution. Drag a point off the bar to remove it. **Bar range** changes how much depth the editor shows.

Each point marks the center of a transition. **Blend width** sets its total width as a percentage of that depth. At 4 units, the default 80% blends from 2.4 to 5.6 units. Set it to 0% for a hard cut. Wider transitions draw more splats twice. The renderer limits the width so two transitions never overlap.

This example moves from full resolution to 75% around 3 units, then to half width and height around 7 units. Depth is measured along the camera's forward axis.

```ts
viewer.setDepthResolution({
  enabled: true,
  keys: [{ depth: 3, scale: 0.75, blend: 0.4 }, { depth: 7, scale: 0.5, blend: 0.3 }],
});
```

Up to four points are supported. Scales are relative to the current render size. Inside the blend, both resolutions render the same depth interval at normal opacity. Each records how much the visible strokes should contribute to the transition. The renderer uses those weights to mix the two images once per pixel, so a stack of opaque splats follows the same transition as an isolated stroke. WebGPU composites the bands in depth order before filling gaps and applying colour effects. Multiple bands require GPU sorting and a scene without interleaved layers or a separate back layer. Otherwise the viewer keeps the ordinary render scale.

A single point at depth 0 applies to the whole frame on either backend. With a scale of 0.5 it renders a quarter as many pixels. **Merge distant splats** is a separate setting that replaces distant regions with fewer, larger splats and can lose fine detail. Leave it off to retain the original splats.

### Memory budget

`splatBudgetBytes` limits the viewer's resident splat and sort textures. It defaults to 256 MiB on
coarse-pointer or low-memory devices and 768 MiB elsewhere. The limit also respects maximum texture size.
Check `viewer.gpuMaxSplats` before selecting an explicit SOG level. Screen targets, the sky and CPU copies
are additional costs. Custom layers that own GL resources can implement `contextLost()` and recreate
their buffers on the next draw.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Demo with hot reload |
| `npm run build` | Library → `dist/sploot.js` + type declarations |
| `npm run build:demo` | Static demo → `demo-dist/` (relative paths, ready for GitHub Pages or Vercel) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:brushes` | Run the browser and WebGL tests. Install Chromium once with `npx playwright install chromium` |
| `npm run test:loaders` | Build the library and test PLY and SPZ decoding with in-memory fixtures |
| `npm run test:scenes` | Check cancellation, failed imports, skies and level switching in Sploot and Monet with Chromium |
| `npm run test:camera` | Check keyboard, touch, mouse look and the chase camera in Firefox. Add `-- --chromium` to run in Chromium |
| `npm run test:performance` | Build the library and check rendering and scene processing in Chromium |
| `npm run test:webgpu` | Build and run the [WebGPU checks](#webgpu) in Chrome |
| `npm run shaders:webgpu` | Regenerate WGSL after changing GLSL (Node.js 24 or later) |
| `node scripts/bake-brushes.mjs <increased_opacity dir>` | Rebuild `src/brushes/long.png`, `round.png` and `layout.json` (the scanned-brush texture strips) from the scans' `grunge_brushes/increased_opacity` folder; see the script for the source and picks. It rewrites `layout.json` without the pencil entry, so run `bake-pencils.mjs` after it. Needs ffmpeg |
| `node scripts/bake-textures.mjs <DP106881.jpg> <LDR_LLL1_0.png>` | Rebuild `src/brushes/charcoal.png` and `noise.png` (the charcoal and noise textures: tileable, evenly spread threshold maps) from the charcoal drawing and the blue-noise file; see the script for the sources. Needs ffmpeg |
| `node scripts/bake-pencils.mjs <sheet.jpg> [--sheet out.png]` | Rebuild `src/brushes/pencil.png` (the pencil marks) and its entry in `layout.json` from the source sheet; see the script. Needs ffmpeg |

### Performance checks

From the repository root, run `npm run test:performance` to exercise the built library in Chromium.
Use `npm run test:performance -- --benchmark` for hardware Chrome timings on a seeded 1.2 million splat scene
and a 480,000 splat scene with distance detail. Compare runs on the same machine at the same display size.
The browser checks verify camera fitting, frame pacing, coverage while switching detail, screenshots
after a camera roll, streamed download progress, worker output and WebGL context recovery.
The benchmark starts after generating the fixture. A zero for `longestTaskMs` means Chrome reported
no long tasks during the measurement.

### Deploying the demo to Vercel

`vercel.json` builds the demo (`npm run build:demo`) and serves `demo-dist/`, so importing the repository into Vercel (or running `vercel` here) needs no settings. The same build puts [monet](../monet/) beside it, at `/monet/` (linked from the demo's About), without what monet's `.gitignore` leaves out of the repository. The game builds alongside it at `/soar/`. Scenes and skies load from their own hosts at run time; the site itself is static.
