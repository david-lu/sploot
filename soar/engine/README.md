# Soar light studies

A standalone WebGPU renderer for testing how a shared lighting model can support Soar's art direction. This is a static-scene prototype. The game keeps its existing WebGPU and WebGL renderers. The new entry is available through the development server and stays out of the game and site builds.

| Colour transfer and reflections | Rooftop props and cloud volume |
| --- | --- |
| ![Painted room with colour reflected onto the white sphere](room.jpg) | ![Soar buildings seen across a rooftop and cloud bank](terrace.jpg) |

## Try it

From `soar/`, run `npm run dev` and open [the colour room](http://localhost:5181/engine/?room) or [the terrace](http://localhost:5181/engine/) in a WebGPU browser. Drag to orbit, right-drag to pan and scroll to zoom.

1. In **Colour room**, look at the shaded left side of the white sphere. Toggle **Ray-traced bounce**, then leave it on and switch to **Neutral left wall**. The sphere's colour changes with the wall. Turn on **Cover left wall** and repeat. The panel physically blocks the wall.
2. In **Cloud terrace**, move the sun and watch the light settle. The buildings, cargo and generator come from Soar's city assets. The reflective sphere shows what a ray leaving the surface can see, including geometry outside the camera view.
3. Select **Above the clouds**. Compare **Final colour** with **Transmittance** as you vary **Paint**. Black in the latter means the view is completely obscured. **Surface bounce** isolates diffuse colour transferred by geometry. **Direct light** shows the cosine-weighted sun visibility at opaque surfaces.
4. **Open GLB** loads a local self-contained model onto a neutral floor. It uses the same materials, ray queries and paint as the built-in scenes. The adapter supports static opaque geometry and samples base-colour maps at vertices. Skinning, animation, cutouts and full texture detail need more work.

## Why give the renderer its own scene?

The game's [WebGPU materials](../src/gpu/materials.wgsl) and [WebGL shadow colours](../src/shadowColour.ts) estimate building fill from local shading and available light. The [WebGPU atmosphere](../src/gpu/air.wgsl) already shares lighting across the view. The question here is how to recover light reflected by particular surfaces, including ones outside the camera view.

Here the renderer owns geometry, material data, visibility and the medium. The game or a loader supplies a [World, Camera, Light and Style](scene.ts). Only scene construction knows which mesh is a building, generator or teapot. Three supplies asset loading, camera controls and maths. [studies.ts](studies.ts) reuses Soar's brush and puff generators as inputs. No game material hook runs in a draw pass.

## What a frame computes

- **Geometry.** [adapter.ts](adapter.ts) flattens transforms and instances into a static snapshot. [bvh.ts](bvh.ts) builds a bounding volume hierarchy on the CPU. Indexed rasterisation and software ray traversal share the same triangles. A missed node points straight to the next subtree to visit.
- **Sun and volume.** [renderer.ts](renderer.ts) draws a 2048² shadow map. [volume.wgsl](volume.wgsl) integrates density towards the sun and zenith in a 3D grid. Opaque objects shadow the medium and cloud optical depth attenuates direct light on objects. Lighting and haze changes rebuild these resources.
- **Diffuse light.** [transport.wgsl](transport.wgsl) sends four cosine-weighted hemisphere rays per selected vertex. An escape samples the sky. A surface hit evaluates the material, sun visibility and irradiance from the last complete sweep. Rays also sample the medium. Two buffers keep reads separate from writes. Successive sweeps propagate additional bounces. The cache stores sky and surface contributions separately, before applying the receiving material. The bounce checkbox hides the latter while retaining the same sky visibility, so it is a visual comparison, not a timing switch.
- **Visible surfaces.** [surface.wgsl](surface.wgsl) rasterises depth and HDR colour, shades direct highlights with GGX and traces one specular reflection ray on smooth surfaces. As roughness increases, the reflection blends into an irradiance approximation. It does not sample a full glossy lobe or trace recursive mirrors. World-space brush marks affect the outgoing diffuse colour and never accumulate in the light cache.
- **Clouds and display.** Camera rays integrate density front to back until opaque depth or the edge of the volume. The compositor combines transmitted surface radiance with light scattered towards the eye, then applies exposure, tone mapping and sRGB conversion. Cloud brushwork is gated by changes in lighting at palette boundaries. It leaves optical depth alone. Higher-order cloud scattering, the sky and distance haze use approximations. The study has one sun, one volume and one haze law.

## Measurements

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
node_modules/.bin/vitest run engine/scene.test.ts
node engine/check.mjs ../.dbg/soar-webgpu-light-studies
```

## Next test for the game

Use one repeatable chase-camera flight from above a cloud bank, past a sunlit wall and into a shaded opening with a moving character. Keep the existing renderer available as an art and performance reference. Compare identical camera paths and resolution, including loading hitches, frame-time percentiles and peak memory. For selected stills, compare the unpainted lighting with a high-sample reference before judging the painted result.

1. **Scale the geometry.** Keep a local hierarchy per mesh and a second hierarchy over instances. Update transforms and refit bounds when objects move. Stream nearby blocks and keep coarse distant occluders so offscreen objects still cast shadows. The current single flattened tree requires rebuilding for geometry changes.
2. **Separate lighting resolution from triangle density.** Large plain walls interpolate too few samples, while dense props spend rays on tiny details. Cache irradiance at roughly uniform surface spacing using an atlas or [surface elements](https://www.ea.com/seed/amp/news/siggraph21-global-illumination-surfels). Give moving characters [visibility-aware probes](https://research.nvidia.com/publication/2019-05_dynamic-diffuse-global-illumination-ray-traced-irradiance-fields) and refresh cells near changed geometry first. Sample textures per pixel and anchor brushwork in object space for moving props.
3. **Budget changes to the sky.** Update sun visibility separately from diffuse history. Refresh nearby volume tiles first, reuse valid history and reject it where occluders moved. Replace the single shadow map with camera-centred cascades. Measure continuously changing light and a moving blocker before enabling a day cycle.
4. **Check Soar's look in motion.** The prototype has softer cloud forms, visible edge aliasing and dense interiors that can hide the flight path. Test temporal stability and preserve the independent altitude, distance and haze controls in [Soar's rendering guide](../RENDERING.md). Compare the same material with and without direct light after bounce, haze and grading in grayscale. Review the player silhouette at cloud level and above, towards and away from the sun in daylight, low sun and dusk.
