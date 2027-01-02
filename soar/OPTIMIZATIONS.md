# Optimizations in Soar

Each optimization below can be switched off on its own, so a slowdown or a
visual change can be traced to one of them. The off position runs the code
as it was before the optimization.

Switching them:

- **Panel:** Debug → Optimizations, one toggle each. The choice persists in
  `localStorage['soar.optimizations']`.
- **URL:** `?opt=cloudNoiseCache:0,mossTable:1` overrides the saved choice
  for that page load.
- **Console:** `soar.optimizations.set('cloudNoiseCache', false)`. `list()`
  returns every switch and its state.

The registry is in [src/optimizations.ts](src/optimizations.ts). A switch
marked `shader: true` there becomes a WGSL override constant, so changing it
builds new pipelines.

## Switches

The figures below were measured on an Apple M5 Pro. The machine was shared
with other work, and its speed varied by 2 to 4 times between page loads. So
every comparison here alternates the switch inside one page, and each one
includes a pixel diff taken at a frozen time.

**With every switch on, compared to every switch off, flying at 1920×1080
on Medium:**

| | Off | On |
|---|---|---|
| GPU frame, p50 | 92 ms | 23 ms |
| World pass | 68 ms | 2.5 ms |
| Cloud repaint | 20.5 ms | 14 ms |

On High, at held views at 1080p:

| | Off | On |
|---|---|---|
| World pass | 76–77 ms | 10 ms |
| Cloud repaint, repainting every frame, `cloudIndexOrder` and `cloudNoiseCache` only | 8–12 ms | 6 ms |

The same flight path, drawn with every switch on and with every switch off,
shows the same frame-to-frame changes at every 16 px tile. So no switch adds
a pop or a flicker in motion.

| Switch | What it does | Gain | Picture |
|---|---|---|---|
| `mossTable` | Reads the three moss projections from a constant table. The WGSL `switch` that returned a matrix made the whole wall shader 3 to 4 times slower on Apple GPUs, whether a wall had moss or not. | World pass 35–49% faster at every view tested. Spawn went from 17 to 8.6 ms at 960×540. | Identical |
| `shaderClasses` | Compiles mesh shading once per material class (wall, figure, plant, plain), so each pipeline keeps only its own branch. Whales, and materials that fall in more than one class, keep the general shader. The class pipelines compile in the background, and the general pipeline draws until each is ready. | World pass 12–33% faster at 1080p, on top of `mossTable`. Before the moss fix it was 23–49%. | Identical. Below 1% of pixels differ, none by more than 12 of 255 levels. |
| `lightFieldFrozen` | Bounce-light tree: keeps the boxes and inverse transforms of buildings, which never move, and recomputes only the streamed props. | With the throttle below: flight CPU p95 21 → 18 ms, worst frame 32 → 24 ms. | Identical |
| `lightFieldThrottle` | Rebuilds the bounce-light tree at most 4 times a second while props stream in. Before, it rebuilt up to 29 times in 240 frames, at about 12 ms each. | Counted in the row above. | Bounce light from props that just streamed in can arrive up to 250 ms later. No difference was seen in motion. |
| `directReads` | When animated meshes are repacked, copies plain attributes straight from their arrays instead of calling an accessor per value. | Geometry repack median 1.9 → 1.7 ms a frame under load. | Identical |
| `cloudIndexOrder` | Draws each cloud puff mesh's triangles in vertex-cache order ([engine/vertexCache.ts](engine/vertexCache.ts)). They are the same triangles with the same winding. The cache simulation goes from 0.8–0.9 to about 0.63 shaded vertices per triangle. | Cloud repaint 7–11% faster | Identical (0.001% of pixels) |
| `soldierCasters` | Walks the scene once a frame for the meshes that cast soldier shadows, and reuses that list for all three soldier cascades. Before, each cascade walked the whole scene. | Soldier cascade CPU 0.2 → 0.1 ms a frame on a quiet machine | Identical |
| `cloudNoiseCache` | Keeps the two noise samples that shape each listed puff in slots, the way WebGL's `PuffNoise` already did. WebGPU used to sample the noise volume for every tap of every vertex, which is up to 14 taps on a curved puff, on every repaint. New slots are filled by a small compute pass, about 0.1 ms. | Cloud repaint 21–31% faster at a held view. Flight GPU p50 10–12% lower. | Identical |

Two changes are always on, because they only change when work happens:

- Class pipelines compile with `createRenderPipelineAsync`.
- Each cloud pipeline variant is built the first time it is drawn, not at
  startup.

## Soar2 atmosphere

`skipHiddenScenery` skips the distant deck, skyline and background mist where
cloud opacity reaches 99.5% and the pixel has zero solid coverage. Even one
covered MSAA sample keeps the original threshold of 100%. Mist still colours
the horizon when a visible cloud needs it. This leaves the cloud geometry,
brushwork and resolution unchanged. Use `?opt=skipHiddenScenery:0` to
restore the 100% threshold everywhere.

Before the mesh and mist changes, two 90-frame flights per setting at native
High (3024 × 1964) on an M5 Pro in Low Power Mode averaged 7.66 FPS off and
9.20 FPS on. The mean absolute change over 18 matched flight views was 0.031
RGB levels per channel out of 255.

With the mesh on AC power, extending the cutoff to background mist raised
native High from 19.45 to 20.35 FPS in a matched replay of two 90-frame
flights per setting. Across nine flight views, the mean absolute change was
0.002 RGB levels per channel out of 255. Small differences are possible near
cloud edges.

## Soar2 native resolution

These switches aim at 60 FPS at native High with the same picture. They were
built without a Mac. **Gains below are software renderer times (SwiftShader),
so read them as less shader work, not as FPS.** SwiftShader doesn't show
tile memory traffic, which is what `singleSampleEffects` and `freshTargets`
save. With every switch on, a whole frame at 1512×982 took 15–32% less time in
five views. Close to walls the walls themselves take two thirds of the frame,
and nothing here makes near walls cheaper. Measure on your machine with `npm run benchmark --prefix soar2`, and
add `-- --passes` to rank the passes or `-- --each` to time each switch.

| Switch | What it does | Gain | Picture |
| --- | --- | --- | --- |
| `cloudSparseRays` | Marches every fourth cloud ray each way, then every second, and fills in the rest where the cloud is smooth. Rays that are still needed are packed together, because scattered ones shade whole 2×2 blocks. Silhouettes, folds and shadow edges keep a ray per pixel. | Cloud march 34–35% less. On a Mac the packing adds about 30 small passes of unknown cost. | 0.01–0.06% |
| `cloudMeshCulling` | Draws only the kilometre blocks of cloud surface within the sides of the view. Blocks past the draw distance stay, because the march needs the far side of each bank. | 3.9 M → 0.9 M triangles per peel close to walls | Same surface |
| `wallRanges`, `wallOrder` | A short program for the skyline, and near walls first. | World pass about 13% less at skyline, 17% with the sun behind and 5% at side, with overlapping runs | ≤0.011% |
| `idleCity` | Takes buildings out of view out of the scene every pass walks through. | Script per frame 23.5 → 18.3 ms on a slow core | Same |
| `airTable`, `skyRays`, `airVolume` | Physical air, open sky and lit haze from coarse grids, read at each pixel's own distance. | Atmosphere about 28% less at spawn | 0.015–0.063% |
| `sunVolume` | Stores the sun through low clouds. Walls, contact light, wisps and shafts read it once instead of walking six steps. | Shafts about 50% less at spawn | 0.1–0.2 of full light can differ at cloud shadow edges 60–200 m up |
| `singleSampleEffects`, `freshTargets` | Air, wisps and rain at one sample per pixel. Targets are cleared before they are covered. Depth and colour that nothing reads are dropped instead of stored. | Not visible in software | ≤0.02% |
| `tightWisps` | Trims updraft ribbons to their strokes. | Wisps 39–61% less | At the noise |
| `leanKuwahara`, `foldedSmaa`, `strokesTogether` | Fewer samples in the paint filter, edge smoothing in the paint pass, both stroke sizes in one visit. | Three fewer full-screen passes | 0.01–0.06% together |

The picture column is the mean absolute difference per pixel in still views.

Tried and dropped:

- **Skyline shader from 150 m instead of 465 m.** Moss and stains vanished from a close tower.
- **Ambient shade at half resolution.** Specks that might flicker in flight, and little to gain.
- **Fewer density samples per cloud ray.** Visible bands and broken folds.
- **Fewer samples in the cloud brushwork.** Slightly more flicker in flight for a pass that is 2–4% of the frame.
- **Baked wide cloud lighting.** Softened the folds.
- **Cloud swirls at every second sample.** Moved a near cloud edge, for 10–15% of the march.
- **Dense cloud in the depth buffer before the city.** World pass 29% less inside clouds, but 4–7% more in three other views.

A low mean can hide a fault. That last one first drew dashed lines through
bright cloud at a mean of 0.008%. Count new one-pixel lines and look at a
full-size crop as well.

## Soar2 wall depth pass

`wallPrepass` draws the depth of the two near wall LODs at the start of the
world pass. Hidden walls then skip the concrete shader. Storeys that are dissolving
are left out, and so is anything from 140 m across the frame, where the paint
frays the outline. The concrete shader can discard there. Beside a wall at
800 × 450, each covered pixel was shaded about twice.

The depth has to share the world's render pass. It was a pass of its own at
first, and ended by storing and resolving all four samples, which the world then
loaded back: about 695 MB a frame at 3024 × 1964 for nothing, counted from the
sizes of the attachments.

The wall and its depth come from two programs. `invariant gl_Position` asks for
the same bits from both, but a compiler that falls short would leave holes where
a wall lands behind its own depth. So the depth is laid 0.4% and one pixel of
slope further away. Walls closer together than that are no longer rejected.

There was no GPU on the test machine. These are medians from Chrome's software
renderer at 800 × 450, alternating the switch inside one page beside a tower:

| | Off | On |
|---|---|---|
| World pass, High | 1404 ms | 980 ms |
| World pass, Medium | 734 ms | 564 ms |
| Whole frame, High | 3477 ms | 3030 ms |
| Whole frame, Medium | 1902 ms | 1724 ms |

Expect a different gain on a real GPU, and measure it there. In two views at
most 9 of 1.4 million channel values changed by more than 2 levels, against
12 between two unchanged frames.

## Soar2 scene size

`sceneScale` draws the world, contact light, clouds, air and wisps at 0.6 of
the canvas each way, which is 36% of the pixels. An edge-directed upscale
then fills the canvas, and the strokes and the paint filter run over that at
full size. Four samples per scene pixel still resolve the silhouettes, and
the upscale follows that coverage. It needs no motion vectors, jitter or
history of its own, so nothing new can ghost.

Three things keep the look of a full-size scene:

- Materials measure texture detail in canvas pixels (`sceneDetail.ts`).
  Otherwise plaster, moss and cloth lose a level of paint.
- Bevels, rim strokes, cloud washes, haze blur and building lines scale
  their reach in pixels with the scene.
- A small pass rounds the steps that contact light leaves in hair and along
  ledges, before they are enlarged.

The scene never falls below one pixel per page pixel, so the switch does
nothing on a 1× display. Players can turn it off with **Settings →
Lower-resolution scene**. Try other sizes with `?scene=0.5` or `?scene=0.75`.

Software renderer, one page per view at 3024 × 1964, High. CPU seconds per
frame, then the mean absolute difference from the full-size scene:

| View | Full size | 0.75 | 0.6 | 0.5 |
|---|---|---|---|---|
| spawn | 19.5–22.0 s | 14.4 s, 0.39% | 11.3 s, 0.46% | 7.9 s, 0.62% |
| figure | 18.4–22.8 s | 14.3 s, 0.28% | 11.6 s, 0.30% | 7.8 s, 0.38% |
| skyline | 15.9 s | – | 9.8 s, 0.19% | 7.4 s, 0.24% |
| wall | 25.9 s | 17.6 s, 0.35% | 11.6 s, 0.45% | 12.9 s, 0.54% |

The 0.75 column, spawn at 0.5 and the wall row were measured before the
bevels followed the scene size. The machine was shared, so single times can
be off by a fifth.

In a 35 m/s flight the difference between neighbouring frames that isn't
steady motion fell from 0.29% at full size to 0.26% at 0.6. There is no Mac
timing yet.

Laying the strokes at the scene's size too changed the mean by only 0.02–0.03%.
It would leave just the upscale and the paint filter at full size, with
softer bristles. It is not switched on. Try it with `?strokes=scene`.

## Soar2 short paint chain

`shortPaint` changes what the steps after the tone curve cost in memory traffic.
It applies while the scene is drawn smaller than the canvas.

- The upscale and both stroke sizes share one visit to the canvas. The marks are
  worked out from the small picture first.
- Colours take 32 bits a pixel, not 64: sRGB where strokes blend, and square
  roots in ten bits for the painting that later frames build on.
- The resolve target is dropped before the resolve instead of loaded.
- Flat areas skip the wider taps of the upscale and the paint filter.
- The canvas is opaque, so the page needn't blend it. This part needs a reload.

Counted from the sizes and formats of the targets, one native High frame loads
and stores about 370 MB instead of 557 MB, or 498 MB instead of 685 MB with what
the resolves read back. **There is no Mac timing.** In the software renderer a frame takes
3–5% longer, mostly because it converts the smaller formats in code: passes with
the same shader took 30–45% longer. GPUs convert them in hardware.

The picture changes by 0.05–0.09% in three views at 1512 × 984. With the eye
moving and turning, the difference between the two changes by 0.07% from frame
to frame, which is less than one step of an 8-bit colour.

## Soar2 short pipeline

`simplePicture` replaces the cloud, atmosphere and grading passes with fewer
steps, in the manner of Unity's HDRP (`soar2/engine/simple/`):

1. One cloud march at half the scene size. Empty space is skipped with a table of
   distances to the nearest cloud, so the cloud surface mesh is not drawn.
2. One small volume of lit air: shafts, painted haze and physical air for
   every ray and distance.
3. The far deck and the wisps at half the scene size.
4. One pass that lays contact light, air, clouds, sky and the tone curve over
   the world.

The cloud brush is the code from `cloudBody.ts`, run in step 4 at each pixel, so
its marks don't follow the size of the march. The strokes and the paint filter
after it are unchanged. Looks with a moon or a separate palette by direction
still use the older passes.

The pass in step 4 uses all 16 textures that WebGL guarantees. Before anything
in `ContactLight` or the composite reads another one, free a slot. The blurred
cloud field that returns light to walls sits in spare channels of `SunVolume`
for this reason.

Three things keep it steady as the view turns and moves. Check them again after
a change here, with a moving eye and not only a turning one:

- Shafts use a 256 × 168 grid, twice as fine each way as the haze. At 128 × 84 a
  shaft's edge breaks into beads that crawl along it. These grids cover the
  screen at any resolution, so a small test window hides the fault.
- The march looks for the surface of banks within about 1 km in half steps.
  Longer ones leave dark smudges in shaded mist that jump from frame to frame.
  This takes up to 30% more time in the march inside clouds and none in open sky.
- The city shadow maps are bound again after the world pass, which can move them.

Near a cloud the march steps by its distance in the puff field. The fixed short
steps used there before ran out of budget, and far banks went missing.

`hiddenClouds` draws the nearby walls by distance before the march
(`WallCover`), and rays that end at one skip the clouds behind it. The march
can't move after the world instead: the world pass reads this frame's clouds to
clear the walls buried in them, while it still has four samples of each.

The timings below are from before these changes.

Software renderer, 756 × 492, High, medians of three alternating runs in ms per
frame. "Small" has `sceneScale` on. The machine was shared, so single runs varied
by up to a third. There is no Mac timing yet.

| View | Old, full | New, full | Old, small | New, small | Less in all |
|---|---|---|---|---|---|
| spawn | 2668 | 2289 | 1199 | 1032 | 61% |
| skyline | 1815 | 1292 | 1048 | 774 | 57% |
| inclouds | 2224 | 1999 | 1334 | 1045 | 53% |
| wall | 2756 | 2515 | 1476 | 1235 | 55% |

Inside clouds the gain depends on the run. Five more alternating runs with both
switches gave 2220 → 1363 ms, 39% less.

With both switches on, four views at this size differ from `main` by 0.63–1.10%
(spawn is the 1.10%).

With everything else equal, the picture differs from the older passes by
0.09–0.56% in five still views and 0.42–0.45% at three frozen moments in flight.
At 3024 × 1964 it is 0.64% at the skyline and 0.61% inside clouds. Repeated frames
differ by about 0.02%.

## Candidates not done yet

The estimates are for 1080p flight on Medium, where the GPU sets the frame
rate. The cloud repaint takes about 11–14 ms, the cloud composite about
5.5 ms and everything else about 5 ms. CPU is about 5 ms a frame on an
unloaded machine.

| Candidate | Estimate | Risk |
|---|---|---|
| **Skip cloud compositing in tiles with no cloud**, like WebGL's 8 px edge bounds. Skipping the edge paint and the outline at every pixel with no cloud saved only 0.3–0.7 ms. That is the most a tile mask could save, and even that rough version changed a few pixels. | ≤0.5 ms at 1080p, more at high pixel ratios | Low if the mask is conservative. Not worth it at 1080p. |
| **One lighting value per puff for the two coarsest meshes**, puffs 2.5–25 px across. They hold about half of all cloud vertices, and per-vertex lighting is about 40% of the cloud repaint. | 2–3 ms | Changes the look of distant clouds, so it needs an art review. |
| **Reuse the cloud repaint for small camera moves**, by reprojecting it. | Up to the whole repaint | High. Clouds could swim or lag behind the city. |
| **Cloud repaint at 2× instead of 4× MSAA while moving** | 2–4 ms | Visible: rims go rougher. Better offered as a quality setting. |
| **Cache the city shadow cascade traversal.** The cascade 0 collect is 2.2 ms a call, though it reruns only when the shadow needs an update. `soldierCasters` already does this for the soldier cascades. | ~1 ms CPU under load | Low |
| **Cache each draw's pipeline key** in `SceneDraw.draw`, which builds strings per item every frame. | 0.5–1 ms CPU | Low |
| **Repack only the changed range** of the city's instance streams. There were 22 repacks a frame, 1.3 ms under load, but only 0.6 ms on a quiet machine. | ≤0.5 ms CPU | Low |
| **Skin the cape on the GPU** instead of repacking its vertices every frame. | ~1.2 ms CPU | Medium |
| **Stage texture uploads before they are needed.** `copyExternalImageToTexture` runs mid-flight. | Removes hitches | It may also be a source of pop-in, which needs checking. |
| **Make `placeBalls` incremental**, re-sorting banks only when the camera moves far. It is about 10% of active CPU time. | ~0.5 ms CPU | Low |

Tried, with no gain:

- discarding cloud fragments with zero coverage;
- skipping lighting on cloud vertices that face away from the camera;
- repacking only the fades of a storey stream when nothing else changed.
  Repacks stayed at about 0.6 ms a frame either way;
- in the wall shader: loop unrolling, passing structs by value, explicit
  sampling and shelter reads.

## How to measure

- Compare inside one page, switching back and forth. Absolute times on a
  shared machine are not comparable across page loads.
- Use GPU timestamp queries per pass. Apple overlaps passes, so count each
  pass's end time past the previous end.
- Take each pixel diff at a frozen time (`soar.timeScale = 0`), and compare
  it with two runs of the same setting.
- Toggling a shader switch rebuilds pipelines, and the frames right after
  can take seconds. So warm each setting up before timing it. On a fresh
  page, the first flight across the city peaked at 72–164 ms a frame with
  the defaults.
- For pop-in, fly a scripted path. Compare the worst 16 px tile change frame
  to frame, with the switch on and with it off.
- Check that the faster picture still looks painted, using the sheets in
  [Review a change](RENDERING.md#review-a-change). Smoother clouds, harder
  rims, missing washes or strokes that swim make it a quality setting.

## Soar2 traced shade

These two switches improve the picture and cost time. Turn them off to compare.

| Switch | What it does | Without it |
| --- | --- | --- |
| `tracedSky` | Finds open sky and one sunlight bounce in a distance field of the nearby towers. | Depth buffer samples, which miss walls outside the view |
| `softSun` | Widens near sun shadows with distance from the caster, on High and Ultra. | One fixed width |

There was no GPU on the test machine. In Chrome's software renderer a whole
frame took 2814 ms with both on and 2673 ms with both off, about 5% more, in
one view. That was before the widest penumbra went from 0.9 to 1.5 metres,
which keeps the number of samples. A grid takes about 0.4 s to build in a
worker. Measure GPU time with `npm run benchmark --prefix soar2`.

Two more switches cut the texture reads of these shadows and of the walls.
`shadowExits` is on and gives the same pixels. `nearRelief` changes the look in
motion, so it is off until someone has judged it on screen.

| Switch | What it does | Reads per near wall pixel | Software world pass |
| --- | --- | --- | --- |
| `shadowExits` | Skips Fey's map outside the box that her bones, shawl and bow cover in it. Measures the width of a sun shadow with the taps that were shaded, and stops once the narrowest filter is certain. | 100 to 62 at the start, 37 to 34 by a wall | 7% and 2% less |
| `nearRelief` | Traces the depth of moss and concrete in full within 3 m and eases it out by 7 m. | 34 to 28 within 21 m of a wall | 3% and 11% less on top |

The world pass had no changed value in 36 poses: standing, running, jumping,
aiming and flying, under two skies. Distant views gain nothing.

## Soar2 cloud mesh

Desktop High and Ultra use the blended mesh. Use `?performance=high&clouds=march`
to return to the regular march. Both use the same resolution,
brush passes and scenery cutoff throughout a flight.

Surface nets extract a mesh from the baked puff field once per layout.
Three draws collect front and back depths. The last layer reaches the
farthest exit so an extra thin fold cannot hide the rest of the bank.
Within each interval, four density samples share a lighting evaluation
at their absorption-weighted position. Sampling the density and brush
fields still costs time. Changes in lighting across a group of samples
can shift a shadow edge or the brightness of a thin curl.

A native High comparison against the default path at 3752e83 used
3024 × 1964, 4× MSAA, Chrome on an M5 Pro on battery in Low Power Mode.
Two 90-frame flights per method averaged 7.94 FPS with the regular march
and 10.35 FPS with the mesh. This excludes building the mesh on load.
In a fixed flight view the median cloud draw over 11 trials went from
57.43 to 32.11 ms including mesh rasterization. The separate brush and
atmosphere passes are included in game FPS. Over 18 matched flight
positions, mean absolute RGB change was 0.30 levels per channel out
of 255. The largest single-channel change was 97.
