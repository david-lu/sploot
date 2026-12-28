# Optimization

Speed work must be invisible in the painting. Soar's switches, measurements and failed attempts are in `soar/OPTIMIZATIONS.md`: read it first, and don't repeat what is listed as tried.

## The frame limit

- Use the target in the request, otherwise 60 fps on this machine: 16.7 ms. Median 10 % under it, slowest 1 % under it.
- Already over? Then a change may not add time, and say so. A change that breaks the limit gets a cheaper version, a quality setting, or comes out. Give the user both prices.
- Report ms, not fps.

## Painted ways to save

The style is an advantage: a painting holds less detail than a photo. Spend that first.

1. **Fewer marks.** Strokes that merge at this distance needn't be computed. Fade each scale out before it reaches the pixel, then skip its branch.
2. **Bake the hand.** Strokes, washes and façades that don't change become a texture or volume once (baked façades, the wash volume, the moss table do this).
3. **Broad light at low resolution.** Shade, haze and wash are smooth, so work them out per vertex, per cell or at half size, and keep edges and marks at full size.
4. **Simpler far shapes.** One value, a feathered edge, few triangles. Match colour and value to the near mesh.
5. **Cheap reads for noise:** one packed texture lookup in place of several procedural ones.

Not acceptable as "free": smoother clouds, sharper rims, missing washes, repeated dabs, marks that swim from reprojection. Those are quality settings and need the user's eye.

## Method

1. Same view, same build, alternate the switch **inside one page**. Times from different page loads can't be compared on a shared machine.
2. GPU timestamps per pass. Let pipelines warm up after a shader switch.
3. Turn off one feature at a time: what it saves is the most you can gain there. Take the largest.
4. Freeze time (`soar.timeScale = 0`) for a pixel diff, and compare with the diff between two unchanged runs.
5. Then fly a scripted path for pop-in, hitches and shimmer. A still doesn't show them.
6. Each optimization gets a switch in `soar/src/optimizations.ts` and a row in `OPTIMIZATIONS.md`, with the gain and what it does to the picture. Write down what failed, too.

`shots.mjs --time` gives a coarse number for simulation plus rendering per view. For anything finer, use `npm run test:webgpu -- --throughput`, `--benchmark` or `--native --high` in `soar/`.

## Find the brake

| Test | Meaning |
|---|---|
| lower resolution is much faster | pixels: cloud repaint, composite, material shaders, overdraw |
| lower resolution changes nothing, GPU busy | vertices, shadow maps |
| GPU idle, a core busy | simulation, draw submission, uploads |
| sudden spikes | pipeline compilation, texture upload, garbage collection, tile bakes |
| slower after minutes | heat, leaks, growing lists |

## GPU

- **Triangles** follow size on screen. Below a pixel they cost much and flicker.
- **Overdraw:** soft cloud rims, smoke, leaves. Fewer, larger, tighter shapes, which also look more painted.
- **Shaders:** on Apple GPUs a large shader is slow even where its branches aren't taken, since registers are reserved for the largest. Split by material class with override constants. Tables as constants, not `switch` returning a matrix.
- **Shadows:** fewer casters, cached tiles, a range that ends where haze hides them. A soft painted edge needs only a few taps outside the rim.
- **Full-screen passes:** few, and early exits where a tile has nothing to do. Measure whether the tile test pays.

## CPU, memory, loading

- No allocation in the frame: pools, no closures or strings in loops. Repack and upload only what changed.
- Spread streaming, tile bakes and AI over frames. Sleep what is far.
- Workers for volumes and clouds. Textures uploaded and pipelines compiled before they are needed.
- Phones: memory first. Render targets grow with resolution and samples. Measure after ten minutes for heat.

## Before saying it's done

Run the check sheet on before and after. If the faster one looks less painted in any view, it isn't an optimization, it's a lower quality level.
