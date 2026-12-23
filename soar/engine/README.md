# Soar rendering engine

Start `npm run dev` from `soar/` and open the [city](http://localhost:5181/) or [movement park](http://localhost:5181/course/). Both run [GameRenderer](gameRenderer.ts) by default on WebGPU. Append `?renderer=webgl` to compare the fallback. The [light studies](#light-studies) use the same GPU device code, geometry packing, triangle traversal and optical integration to test lighting in controlled scenes.

| Rooftop at spawn | Pencil strokes and plaster |
| --- | --- |
| ![Fey overlooking the city at sunset](soar-game-city.jpg) | ![Pencil strokes around a painted roof and exposed slabs](soar-game-pencil.jpg) |
| **Cloud silhouettes in flight** | **Movement park** |
| ![Flying above the cloud bank at golden hour](soar-game-clouds.jpg) | ![Fey in the park plaza](soar-game-park.jpg) |

## Gameplay

1. **Prepare geometry.** [instances.ts](instances.ts) builds one local triangle tree per model and a second tree over placements. Buildings use the middle level of detail even when off camera. A change to streamed rooftop props rebuilds the placement tree without uploading the triangles again. The park supplies its static scenery at load time. Secondary hits sample base colour at vertices. The visible surfaces retain their full materials.
2. **Trace local light.** After the shadow passes, [field.wgsl](field.wgsl) traces from 1,152 world-space probes around the camera at 3 m spacing. Each ray travels up to 36 m. Hits return reflected sun, sky and the previous frame’s indirect light. The pass traces 2, 4, 8 or 12 rays per probe depending on shading, paint and atmosphere settings. Probe work stays independent of screen resolution.
3. **Reuse results.** Each cell stores directional colour and distance statistics. World coordinates reject stale cells after movement or teleportation. A changing sun shortens the history. A surface interpolates nearby probes, giving less weight to those behind a wall. Indirect light fades into the existing palette fill at the edge of the grid. Nearby smooth standard materials can also trace one reflection ray per fragment.
4. **Preserve the paint.** [Surface shading](../src/gpu/materials.wgsl) limits the added light in painted shadows so recesses stay legible. The game draws the original pencil geometry, charcoal, plaster and foliage. [Cloud shading](../src/gpu/air.wgsl) integrates seven density samples through the nearby bank and evaluates light at their optical centre. The original puff silhouettes, painted folds, cloud layers and post-processing remain in place.

Skinned actors receive bounced light and cast mapped shadows. The ray trees omit skinned geometry, moving prop parts and thin rebar. The grid can miss details smaller than its spacing, and history takes time to adapt when a prop changes. Distant clouds retain their layered rendering. The WebGL recovery path does not run the ray passes.

Run `npm run test:webgpu -- --compare` with Chrome installed. It reads back probe data on both maps, exercises recovery and compares Medium and High views against WebGL. The checks include pencil strokes, roof colour, cloud folds and flight. See [the rendering guide](../RENDERING.md) for the art controls.

### Gameplay timings

Run `npm run test:webgpu -- --throughput` in `soar/`. To measure the previous game, copy this branch's `scripts/test-webgpu.mjs` into that checkout and run the same command. Here is one paired run on Apple M5 Pro in headless Chrome at 1280 × 720, Medium, with adaptive resolution off.

| City view | Previous WebGPU (363b829) | Engine | Extra time per frame |
| --- | ---: | ---: | ---: |
| Spawn | 6.99 ms | 7.65 ms | 0.67 ms |
| Above the clouds | 6.54 ms | 6.98 ms | 0.44 ms |
| Within the clouds | 7.70 ms | 8.03 ms | 0.33 ms |

Each figure uses the median of seven batches of 24 game ticks after 30 warm-up ticks. Times include simulation and GPU queue completion. They exclude loading and display presentation. Differences use unrounded timings. These views do not capture streaming hitches during sustained flight or performance on other GPUs.

### Luminous lighting

[Compare the original and Luminous frames](http://localhost:5181/compare/). The city’s **Luminous lighting** checkbox in Pause → Settings is available on WebGPU. Both maps accept `?lighting=luminous` and `?lighting=classic`. Classic keeps the new renderer and its local ray tracing with the previous colour treatment.

Both modes use the same [cloud paint](../src/gpu/cloud.wgsl). Sunlight picks out narrow crests in the preset’s highlight colour. The [composite](../src/gpu/composite.wgsl) uses coverage and depth to find silhouettes and overlapping banks, then applies the wash and pencil line in the nearer cloud’s colour.

In Luminous, the air pass samples the city shadow map along the visible path so lit gaps between towers can scatter sunlight. Cloth, hair, leaves and steel get separate responses before the pencil pass. The last step adjusts contrast and saturation according to sun elevation. The gallery records the first version of Luminous, which added a second highlight to cloud rims.

Run `npm run test:webgpu -- --throughput --luminous` to time this option. In the same setup as above, one run measured 7.82, 7.22 and 8.16 ms per frame at spawn, above and within the clouds. The matching standard run measured 7.68, 7.05 and 8.13 ms. Small differences can be within run-to-run variation. The `--compare` test also checks the finished grayscale image at low sun. With the camera fixed, removing shadow occlusion must not darken the mist between towers.

## Light studies

The development server also provides two static scenes with a per-vertex solver. Only the game entry points ship in the game and site builds.

| Colour transfer and reflections | Rooftop props and cloud volume |
| --- | --- |
| ![Painted room with colour reflected onto the white sphere](room.jpg) | ![Soar buildings seen across a rooftop and cloud bank](terrace.jpg) |

### Try it

From `soar/`, run `npm run dev` and open [the colour room](http://localhost:5181/engine/?room) or [the terrace](http://localhost:5181/engine/) in a WebGPU browser. Drag to orbit, right-drag to pan and scroll to zoom.

1. In **Colour room**, look at the shaded left side of the white sphere. Toggle **Ray-traced bounce**, then leave it on and switch to **Neutral left wall**. The sphere's colour changes with the wall. Turn on **Cover left wall** and repeat. The panel physically blocks the wall.
2. In **Cloud terrace**, move the sun and watch the light settle. The buildings, cargo and generator come from Soar's city assets. The reflective sphere shows what a ray leaving the surface can see, including geometry outside the camera view.
3. Select **Above the clouds**. Compare **Final colour** with **Transmittance** as you vary **Paint**. Black in the latter means the view is completely obscured. **Surface bounce** isolates diffuse colour transferred by geometry. **Direct light** shows the cosine-weighted sun visibility at opaque surfaces.
4. **Open GLB** loads a local self-contained model onto a neutral floor. It uses the same materials, ray queries and paint as the built-in scenes. The adapter supports static opaque geometry and samples base-colour maps at vertices. Skinning, animation, cutouts and full texture detail need more work.

The studies accept a [World, Camera, Light and Style](scene.ts). Three supplies asset loading, camera controls and maths. [studies.ts](studies.ts) reuses Soar's brush and puff generators as inputs.

### What a study frame computes

- **Geometry.** [adapter.ts](adapter.ts) flattens transforms and instances into a static snapshot. [bvh.ts](bvh.ts) builds a bounding volume hierarchy on the CPU. Indexed rasterisation and software ray traversal share the same triangles. A missed node points straight to the next subtree to visit.
- **Sun and volume.** [renderer.ts](renderer.ts) draws a 2048² shadow map. [volume.wgsl](volume.wgsl) integrates density towards the sun and zenith in a 3D grid. Opaque objects shadow the medium and cloud optical depth attenuates direct light on objects. Lighting and haze changes rebuild these resources.
- **Diffuse light.** [transport.wgsl](transport.wgsl) sends four cosine-weighted hemisphere rays per selected vertex. An escape samples the sky. A surface hit evaluates the material, sun visibility and irradiance from the last complete sweep. Rays also sample the medium. Two buffers keep reads separate from writes. Successive sweeps propagate additional bounces. The cache stores sky and surface contributions separately, before applying the receiving material. The bounce checkbox hides the latter while retaining the same sky visibility, so it is a visual comparison, not a timing switch.
- **Visible surfaces.** [surface.wgsl](surface.wgsl) rasterises depth and HDR colour, shades direct highlights with GGX and traces one specular reflection ray on smooth surfaces. As roughness increases, the reflection blends into an irradiance approximation. It does not sample a full glossy lobe or trace recursive mirrors. World-space brush marks affect the outgoing diffuse colour and never accumulate in the light cache.
- **Clouds and display.** Camera rays integrate density front to back until opaque depth or the edge of the volume. The compositor combines transmitted surface radiance with light scattered towards the eye, then applies exposure, tone mapping and sRGB conversion. Cloud brushwork is gated by changes in lighting at palette boundaries. It leaves optical depth alone. Higher-order cloud scattering, the sky and distance haze use approximations. The study has one sun, one volume and one haze law.

### Study measurements

Headless Chrome, Apple M5 Pro, 1280 × 720, rotated camera, fixed geometry. Sample run on the PR branch in milliseconds per frame.

| Scene | Triangles | Cached | Updating at 32,768 rays/frame | Updating at 102,400 rays/frame | First frame after a sun change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Colour room | 37,232 | 0.65 | 0.83 | 1.04 | 2.20 |
| Cloud terrace | 60,716 | 2.30 | 3.82 | 6.12 | 11.00 |

The ray numbers cap diffuse work. Reflection rays are additional. Each regular figure is the median of five batches of 24 submitted frames, timed through GPU queue completion. Sun changes use five individual frames at the larger budget and include shadow and volume updates. These timings measure throughput with a warm renderer. They exclude initial scene processing, presentation, gameplay and streaming. They do not establish full-game frame rates or a speedup over either game renderer.

The terrace has 73,932 vertices. The smaller budget updates 8,192 vertices per frame, so a sweep takes 10 frames. The larger budget takes 3. The first complete sweep replaces provisional sky fill, and the next sweeps refine the result. The solver stops after 64 sweeps, or 256 rays per vertex. At 60 Hz that would take about 10.7 or 3.2 seconds respectively. Camera movement and paint changes preserve the cache. Continuous sun movement currently restarts it every frame and prevents convergence.

The regression test reads the same 18 × 18 patch on the shaded sphere after grading. The observed mean RGB values were as follows.

| Left wall | Bounce hidden | Bounce visible | Bounce visible with opaque panel |
| --- | --- | --- | --- |
| Orange | 80, 88, 99 | 230, 149, 128 | 136, 131, 128 |
| Neutral | 80, 88, 99 | 224, 217, 205 | 136, 131, 128 |

This tests colour transfer and occlusion in one controlled scene. It does not establish accuracy against a reference path tracer. The cloud check compares the transmittance view at both paint extremes and verifies the cache stays converged. The GLB smoke test loads Soar's distant gunner mesh.

Run from `soar/` after `npm ci` with Chrome installed or `CHROME_PATH` set to a Chromium executable. The final command starts its own temporary Vite server. Omit its directory argument to skip screenshots.

```sh
node_modules/.bin/tsc -p engine
node_modules/.bin/vitest run engine
node engine/check.mjs ../.dbg/soar-webgpu-light-studies
```
