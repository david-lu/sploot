# sploot

A Gaussian splatting viewer for the web that paints every splat as a **brush stroke** instead of a Gaussian blob.

Each splat is projected exactly as in a regular 3DGS renderer (3D covariance → 2D screen-space covariance). Then, instead of an ellipse with Gaussian falloff, sploot lays a stroke along it:

- **Width** comes from the splat's on-screen extent *across* the stroke, so small detailed splats become fine strokes and large splats become broad ones. You can also snap every stroke to a fixed **brush set** (e.g. `[2, 6, 18]` px), so the image is built from a few distinct thicknesses, like a painter switching brushes.
- **Length and direction** come from the extent *along* the splat's major axis. Round splats get a fixed random direction in world space, so they don't flicker as the camera moves, except, with the procedural brushes, along an edge in the picture (a trunk against the ground), where they follow the edge instead of crossing it; a procedural stroke much longer than its splat also stops short of a colour change. Scanned brushes are simply the splat's ellipse. Each brush can turn its strokes from the splat's direction or lay them all at one angle on screen, like hatching.
- **Paint**: by default each stroke is a **scanned brush stroke**: real ink and paint strokes whose opacity (bristle gaps, dry edges) is part of the scan, stretched straight over the splat's ellipse. The texture is drawn in the stroke's own coordinates and mipmapped, so it moves with the stroke instead of shimmering. There are three pencils made from scanned pencil marks too (a single line, a bundle of scratched strokes, and crosshatching), and procedural brushes: flat, round and comet oil strokes, watercolour, and cut-outs: flat circles, squares, clusters and blobs, solid, their opacity a halftone. Any brush can have a texture, like Photoshop's: a texture of dots, squares, lines, charcoal or blue noise combined with the stroke as a halftone (solid, marks growing with opacity), AND, subtract or multiply.
- **Mixed media**: a list of **brush rules** picks each splat's brush from its 3D elongation, opacity or colour, first match wins, e.g. pencil for splats longer than 10:1, then oil for ones over 5:2 that are more than half opaque, then a default brush for the rest. By default the faintest splats (opacity < 0.2) aren't painted, needles longer than about 19:1 become **pencil** lines, faint ones (opacity < 0.37) grainy **watercolour**, the most needle-like 30% charcoal-grained **dry-brush streaks** (`dry`), the roundest 30% round **blots** (`dab`), and the rest loaded **oil** strokes. Everything a rule looks at is fixed per splat, so a splat keeps its brush as the camera moves.
- **Opacity and colour from the Gaussian render**: each stroke is as opaque as the plain Gaussian render shows its splat (its opacity times what the surfaces in front of it let through), and takes some of the render's colour there (`sampleColor`). Both come from a few samples of a low-resolution Gaussian render, and both ease from frame to frame over about 90 ms: unsmoothed, splats on or just behind a surface (a forest floor behind trunks, say) tip between hidden and shown as the camera moves, and whole strokes flicker. The viewer draws on for half a second after a change so they settle; snapshots take them as they are. Occlusion is off by default (`occlusion: true` turns it on); `colorSampling: false` turns colour sampling off (see Performance).

The [Sploot demo](https://www.gsploot.com/) tries WebGPU first and falls back to WebGL2 if it can't acquire a WebGPU device. Both renderers can sort back-to-front on the GPU or in a Web Worker. The one small runtime dependency, [fzstd](https://github.com/101arrowz/fzstd), loads only to open a version 4 `.spz`.

## Quick start

```bash
npm install
npm run dev
```

Use **Rendering → Renderer** or add `?backend=webgl2` or `?backend=webgpu` to the URL. Switching reloads the page. For a sample or URL, the viewer keeps the current scene, detail level, camera and shareable settings. Reopen local scene and sky files after switching. WebGPU requires localhost or HTTPS. [Monet](monet/) and the `SplootViewer` constructor still default to WebGL2.

### WebGPU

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

### Scenes

The demo opens on eggman's Utrecht canal from SuperSplat (streamed, ≈1.5M splats by default). You start on the wharf with warm haze in the distance and the Impressionist preset in charcoal. Picking the canal restores that look unless a link supplies its own. Sploot and Monet animate brush strokes at 6 fps by default. Turn off **Animate strokes** in the **Animate** section to keep them still.

In **Animate**, **Turn**, **Move** and **Size** each have a **Screen** or **Object** switch. The demos start all three at ±0.4 CSS px in Screen mode. Move shifts the centre along and across the stroke. Turn and Size measure how far the tip on the longer axis moves, so a large sky stroke turns through a smaller angle and changes size by a smaller percentage. Each setting applies independently from the original pose. Object mode uses degrees for Turn, a percentage of stroke width for Move and a percentage of stroke size for Size. Switching back restores the amount you set in that mode.

Open the scene panel at the top left to choose a SuperSplat sample or load your own file or URL. Alongside Utrecht, the picker offers a path through a ginkgo grove (≈1.2M splats by default), [Autumn at Cobb Cave](https://superspl.at/scene/0d2b285b) by whitephoenixstudios, sunrise on Ko Yao Yai beach, the Roman ruins of Jerash in Jordan, splatmania's Cyborg girl and eggman's Van Gogh sunflowers display in Sydney. Each sample ships with a thumbnail rendered by sploot at its opening view (`public/thumbs/`). If a thumbnail is missing, the picker can show the last view saved in this browser.

Cobb Cave loads all 5M splats together (59.6 MB), so devices with a smaller splat budget can't open it. Cyborg girl also loads in one piece (200k splats, 4.8 MB). The other samples stream at multiple levels of detail.

Clicking the name (its logo, the word or its **?**) says what sploot is, with links to the source on GitHub and to david-lu.com; every **?** in the panel opens a popup on what its setting does. You can also drag a `.ply`, `.splat` or `.spz` file onto the picture, or pass `?url=` to load a real capture:

```
http://localhost:5173/?url=https://example.com/scene.ply
```

Public scenes to try (from the antimatter15/splat sample set on Hugging Face):

```
http://localhost:5173/?url=https://huggingface.co/cakewalk/splat-data/resolve/main/train.splat
http://localhost:5173/?preset=impressionist&url=https://huggingface.co/cakewalk/splat-data/resolve/main/plush.splat
```

Set the shape to `splat` to see the scene as plain Gaussians for comparison.

Besides a file's own URL, the URL box (and `?url=`) takes a link to a scene's page on:

- **SuperSplat**: `superspl.at/scene/<id>`, opened where SuperSplat's own viewer starts.
- **Polycam**: `poly.cam/capture/<id>` or `poly.cam/explore/capture/<id>/<name>`, for Gaussian splat captures (Y-up, set for that scene).
- **Hugging Face**: a file's page (`…/blob/main/scene.ply`, in a model, dataset or Space), opened from `…/resolve/…`.
- **GitHub**: a file's page (`github.com/<owner>/<repo>/blob/<branch>/<path>`), opened from raw.githubusercontent.com, or, for a file kept in Git LFS, media.githubusercontent.com.

StorySplat and SplatMart don't let other sites read their scenes, so their links say so instead of opening.

Scenes from the reference 3DGS trainer are Y-down (COLMAP). `?url=` assumes Y-down; add `&up=y` for Y-up scenes, or use the checkbox in the panel. The demo starts on the `impressionist` preset; `?preset=watercolor` picks another. A preset is everything in the panel but the **Background** and **Rendering** sections (and not the Camera menu): the brush and its rules, animation, stroke limits, effects, volumetric, and cleanup & simplify. The built-in presets have the defaults for all but the brush and effects; your own (**+ New preset…** and **Save**, kept in this browser) keep what they were set to. The **Gaussian splat / Gaussian sploot** switch at the top of the panel (or `?mode=splat`) flips between the plain Gaussians and the brush strokes. For streamed scenes, the **Detail** chips pick the level of detail: each level has half the splats of the one above, and the default is the finest with at most 1.5M (`?lod=0` is the finest). The camera button at the bottom right of the picture saves the view as a PNG at the canvas's full resolution (`viewer.snapshot()`), named after the scene and the time; the one beside it goes full screen (or `F`). The demo keeps a setting in this browser only while it differs from its default (the render scale, the on/off switches, a scene's background, your presets); setting it back to the default forgets it.

The **Background** section chooses what's behind the strokes: a paper **Colour**, or a **Sky**. A sky is the scene's own, for scenes that come with one made of splats or, for a SuperSplat scene without one, the colour its own viewer shows behind it (`background.color` in the settings.json beside its files: scene 8c5b92c6, a mountain whose far splats are all the valley below, opens on its blue, not the paper), or an equirectangular panorama (HDRI): one of 20 CC0 skies from [Poly Haven](https://polyhaven.com/hdris), by time of day: clear and cloudy days, overcast, mist and snow, sunrises and sunsets, and night (`?sky=` with its id, e.g. `kloofendal`, `overcast`, `venice` or `stars`), or your own Radiance `.hdr` or JPEG / PNG / WebP panorama via **Import…** (dropping one on the picture works too), with **Exposure** (in stops) and **Rotation**. The scene's own sky splats are only drawn when they are the background. The sky menu is searchable, like the preset picker. The background goes with the scene: each one keeps its colour or sky (with its exposure and rotation) in this browser, and gets it back when you open it again; a scene opened for the first time shows its own sky if it has one, else the paper colour (an imported sky file is kept only for the visit, and `?sky=` sets the first scene's without keeping it). Grain and **Fill gaps** work over any of them.

Drag to look around in a window. Press **Tab** or **F**, or click the fullscreen button, for FPS-style controls. Move the mouse to look around without holding a button. Press **Tab** or **F** again to exit. **Esc** releases the mouse. If the browser denies pointer lock, mouse look still works until the cursor reaches the edge of the screen. Tab still moves between controls when the panel has focus.

Move with **WASD** or the **arrow keys**. Hold **Shift** to speed up or **C** to slow down. **Walk** keeps movement level. **Fly** moves along the line of sight. Use **E** to rise and **Q** to descend in either mode. Scroll to move forward or back. Right-drag or Ctrl/Cmd-drag to pan. On touchscreens, drag with one finger to look, pinch to move or drag two fingers to pan.

The **Camera** menu at the bottom left lets you switch between Walk and Fly. **Drag, idle** and **Drag, moving** set how you drag while still and while moving. **Look** turns toward the drag. **Grab** moves the picture with the pointer. The demo saves these preferences in this browser (`controls.drag` and `controls.dragMoving` in code). Fullscreen mouse look always turns toward the movement. The default turn speed is 0.005 radians per pixel (`controls.rotateSpeed`). Below 50° vertical field of view it scales down with the lens for finer adjustments. In an embedded viewer, `controls.firstPerson` switches mouse look on or off. Set `controls.firstPersonKey` to `null` to handle the shortcut yourself.

The **Move speed** setting (0.1× to 100×, `controls.speed` in code) speeds up or slows down keys, scroll and pan together. Moves (and the clipping planes) are measured in the distance to the target, so a scene whose start view puts the target just in front of the camera would crawl. So the scene's start view first has its target put out on the scene in front, the eye where it is, when it's less than 1% of the way there (`viewer.targetScene()`): SuperSplat's fly cameras put it 0.0001 units ahead, and scene 3b42349f moved at 0.005 units a second, over 100 times too slow for even 100× to catch up. Then each scene starts at `viewer.suggestedSpeed()`: half the depth of the scene in the middle of the start view (`viewer.sceneDepth()`, the near end of the splats within 20° of where it looks) over that distance, from 0.1× to 100×, so the keys move 0.3 of that depth a second in every scene (0.67 units a second in 3b42349f, whose near slope is 2.2 away). Cobb Cave starts at about 4.3×. SuperSplat's Shibuya crossing, whose target is 1.5 units ahead in a scene about 300 across, gets 42×. It sets the lens as a full-frame focal length and the roll, shows the camera's position, rotation, target and distance as numbers you can type into, and copies a link to the current view (`?cam=x,y,z,yaw,pitch,roll,mm,distance`). In code: `viewer.controls.mode = 'fly'` (or `'walk'`, the default), `controls.set({ fov, roll, … })`, `controls.setEye([x, y, z])` and `controls.turn(yaw, pitch, roll)`.

Walking on the scene (stopped by walls, standing on the floor, jumping) and a third-person character live in [monet](monet/), a game built on sploot: see its README; it opens every scene the demo does, with the demo's picker, Camera menu, Cleanup & simplify, Stats and corner buttons, which both pages share (`demo/scenes.ts`, `open-scene.ts`, `cleanup-ui.ts`, `stage-buttons.ts`, `shared.css`).

**Share links.** The link button at the bottom right of the picture copies a link to the scene, from this view, with every setting that makes the picture: the brush and its rules, effects, volumetric, animation, cleanup & simplify, the background (colour, grain and sky) and Rendering's Fill gaps, Crease shading, Occlusion and Colour sampling (not its speed settings, which suit the device). The scene, level of detail, mode and camera are readable parameters (`scene` or `url`, `lod`, `mode`, `cam`); the rest is one `look` parameter, only what differs from the defaults, as JSON compressed with deflate in URL-safe base64, so a link is a few hundred characters. Opening one shows it as it was, without changing your saved presets or settings. A scene from a file of yours can't go in a link: it gets the rest.

## Tutorial

### Painting a scene in the demo

A walk through the demo from a scene to a finished picture. Every **?** in the panel says what its setting does, so you can stop at any step and read up.

1. **Open a scene.** Click the scene panel at the top left and pick one, or paste a link to a scene on SuperSplat, Polycam, Hugging Face or GitHub, or drag a `.ply`, `.splat` or `.spz` file onto the picture (a SOG scene opens by its `meta.json` or `lod-meta.json` URL). For streamed scenes, the **Detail** chips under the scene trade splats for speed.
2. **Look around.** Drag to look or press **Tab** or **F** for fullscreen mouse look. Press either key again to exit or Esc to release the pointer. Move with WASD or the arrows, scroll to move forward and hold Shift to go faster. The **Camera** menu lets you change speed, switch to **Fly** or use **Grab** to drag the picture with the pointer.
3. **Compare with the capture.** The **Gaussian splat / Gaussian sploot** switch at the top of the panel flips between the plain Gaussians and the painting. A *sploot* is one splat drawn as a brush stroke: the splat gives it its place, size, angle and colour, the brush its shape and texture. The count at the bottom says how many the frame draws.
4. **Pick a preset.** The **Preset** menu (type to search) sets the whole look at once: the brushes, effects, volumetric and more. Start from the one closest to what you want.
5. **Change the brush.** In **Brush**, click the swatch on **Otherwise** to open [the brush library](#brush-library). Use **Brush settings** to change the mark. **+ Add rule** assigns a different brush to a subset of splats. For example, *pencil when ratio > 10* draws needle-like splats as pencil lines. Add conditions for opacity, elongation or a colour range. The first matching rule wins. Drag the ⠿ to reorder rules. Each rule shows the share of splats it paints.
6. **Adjust numbers.** Every number can be dragged up or down (Shift for bigger steps, Ctrl or Cmd for finer), clicked to type, or Alt-clicked to go back to its default (most have one).
7. **Grade the colour.** **Effects** stacks colour adjustments, like an image editor's: **+ Add effect** adds one (curves, levels, hue/saturation…), **Preset…** swaps in a ready-made stack, **fx** switches one off, and dragging a card reorders them.
8. **Add depth.** Turn on **Volumetric** to change splats by distance: click the gradient bar to add a keypoint, then give it an opacity, a tint or a blur. Fading out the keypoint at the lens removes clutter right in front of the camera; a tinted, half-transparent keypoint far off makes haze; blur near the lens makes a soft foreground.
9. **Fill the holes.** Where the strokes leave paper showing, **Rendering → Fill gaps** paints small gaps with the colours around them, and **Background px** fades the painting's ragged edges into the background. **Crease shading** darkens corners and creases.
10. **Set the background.** **Background** puts a paper colour (with grain) or a sky behind the painting: the scene's own, one of the panoramas, or your own `.hdr` or image.
11. **Make it bolder.** **Cleanup & simplify → Merge splats** merges similar neighbouring splats into fewer, bigger ones, for a looser painting; **Smooth colour** evens out blotchy colour without removing any.
12. **Keep the look.** In the preset menu, **+ New preset…** saves everything but Camera, Background and Rendering under a name; **Save** updates it later. Presets stay in this browser.
13. **Save or share it.** The camera button at the bottom right of the picture saves a PNG; the link button copies a link that opens this scene from this view with every setting, for anyone.

If it runs slowly, set **Rendering → Resolution** to ½, raise **Stroke limits → Thin tiny strokes**, or pick a coarser **Detail**.

### Using it in your own page

sploot isn't on npm (the `sploot` there is another package), so build it from a clone and install it from the folder:

```bash
git clone https://github.com/david-lu/sploot && cd sploot && npm install && npm run build
```

```bash
cd ../your-app && npm install ../sploot
```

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

The sections below have every setting.

## Library usage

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

### Sky

```ts
await viewer.setSky('sky.hdr', { exposure: 0.5, rotation: 90 });  // .hdr, JPEG, PNG, WebP or AVIF; URL, File, Blob or ArrayBuffer
viewer.setSkyOptions({ exposure: -1 });  // stops; rotation in degrees around the up axis
await viewer.setSky(null);               // back to plain paper
await viewer.showEnvironment(false);     // hide the scene's own sky (see below), without reloading
```

The panorama's centre faces the camera at yaw 0 and its top is the viewer's `up`. A `.hdr` is exposed and tone mapped (ACES); an ordinary image isn't tone mapped (exposure still scales it, clipped at white). Panoramas wider than 4096 px are shrunk as they load. The grain and vignette still go over the sky, and gap filling treats it like paper.

Some streamed SuperSplat scenes ship their sky and far surroundings as a separate set of splats, named by `environment` in `lod-meta.json`. As in PlayCanvas, it is loaded with every level of detail and placed with the scene; its splats go at the end of the `SplatData` (`data.environment` says how many), cleanup draws them in the back layer and, since that is the scene's background, doesn't split any of the rest off as background by distance (which would take most of a long trail), and the camera's far plane reaches past them. Pass `environment: false` to `load()` to skip it.

### Brush library

Open the swatch on a rule or **Otherwise** in Sploot or Monet. Search by name or group, then click a brush to use it. The preview shows one tip and a short stroke drawn with the scene renderer. The scene updates while you edit.

<img src="docs/brush-library.png" alt="Searchable brush library with tip and stroke previews" width="42%"> <img src="docs/brush-settings.png" alt="Brush Settings with texture controls and a live preview" width="42%">

- **+ Tip** imports PNG, JPEG or WebP images. A transparent cut-out uses its alpha channel. An opaque image uses dark ink on white. Use the tip selector under **Brush Tip Shape** to change just the tip and keep the other settings.
- **+ Texture** imports a repeating pattern. Lighter pixels let more paint through. Use **Invert** for the opposite effect. **Protect texture** keeps the pattern when you switch brushes.
- **Import ABR** loads a Photoshop brush library. You can also drop ABRs on the scene, or drop images and ABRs in the brush panel. Drop an image in **Texture** to use it as a pattern. The first imported brush becomes active.
- **Brush Settings** groups tip geometry, shape dynamics, scattering, texture, dual brush, colour dynamics, transfer, brush pose and paint. Uncheck a group to compare the result while keeping its values. Drag the angle dial or the value fields. Click a value to type it and Alt-click to reset it.
- **Save as brush…** adds a copy to **My brushes** in this browser. **Reset** restores the selected brush's saved values. The scene preset menu saves the entire look. **Export settings** includes the masks in use, so another browser can open that look without importing the source library. Prefer a settings file for large masks, which can exceed link or browser storage limits.

The library uses IndexedDB per site. Imports stay on the device. The 18 original brush choices retain their ids, so existing rules, presets and links can still use them. Hard round and Soft round share a computed tip.

#### Photoshop compatibility

The controls follow Adobe's [Brush Settings panel](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/display-brush-panel-brush-options.html) and [texture and dual brush controls](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/textured-and-dual-brush-settings.html). Sploot paints projected 3D splats. Size follows each splat, so a Photoshop diameter in pixels has no fixed screen equivalent. At zero spacing, one mark stretches over the splat. Positive spacing lays dabs along it. Spacing and count share a limit of 16 primary dabs per splat. Dense brushes can cost more to render.

Pen pressure follows splat opacity. **Brush Pose** supplies static pressure, tilt, rotation and wheel values. With pose disabled, controls requiring tilt, rotation or the wheel use full strength. Fade restarts on each splat. There is no live tablet path, stroke smoothing or Mixer Brush simulation. Bristle, erodible, wet edge, dual tip and blending effects are approximations.

The importer uses [ag-psd](https://github.com/Agamnentzar/ag-psd/blob/master/CHANGELOG.md) to read ABR versions 1, 2, 6, 7, 9 and 10. It maps sampled and computed tips, embedded patterns and supported settings. It reports missing samples, unsupported mappings and failed imports in the panel. Individual files and the ABR decoder each have a 256 MiB limit. Masks are reduced to at most 512 pixels on the longest side. Some files may have unreadable entries.

### Brush settings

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

The package exports `builtInBrushes`, `brushHeads`, `textures`, `textureModes`, `maskModes`, `BrushPreset`, `BrushTip`, `BrushMask` and `defaultTip`. Each rule can use its own tip. See [the type definitions](src/types.ts) for individual controls.

| Setting | Meaning |
| --- | --- |
| `shape` | Main brush. Use `'stamp'` for a custom mask or computed round tip. Scanned: `'oil'` (loaded flat brush), `'sweep'` (curved, tapering), `'dry'` (streaky dry brush), `'dab'` (round blot), `'splatter'` (ink splat); each is the scan stretched over the splat's 2σ ellipse (× the tip's `width` across, × `length` along). Scanned pencils, coloured pencil (a grey `tip.tint` makes them graphite): `'pencil'` (one line along the splat, at most `pencilWidth` thick), `'scratch'` (a bundle of strokes over it), `'crosshatch'` (a bundle laid at 45° on screen, turned by the tip's angle, over round splats, along long ones, with a second one across it where the colour is dark). Procedural: `'flat'`, `'round'` (tapers at both ends), `'comet'` (blunt head, thin tail), `'watercolor'`, cut-outs, flat shapes stretched over the splat, made to be solid with a halftone texture (set `tip.texture`, e.g. `'dots'`, with the default `textureMode: 'halftone'`; the demo does this when you pick one; see Texture below): `'circle'`, `'square'`, `'cluster'` (a few circles), `'blob'` (soft and grainy, fading out, so all halftone toward its edge). Or `'splat'` (plain Gaussians, for comparison), or `'none'`: not painted at all (in a rule, it hides the splats the rule matches) |
| `rules` | Brush rules, checked first to last; the first whose conditions hold gives the splat its brush, and `shape` is the brush for the rest. Each is `{ brush, when: [condition, …] }`: conditions joined by *and*, except that one with `or: true` starts another set that can hold instead (*and* binds tighter: `a, b, or c` = (a and b) or c). A condition is `{ on, op, value }`, where `on` is `'ratio'` (the splat's 3D elongation, longest / middle axis), `'rank'` (that elongation's 0-1 rank in the scene) or `'opacity'`, and `op` is `'>'` or `'<'`; or the splat's colour, `{ on: 'color', hue?, saturation?, brightness?, lightness?, opacity? }`, each channel a range `{ min, max, off? }` (ends included) that must hold: `hue` in degrees (0 red, 120 green, 240 blue; `{ min: 330, max: 30 }` wraps past red; greys have no hue), `saturation` and `brightness` 0-1 as on a colour picker, `lightness` how light it looks, 0-1. `off: true` keeps a rule but turns it off. Each rule has its own `tip` (below). Up to 8 rules and 16 *or* sets. `viewer.ruleShares()` gives the share of splats each rule paints. The editor uses `await viewer.ruleSharesAsync(signal)` to count large scenes in a worker. Pass an optional `AbortSignal` to cancel an outdated count. Drag a rule to reorder it; the swatch opens the searchable brush library |
| `tip` | The default brush's own settings, like Photoshop's brush panel; each rule has its own. Anything left out comes from `defaultTip`. **Shape:** `width`, `length` (multipliers on the splat's projected size, default 1); `angle` in degrees, counter-clockwise, turning each stroke from its splat's direction; `angleLock` (0-1, default 0) locks strokes to that angle on screen instead: 1 lays every stroke at it, like hatching, and in between each turns that share of the way from its splat's direction (like Photoshop's angle control, set to Direction at 0 and off at 1); `bend` (0-1, default 0.25). **Jitter:** `sizeJitter` (in octaves, default 0.35), `angleJitter` (± degrees, default 9), `colorJitter` (hue, saturation and brightness per stroke, plus unmixed-paint streaks, default 0.35). **Colour:** `sampleColor` (0-1, default 0.7: how much each stroke takes the colour the plain Gaussian render has where its splat lies, instead of the splat's own; overlapping transparent splats blend into one even colour as Gaussians, but painted one by one each shows its own colour as a blotch); `tint`, a hex colour (`'#rrggbb'`) blended in like Photoshop's Color mode (its hue and saturation, the splat's lightness), by `tintAmount` (0-1); `opacity` and `opacityGamma` (multiplier and curve, below 1 making faint splats more solid; defaults 1 and 0.8). **Paint:** `detail` (default false: every stroke is a solid shape, which stays steady while the camera moves; true adds paint texture inside strokes: bristles, dry brush, relief, watercolour blooms and rims, pencil tooth); `bristles` and `bristleDensity` (*detail*); `roughness` (ragged edges and ends); `dryness` (paint running out toward the end, *detail*); `impasto` (relief shading, *detail*); `softness` (edge feather); `wash` and `rim` (watercolour wash opacity and pooled edge, *detail*). **Texture** (like Photoshop's brush Texture, on any brush): `texture` (`'none'`, `'dots'`, `'squares'`, `'lines'`, `'charcoal'` (scanned charcoal hatching), `'noise'` (blue-noise grain), `'custom'` (an imported pattern), default `'none'`), laid in the stroke's own coordinates, its pitch `textureScale` × the stroke's width (default 0.2: bigger strokes, bigger marks), at `textureAngle` degrees (default 45) from each stroke, or from the screen with `textureFrom: 'screen'` (it runs the same way across the picture, still moving with its stroke); combined with the stroke by `textureMode`: `'halftone'` (default: solid wherever the stroke's opacity beats the texture, so marks grow with opacity and nothing is see-through; strokes too narrow for a few cells show whole or not at all, as often as their opacity), `'and'` (only on the texture's marks, which cover `textureDepth` of each cell, default 0.5), `'subtract'` (everywhere but on them) or a mode from `maskModes` such as `'multiply'` (the texture fades the stroke by `textureDepth`). The demo edits it per brush, with a dial you drag for the angle and width |
| `pencilWidth` | Most a pencil line may be thick, CSS px, before the tip's `width` and size jitter |
| `brushSizes` | Brush set in CSS px; strokes snap to the nearest size (log scale). Empty = continuous. Procedural brushes only |
| `minWidth` / `maxWidth` | Clamp on stroke width, CSS px. Splats that would be much wider fade out (near-camera floaters) |
| `thinning` | 0–1 (default 0.5). Splats smaller than the minimum stroke are randomly thinned out so they paint about 1/`thinning` × their own area instead of a full stroke each. Large scenes are mostly such splats, so this is the main speed control; 0 keeps them all |
| `minAspect` | Strokes are at least this many times longer than wide (procedural brushes only) |
| `maxLength` | Clamp on stroke length, CSS px |
| `effects` | Colour effects that come with the brush, a preset's look (see Effects below). `setBrush` applies them to the viewer rather than keeping them in the brush; switching to a preset without any clears them. The demo saves your presets with the effects on at the time |
| `volumetric` | Opacity, tint and blur by distance that come with the brush (see Volumetric below), like `effects`: `setBrush` applies it to the viewer; switching to a preset without it turns volumetric off, keeping its keypoints. The demo saves it in your presets too |

Presets (`brushPresets`): `mixed` (`defaultBrush`, the settings a new viewer starts with, plus saturation up 0.15: oil strokes; the faintest splats hidden, pencil for very long ones, watercolour with noise grain for faint ones, dry brush with charcoal grain for the longest, blots for the roundest), `impressionist` (charcoal-grained splatter strokes, one brush throughout, with saturation up 0.3 and lightness up 0.12), `splatter`, `watercolor`, `pencil` (lines for long splats, crosshatching for round ones, scratches between), `dryBrush` (dry brush with charcoal grain), `graphic` (thin upright squares; dotted blobs for the faintest splats, finely lined squares for the roundest), `hatching`.

### Fill gaps

`viewer.setFill({ gaps: 24 })` fills the bare paper the strokes leave, in gaps up to that many CSS px across, with the average of the colours around them (`gaps: 0` is off, the default; also `fill` on `SplootViewer`). Larger empty areas stay paper, the fill fading out into them along the paint's outline. It's apart from the brush: `setBrush` and presets leave it as it is, and it's for sploot mode only. How much of a pixel is gap comes from how covered the paper is round it, the paint's coverage averaged over about the gap size from the layer's mipmaps (3 × 3 samples with tent weights); the same samples give the colour, the paint's average within about that many px. About 0.2 ms at 1160×1416. `opacity` (0-1, default 1) lets the paper show through like a thin wash; `spread` (× the gap size, default 1) sets how far around the colours are averaged; `softness` (0-1) feathers the edge to bare paper; `texture` (0-1) breaks the fill up with a grainy, scumbled texture. `enclosedOnly` (default false) fills only gaps the strokes close all the way round: otherwise notches and bays along an outline (between a figure's legs, say) fill too, and with it on, paper with a way out to the open paper beyond stays paper. Open paper (farther than the gap size from paint, by a jump flood at quarter resolution) spreads through the bare paper in 12 more passes at quarter resolution, a few tenths of a ms, up to about 6 gap sizes along the way, so the far end of a longer crack still fills. `backfill` (default false) also underpaints the bare paper that isn't a gap with the plain Gaussian render (from its low-resolution copy, wherever it's at least slightly covered): it fills holes too big for `gaps` where a scan is thin, but the Gaussians' soft edges reach past the strokes, so it leaves a solid rim, 10-15 px at 2× DPR, round a subject's outline. `backgroundBlend` (CSS px, default 0: off) is background interpolation: the paper still empty after that fades from the colour of the paint beside it into the background (the paper colour or the sky) over about that many px, so the painting's edges melt into what's behind instead of stopping. (`enclosedOnly`, `backfill` and `backgroundBlend` need `gaps` above 0.) How strongly is the paint's coverage blurred over that distance (half at a long straight edge, falling to none about that far out), so the fade is smooth and a lone fleck barely glows; nothing reaches past it, by the distance to the paint from a jump flood at quarter resolution. The colour is the paint's average within about each pixel's distance from it, so it gets smoother farther out. The demo has them under Rendering (**Only enclosed gaps** is `enclosedOnly`, **Underpaint from Gaussians** is `backfill`, **Background px** is `backgroundBlend`), off until you turn them on, and keeps them when you switch presets.

`viewer.setAmbientOcclusion({ strength: 0.6 })` darkens the strokes in creases, corners and under things (`strength` 0-1, 0 is off, the default; also `ambientOcclusion` on `SplootViewer`). It's worked out from the depth of the low-resolution Gaussian render that colour sampling already draws, as volumetric obscurance: how much of a small sphere round each point lies behind the surface the render shows (half on a flat surface, more in a crease), so it needs no normals, which splat depth makes noisy. `radius` (default 0.1) is the sphere's size as a share of the camera's distance to what it orbits. Each stroke takes it at its splat's centre and darkens its own colour, so it stays in the painting's style; about 0.15 ms at 1418×1536. Photographed scenes already have their real shadowing in their colours, so this deepens it rather than adding light that wasn't there. With colour sampling and occlusion both off, it turns on the Gaussian render (about 3 ms on a 1M-splat scene). The demo has it as **Crease shading** under Rendering: a checkbox, with its strength and radius.

`viewer.setVolumetric({ enabled: true, keys })` sets splats' opacity and tint by their distance from the camera, with keypoints like a gradient's stops: fade out what's right in front of the lens, or tint the far distance toward a haze. The gradient runs from the camera out to `range` (default 4.45), a multiple of the camera's distance to what it orbits, measured along the view direction, so it keeps its place in the picture as you zoom; changing `range` stretches the whole gradient. Each keypoint has a `position` along it (0-1), an `opacity` multiplying each splat's own, and a `tint` (`{ color, amount }`, mixing the splat's colour toward it). Each can also have a `blur` (0-1, 1 is a 24 CSS px radius). Any of the three can be `null`, off: splats there keep their own opacity or colour, or stay sharp. Values blend between keypoints (`blend`: `'smooth'`, `'linear'` or `'step'`) and stay at the first and last one's beyond them. It's baked into a 256-sample lookup texture that the Gaussian render and the strokes both read by each splat's depth, so the colour sampling, occlusion and underpaint follow it; opacity and tint cost nothing measurable, and splats it fades out entirely are skipped. Blur is drawn stroke by stroke, not over the finished picture, so near things blur over what's behind them: each stroke is drawn as if blurred by its splat's amount (its quad grown by it, its outline box-blurred, scanned brushes read from a coarser mip, bristles and texture faded out), and strokes far smaller than their blur become a soft patch of their paint. Each stroke's blur is jittered (0.35× to 1.65×, and moved by about half of it), so neighbours' soft edges don't line up into even bars along a shape. A blurred stroke covers far more pixels, so only a share of them is drawn (always the same ones), each stronger, keeping about four overlapping anywhere: about 5-8 ms a frame on a 1M-splat scene at 1418×1536. The Gaussian render doesn't blur. The demo has it as a **Volumetric** section: a gradient bar (click to add a keypoint, drag one along to move it, off the bar to remove it), the selected keypoint's opacity, tint and blur, each on or off for that keypoint, and the range and blend.

### Layers (meshes among the splats)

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

#### WebGPU layers and shadows

A WebGPU layer implements `centers()` and one or more of the hooks below. A layer with only splats can return `[]` for its centres. Implement the corresponding WebGL2 hooks too if you want to support both backends. Code using `ctx.gl` runs only on WebGL2.

| WebGPU hook | WebGL2 hook | When it runs |
| --- | --- | --- |
| `splatsWebGPU(ctx)` | `splats(ctx)` | Once before drawing, to supply packed splats for GPU sorting and projection |
| `drawDepthWebGPU(count, ctx)` | `drawDepth(count, ctx)` | Optional single depth draw for the first `count` parts |
| `drawWebGPU(part, ctx)` | `draw(part, ctx)` | Once per part for colour and, without a batched depth draw, for depth |
| `overWebGPU(ctx)` | `over(ctx)` | Once at the nearest part, in front of its strokes |

For triangle draws, use `ctx.depthStencil` and `ctx.targets` in the pipeline descriptor, cache the pipelines per device, pass and `ctx.frontToBack`, and record draws on `ctx.encoder`. Leave the pass open. See [WebGPULayerDrawContext](src/layers.ts) for clip coordinates.

For splats, return `{ texture, count }` or `null`. Supply a layer-owned `rgba32uint` texture with `GPUTextureUsage.TEXTURE_BINDING` and the layout returned by `packSplats`. Use the frame's command encoder to generate or copy the texture before the sort. The viewer submits the commands and the layer retains ownership of its texture.

For `viewer.castShadow.map`, pass a single-sample 2D `GPUTexture` with `GPUTextureUsage.TEXTURE_BINDING`. It can be a depth attachment or contain depth in the red channel of `r8unorm`, `r16float`, `r32float`, `rgba8unorm` or `rgba16float`. The default matrix for external WebGPU maps uses a 0–1 depth range and top-down rows. Set `clipSpace: 'webgl'` for a −1 to 1 projection and bottom-up rows. A supplied map takes precedence over the built-in character shadow.

#### WebGL2 layers

Anything with `centers()` (x y z per part) and `draw(part, ctx)` is a layer: the renderer binds the target and sets the viewport, blending, depth test and colour mask, and `draw` binds its own program and vertex array and draws with `ctx.view` and `ctx.proj` (skinned meshes, say). Its fragment shader writes premultiplied colour. At 1528×1536 with 1.2M splats, the test figure (10 parts) took 0.12 ms to draw, 100 parts 0.28 ms and a 160k-triangle mesh 0.18 ms, and the strokes pass got no slower (a little faster: what a part covers hides the strokes behind it). The real cost of something moving is that the picture is redrawn every frame instead of only when the camera moves. [monet](monet/)'s character is a layer of its own: a skinned low-poly mesh split into a part per bone.

### Lower-level pieces

`StrokeRenderer` (WebGL2 draw), `DepthSorter` (worker sort), `GpuSorter` (GPU sort), `OrbitControls`, `packSplats`, and the parsers `parsePly` / `parseSplat` / `parseSpz` (async) / `parseSplatBuffer` (any of them, by content) / `loadSplatUrl` are all exported, so you can embed the stroke renderer in your own render loop.

## Effects

Colour effects for the finished picture, in sploot mode only (splat mode shows the plain Gaussians as they are), as an ordered stack like After Effects' Effect Controls: each effect works on the result of the ones above it, any effect can appear more than once, and `enabled: false` switches one off without losing its settings.

```ts
import { effect } from 'sploot';

viewer.setEffects('warm film');   // presets: none, warm film, faded, cool night, noir, vivid, sepia
viewer.setEffects([
  effect('exposure', { exposure: 0.2 }),
  effect('curves', { rgb: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]], b: [[0, 0.08], [1, 0.95]] }),
  effect('colorBalance', { shadows: { yellowBlue: 0.2 }, highlights: { cyanRed: 0.15 } }),
  effect('hueSaturation', { ranges: { greens: { hue: -15, saturation: 0.3 } } }),
  { ...effect('vibrance', { vibrance: 0.4 }), enabled: false },
]);
viewer.setEffects(null);          // none
viewer.effects;                   // the current stack
```

| Type | Settings |
| --- | --- |
| `exposure` | `exposure` (stops), `gamma` |
| `brightnessContrast` | `brightness`, `contrast` |
| `whiteBalance` | `temperature`, `tint` |
| `vibrance` | `vibrance`, `saturation` |
| `levels` | `inBlack`, `inWhite`, `gamma`, `outBlack`, `outWhite` |
| `curves` | `rgb`, `r`, `g`, `b`: points through a monotone cubic spline |
| `colorBalance` | `shadows`, `midtones`, `highlights` (`cyanRed`, `magentaGreen`, `yellowBlue`), `preserveLuminosity` |
| `hueSaturation` | `ranges`: `master`, `reds` … `magentas`, each `hue`, `saturation`, `lightness` |
| `tint` | `black`, `white` (hex), `amount` |
| `posterize` | `levels` per channel (2-32) |

`effect(type, settings)` fills in the defaults; `defaultEffect(type)` and `effectTypes` (with display names) are exported too. However many effects are on, the stack is baked into one 33³ 3D lookup table applied in the final full-screen pass, so the frame cost stays the same. In the demo's Effects panel, add effects from the searchable **+ Add effect** menu or replace them all with a ready-made stack from the **Preset…** menu (searchable too, each listing its effects), drag a card's grip to reorder, click **fx** to switch one off, and use the curves editor (click to add a point, drag it off the graph or double-click to remove it).

## Cleanup

`viewer.load()` runs a load-time cleanup (in a worker, ~0.35 s for 1M splats). It needs only the splats:

- drops near-invisible splats,
- splits off the far background shell,
- finds faint sky-coloured "bleed" splats on silhouettes,
- removes floaters, by one of several methods (`floaterMethod`): `components` (default; small pieces floating free of the main body), `local` (see-through splats in a neighbourhood far less dense than the splats around them, below `floaterDensity` of it, 5% by default: haze over the ground), `combined` (both), `support` (splat-transform's `--filter-floaters`), `statistical` and `radius` (the classic point-cloud outlier filters),
- draws the background and bleed in a back layer, so foreground strokes always paint over the sky; seen from outside, the near side of the sky dome is cut away.

```ts
await viewer.load(url, { cleanup: { bleed: 0.7, floaters: 'remove', floaterMethod: 'combined' } });  // or cleanup: false
await viewer.setCleanup(false);   // re-run or disable on the loaded scene
viewer.cleanupStats;              // what it did
```

See [docs/cleanup.md](docs/cleanup.md) for how it works, how the floater methods compare on the sample scenes, and a survey of other cleanup methods. In the demo, **Cleanup & simplify → Find by** picks the floater method, with the chosen method's strictness setting (two for `combined`).

## Simplify (merge similar splats)

`simplify` merges nearby splats of similar colour into fewer, bigger ones, so the painting uses fewer, bolder strokes. It runs after cleanup, in a worker, in about 0.5 s for the train scan:

- At 0.5 it turns 815k splats into 255k and the lettering still reads.
- At 0.85 it leaves about 50k splats, for a loose, blocky study.

```ts
await viewer.load(url, { simplify: 0.5 });
await viewer.setSimplify({ amount: 0.8, colorTolerance: 0.25 });  // 0 turns it off
await viewer.setSimplify({ amount: 0, smoothColor: 0.6, smoothTolerance: 0.3 });  // smooth colour only
```

`smoothColor` (0-1, default 0) evens out colour without removing any splats: each splat takes the average colour of the splats around it whose colour is within `smoothTolerance` (default: `colorTolerance`, merging's) of its own, closer ones counting more, so similar areas flatten into one colour while edges between different colours stay sharp. While it's on, each brush's colour jitter is keyed on the splat's (smoothed) colour instead of being random per stroke, so a smoothed patch shifts as one and different patches still vary. Its neighbourhood grows like `amount`'s. With both on, colours are smoothed first, then merged. In the demo they're under **Cleanup & simplify → Simplify**: the **Merge splats** and **Smooth colour** checkboxes, each with its own **Amount** and **Colour tolerance** (`colorTolerance` and `smoothTolerance`), each with a **?** that says what it does.

How it works:
- **Grid:** splats are bucketed into a 3D grid whose cells double in size with each doubling of distance beyond the median radius.
- **Grouping:** inside each cell, splats are grouped by colour and by the brush they will get. Brushes are picked by how a splat's elongation ranks in the scene, so only splats in the same tenth of that ranking merge, and watercolour splotches never merge into pencil lines. Elongated splats also only merge with others pointing the same way, so railings and wires stay thin.
- **Merging:** each group is merged by moment matching: weighted mean position and colour, a covariance that covers the members and the gaps between them, and opacity that keeps the total amount of paint. The merged splat keeps its members' elongation rank (`SplatData.elongationRank`), so it is painted with their brush.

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

## Supported formats

`viewer.load` decodes PLY, SPLAT and SPZ inputs of at least 1 MiB in a worker. Starting another load or aborting the supplied `signal` stops that worker. You can reuse an `ArrayBuffer` you pass in. A failed import leaves the current scene in place.

For a streamed SOG, `lod` accepts either a level number or a function that receives the level counts, the suggested level and the environment's splat count (zero if skipped). The counts and `maxSplats` refer to the level alone. The suggestion reserves room for the environment within the GPU limit. The picker uses this to show the available levels without a second manifest request. The `onProgress(loaded, total)` callback reports bytes across all texture downloads, with `total` set to zero while the size is unknown.

- **PLY**: binary PLY as written by the reference 3D Gaussian Splatting trainer (`x y z f_dc_* opacity scale_* rot_*`). Higher-order SH is ignored; strokes use the base colour. Plain coloured point clouds also load, as small round splats.
- **.splat**: the 32-byte-per-splat format from antimatter15/splat, and Polycam's, which puts a 64-byte header (`splat`, a version, the count and the bounds) before the same rows.
- **.spz** (Niantic; Scaniverse, StorySplat and others): versions 1–3 (gzip) and 4 (a zstd stream per attribute). SPZ is stored right-up-back, so it's turned to right-down-front like a `.ply`, and loads Y-down; an `SPZ_ADOBE_coordinate_system` extension naming another frame is followed. Higher-order SH is ignored.
- **SOG** (PlayCanvas / SuperSplat, as written by splat-transform): a `meta.json` URL, or a streamed scene's `lod-meta.json`, of which one level of detail is loaded (`lod`, or by default the finest with at most `maxSplats`, 1.5M), plus its environment if it has one. Higher-order SH is ignored.
- **Skies**: Radiance `.hdr` (RGBE) and any image the browser decodes, as equirectangular panoramas (`setSky`).

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Demo with hot reload |
| `npm run build` | Library → `dist/sploot.js` + type declarations |
| `npm run build:demo` | Static demo → `demo-dist/` (relative paths, ready for GitHub Pages or Vercel) |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run test:scenes` | Check cancellation, failed imports, skies and level switching in Sploot and Monet with Chromium |
| `npm run test:camera` | Check keyboard, touch, mouse look and the chase camera in Firefox. Add `-- --chromium` to run in Chromium |
| `npm run test:performance` | Build the library and check rendering and scene processing in Chromium |
| `npm run test:brushes` | Run the browser and WebGL tests. Install Chromium once with `npx playwright install chromium` |
| `node scripts/bake-brushes.mjs <increased_opacity dir>` | Rebuild `src/brushes/long.png`, `round.png` and `layout.json` (the scanned-brush texture strips) from the scans' `grunge_brushes/increased_opacity` folder; see the script for the source and picks. It rewrites `layout.json` without the pencil entry, so run `bake-pencils.mjs` after it. Needs ffmpeg |
| `node scripts/bake-textures.mjs <DP106881.jpg> <LDR_LLL1_0.png>` | Rebuild `src/brushes/charcoal.png` and `noise.png` (the charcoal and noise textures: tileable, evenly spread threshold maps) from the charcoal drawing and the blue-noise file; see the script for the sources. Needs ffmpeg |
| `node scripts/bake-pencils.mjs <sheet.jpg> [--sheet out.png]` | Rebuild `src/brushes/pencil.png` (the pencil marks) and its entry in `layout.json` from the source sheet; see the script. Needs ffmpeg |

### Deploying the demo to Vercel

`vercel.json` builds the demo (`npm run build:demo`) and serves `demo-dist/`, so importing the repository into Vercel (or running `vercel` here) needs no settings. The same build puts [monet](monet/) beside it, at `/monet/` (linked from the demo's About), without what monet's `.gitignore` leaves out of the repository. The game builds alongside it at `/soar/`. Scenes and skies load from their own hosts at run time; the site itself is static.

## Credits

The scanned brushes are from [~100 grunge brushstrokes and splatters](https://opengameart.org/content/100-grunge-brushstrokes-and-splatters-set) by Dino0040 (CC0).

The charcoal texture is cut from Léon-Augustin Lhermitte's charcoal drawing [The Cider Jug](https://www.metmuseum.org/art/collection/search/364390) (The Metropolitan Museum of Art, Open Access, CC0). The noise texture is blue noise from Christoph Peters' [Free blue noise textures](https://momentsingraphics.de/BlueNoise.html) (CC0).

The 20 example skies are CC0 HDRIs from [Poly Haven](https://polyhaven.com/hdris), mostly its pure-sky ones (Kloofendal, Qwantani, Kloppenheim, Sunflowers, Belfast Sunset and others, plus Venice Sunset and Kiara 1 Dawn), loaded from Poly Haven's CDN.

The pencil marks are from [Hand drawn grunge pencil strikethrough lines, charcoal underlines, scribble and strokes](https://www.magnific.com/free-vector/hand-drawn-grunge-pencil-strikethrough-lines-charcoal-underlines-scribble-strokes_197876285.htm) by redgreystock on Magnific (free licence, with attribution).

### Performance checks

From the repository root, run `npm run test:performance` to exercise the built library in Chromium.
Use `npm run test:performance -- --benchmark` for hardware Chrome timings on a seeded 1.2 million splat scene
and a 480,000 splat scene with distance detail. Compare runs on the same machine at the same display size.
The browser checks verify camera fitting, frame pacing, coverage while switching detail, screenshots
after a camera roll, streamed download progress, worker output and WebGL context recovery.
The benchmark starts after generating the fixture. A zero for `longestTaskMs` means Chrome reported
no long tasks during the measurement.

`splatBudgetBytes` limits the viewer's resident splat and sort textures. It defaults to 256 MiB on
coarse-pointer or low-memory devices and 768 MiB elsewhere. The limit also respects maximum texture size.
Check `viewer.gpuMaxSplats` before selecting an explicit SOG level. Screen targets, the sky and CPU copies
are additional costs. Custom layers that own GL resources can implement `contextLost()` and recreate
their buffers on the next draw.
