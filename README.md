# sploot

A Gaussian splatting viewer for the web that paints every splat as a **brush stroke** instead of a Gaussian blob.

Each splat is projected exactly as in a regular 3DGS renderer (3D covariance → 2D screen-space covariance). Then, instead of an ellipse with Gaussian falloff, sploot lays a stroke along it:

- **Width** comes from the splat's on-screen extent *across* the stroke, so small detailed splats become fine strokes and large splats become broad ones. You can also snap every stroke to a fixed **brush set** (e.g. `[2, 6, 18]` px), so the image is built from a few distinct thicknesses, like a painter switching brushes.
- **Length and direction** come from the extent *along* the splat's major axis. Round splats get a fixed random direction in world space, so they don't flicker as the camera moves, except along an edge in the picture (a trunk against the ground), where they follow the edge instead of crossing it. A stroke much longer than its splat stops short of a colour change. A hatch control pulls every stroke toward one screen angle.
- **Paint**: the fragment shader draws a flat, round or comet silhouette with ragged edges, bristle streaks, dry-brush gaps that grow toward the end of the stroke, and fake impasto relief.
- **Mixed media**: each splat can get a different brush depending on how elongated it is in 3D. By default the roundest 30% of a scene's splats become **watercolour splotches** (soft blots with a wobbly edge), the most needle-like 30% become **pencil lines** (graphite slivers), and the rest are oil strokes. Strokes are solid by default; with `texture` on, splotches become transparent washes with pigment pooled at the edge, pencil becomes one to three sketchy lines with paper tooth, and oil strokes get bristles. Elongation is measured on the 3D splat, so a splat keeps its brush as the camera moves.

It uses WebGL2, has no runtime dependencies, and sorts back-to-front in a Web Worker.

## Quick start

```bash
npm install
npm run dev
```

The demo opens on the public train-yard capture (33 MB, ≈1M splats); the **Scene** picker switches to other public environment scans (truck, tree hill, stump, garden, bicycle, and a ginkgo grove from SuperSplat) or a procedural landscape that needs no download. Use **Open your own** in the panel, drag a file onto the page, or pass `?url=` to load a real capture:

```
http://localhost:5173/?url=https://example.com/scene.ply
```

Public scenes to try (from the antimatter15/splat sample set on Hugging Face):

```
http://localhost:5173/?url=https://huggingface.co/cakewalk/splat-data/resolve/main/train.splat
http://localhost:5173/?preset=impressionist&url=https://huggingface.co/cakewalk/splat-data/resolve/main/plush.splat
```

Set the shape to `splat` to see the scene as plain Gaussians for comparison.

Scenes from the reference 3DGS trainer are Y-down (COLMAP). `?url=` assumes Y-down; add `&up=y` for Y-up scenes, or use the checkbox in the panel. `?preset=ink` picks a starting preset. The **Gaussian splat / Gaussian sploot** switch at the top of the panel (or the `S` key, or `?mode=splat`) flips between the plain Gaussians and the brush strokes.

## Library usage

```ts
import { SplootViewer } from 'sploot';

const viewer = new SplootViewer({
  container: document.getElementById('app')!,
  brush: 'impressionist',  // or a Partial<BrushSettings>
  background: '#f3ede2',
});

await viewer.load('scene.ply', { up: [0, -1, 0] });  // .ply, .splat, SOG meta.json, File, Blob or ArrayBuffer

viewer.setBrush({ brushSizes: [2, 6, 18], thicknessJitter: 0.5 });
viewer.setBrush('hatching');                        // switch preset
viewer.setMode('splat');                            // plain Gaussians for reference; 'sploot' for strokes
```

Render your own splats with `viewer.setSplats(data)`, where `data` is a `SplatData`:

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

### Brush settings

| Setting | Meaning |
| --- | --- |
| `shape` | Main brush: `'flat'`, `'round'` (tapers at both ends), `'comet'` (blunt head, thin tail), `'watercolor'`, `'pencil'`, or `'splat'` (plain Gaussians, for comparison) |
| `roundShape` / `longShape` | Brush for the roundest / most needle-like splats (`null` = use `shape`) |
| `roundShare` / `longShare` | Share of the scene's splats (0-1, ranked by 3D elongation) that count as round / long |
| `wash` / `rim` | Watercolour wash opacity; darkness of the pigment pooled at the edge (*texture*) |
| `pencilWidth` / `pencilColor` | Pencil line width (CSS px, *texture*); 0 = graphite grey, 1 = coloured pencil |
| `thickness` | Multiplier on the splat's projected width |
| `brushSizes` | Brush set in CSS px; strokes snap to the nearest size (log scale). Empty = continuous |
| `thicknessJitter` | Random per-stroke width variation (in octaves) |
| `minWidth` / `maxWidth` | Clamp on stroke width, CSS px. Splats that would be much wider fade out (near-camera floaters) |
| `thinning` | 0–1 (default 0.5). Splats smaller than the minimum stroke are randomly thinned out so they paint about 1/`thinning` × their own area instead of a full stroke each. Large scenes are mostly such splats, so this is the main speed control; 0 keeps them all |
| `length` | Multiplier on the splat's projected length |
| `minAspect` | Strokes are at least this many times longer than wide |
| `maxLength` | Clamp on stroke length, CSS px |
| `angleJitter` | Random rotation per stroke and watercolour splotch, up to ± this many radians |
| `hatch` / `hatchAngle` | Pull strokes toward a single screen-space angle |
| `bend` | Stroke curvature |
| `texture` | Default false: every stroke is a solid shape, which stays steady while the camera moves. True adds the paint texture inside strokes (bristles, dry brush, relief, watercolour blooms and rims, pencil tooth); the settings below marked *texture* need it |
| `bristles` / `bristleDensity` | Bristle streaks along the stroke (*texture*) |
| `roughness` | Ragged edges and ends |
| `dryness` | Paint running out toward the end of the stroke (*texture*) |
| `impasto` | Fake paint relief shading (*texture*) |
| `softness` | Edge feather |
| `opacity` / `opacityGamma` | Opacity multiplier and curve (< 1 makes faint splats more solid) |
| `colorJitter` / `saturation` | Per-stroke colour variation; saturation multiplier |
| `sampleColor` | 0–1 (default 0.7): how much each stroke takes the colour the plain Gaussian render has where its splat lies, instead of the splat's own colour. Overlapping transparent splats blend into one even colour as Gaussians, but painted one by one each shows its own colour as a blotch |
| `hideOccluded` | Default true. Drops splats the Gaussian render hides (captures have many inside objects, in arbitrary colours, and their bigger strokes would poke out past the surface), and paints mostly hidden ones in the colour the render shows where they peek out |
| `posterize` | Limit each colour channel to this many levels (0 = off) for a flat, poster-like palette |

Presets (`brushPresets`): `mixed` (default: oil + watercolour + pencil), `oil`, `watercolor`, `pencil`, `sketchbook`, `impressionist`, `ink`, `dryBrush`, `marker`, `hatching`.

### Lower-level pieces

`StrokeRenderer` (WebGL2 draw), `DepthSorter` (worker sort), `OrbitControls`, `packSplats`, and the parsers `parsePly` / `parseSplat` / `loadSplatUrl` are all exported, so you can embed the stroke renderer in your own render loop.

## Colour grade

Photo-editor style adjustments for the finished picture, in both splat and sploot mode:

```ts
viewer.setGrade('warm film');   // presets: none, warm film, faded, cool night, noir, vivid
viewer.setGrade({
  exposure: 0.2, contrast: 0.1, temperature: 0.3, tint: 0, vibrance: 0.4,
  levels: { inBlack: 0.05, gamma: 1.1 },
  curves: { rgb: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], b: [[0, 0.08], [1, 0.95]] },
  balance: { shadows: { yellowBlue: 0.2 }, highlights: { cyanRed: 0.15 } },
  hsl: { master: { saturation: -0.1 }, greens: { hue: -15, saturation: 0.3 } },
});
viewer.setGrade(null);          // reset
```

- **Basic:** exposure, contrast, temperature, tint, vibrance.
- **Levels:** input black/white points, gamma, output range.
- **Curves:** master RGB plus red, green and blue curves through any number of points (monotone cubic spline).
- **Colour balance:** shadows, midtones and highlights, with optional luminosity preservation.
- **Hue / saturation:** for all colours, or for reds, yellows, greens, cyans, blues or magentas.

A patch merges over the current grade. Everything is baked into one 33³ 3D lookup table applied in a final full-screen pass, so the cost doesn't depend on how many adjustments are on. The demo panel has a curves editor (click to add a point, drag it off the graph or double-click to remove it) and controls for the rest.

## Cleanup

`viewer.load()` runs a load-time cleanup (in a worker, ~0.35 s for 1M splats). It needs only the splats:

- drops near-invisible splats,
- splits off the far background shell,
- finds faint sky-coloured "bleed" splats on silhouettes,
- removes floaters: pieces of the scene's occupancy grid far smaller than the main one,
- draws the background and bleed in a back layer, so foreground strokes always paint over the sky; seen from outside, the near side of the sky dome is cut away.

```ts
await viewer.load(url, { cleanup: { bleed: 0.7, floaters: 'remove' } });  // or cleanup: false
await viewer.setCleanup(false);   // re-run or disable on the loaded scene
viewer.cleanupStats;              // what it did
```

See [docs/cleanup.md](docs/cleanup.md) for how it works and a survey of other cleanup methods.

## Simplify (merge similar splats)

`simplify` merges nearby splats of similar colour into fewer, bigger ones, so the painting uses fewer, bolder strokes. It runs after cleanup, in a worker, in about 0.5 s for the train scan:

- At 0.5 it turns 815k splats into 255k and the lettering still reads.
- At 0.85 it leaves about 50k splats, for a loose, blocky study.

```ts
await viewer.load(url, { simplify: 0.5 });
await viewer.setSimplify({ amount: 0.8, colorTolerance: 0.25 });  // 0 turns it off
```

How it works:
- **Grid:** splats are bucketed into a 3D grid whose cells double in size with each doubling of distance beyond the median radius.
- **Grouping:** inside each cell, splats are grouped by colour and by the brush they will get. Brushes are picked by how a splat's elongation ranks in the scene, so only splats in the same tenth of that ranking merge, and watercolour splotches never merge into pencil lines. Elongated splats also only merge with others pointing the same way, so railings and wires stay thin.
- **Merging:** each group is merged by moment matching: weighted mean position and colour, a covariance that covers the members and the gaps between them, and opacity that keeps the total amount of paint. The merged splat keeps its members' elongation rank (`SplatData.elongationRank`), so it is painted with their brush.

## Performance

Large captures (millions of splats) are limited by the GPU. The renderer:

1. **Projects each splat once per frame.** A pass with one fragment per splat projects it, picks its brush and works out its stroke, and packs the result into two textures. The stroke quads then only read that back, instead of redoing the projection at every quad corner.
2. **Skips noise where it can't show.** It discards a quad's padding before any noise is computed, skips bristle and tint noise on strokes a few pixels wide, and reads its value noise from a small texture.
3. **Thins tiny splats** (`thinning`, see the brush settings above). Most splats in a large scene are smaller than the smallest stroke, and drawing each one as a full stroke is most of the cost.
4. **Skips hidden splats.** A low-resolution Gaussian pass records, per pixel, the render's colour and the mean and spread of the depth its opacity comes from. Splats that show nowhere get no stroke (see `hideOccluded`); the same pass supplies the colours for `sampleColor`.
5. **Lowers the resolution while the camera moves.** On high-DPI screens the moving picture renders at `motionPixelRatio` (default 1) pixels per CSS pixel and sharpens once the camera stops. Pass `motionPixelRatio: null` to `SplootViewer` (or set `viewer.motionPixelRatio = null`) to turn this off; the demo has a checkbox for it under **Rendering**.

Changes that would pop are smoothed instead:
- **Draw order:** splats are depth-sorted exactly (32-bit keys, two radix passes in a worker), so overlapping strokes only swap when they really cross in depth. When a new order lands with the camera still, it fades in over about 250 ms. The same fade covers the sharpening after the camera stops.
- **Thinned strokes:** they fade in as they grow instead of appearing at once.
- **Big strokes at the screen edge:** they are kept while any part of them is on screen.
- **Strokes near the camera:** they fade out instead of disappearing at the near plane.

For more speed, raise `thinning` toward 1, set `simplify` when loading, or lower `pixelRatio`.

## Supported formats

- **PLY**: binary PLY as written by the reference 3D Gaussian Splatting trainer (`x y z f_dc_* opacity scale_* rot_*`). Higher-order SH is ignored; strokes use the base colour. Plain coloured point clouds also load, as small round splats.
- **.splat**: the 32-byte-per-splat format from antimatter15/splat.
- **SOG** (PlayCanvas / SuperSplat, as written by splat-transform): a `meta.json` URL, or a streamed scene's `lod-meta.json`, of which one level of detail is loaded (`lod`, or by default the finest with at most `maxSplats`, 1.5M). Higher-order SH is ignored.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Demo with hot reload |
| `npm run build` | Library → `dist/sploot.js` + type declarations |
| `npm run build:demo` | Static demo → `demo-dist/` (relative paths, ready for GitHub Pages) |
| `npm run typecheck` | `tsc --noEmit` |
