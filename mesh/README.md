# Painting triangle meshes with Sploot

From the repository root, run `npm install` and `npm run dev:mesh`. The mesh viewer also lives at `/mesh/` on Sploot's dev server. Open the scene picker to try a model, paste a URL or drop a file on the picture. Drag to orbit, scroll to zoom and right-drag to pan. Turn off **Orbit on drag** for Sploot's usual camera controls.

![Three renders of the Cesium milk truck. Loose strokes spill over the windows on the left. Clipping confines them to each part in the middle. The right shows the outlines alone.](preview.webp)

From left to right, the same 19,000 samples with clipping off, with **Parts** and outlines, and in **Lines** view. Try switching between them on the milk truck and watch the mirrors, windows and tyres as you orbit.

## Controls

- **Paint** runs the regular Sploot renderer. Use the Gaussian splat / Gaussian sploot switch, [presets, brush rules, colour sampling, effects, animation and rendering settings](../docs/demo.md) as usual. **Mesh** shows the shaded source surface and **Lines** isolates its visible outlines.
- **Clip to → Parts** keeps each dab on its own visible part. **Shape** clips to the silhouette, allowing paint to mix across parts. **Off** leaves strokes unrestricted.
- **Sampling** offers **Adaptive** (default), **Even** and **Area**. Try 3,000 **Samples** on the truck or fox to see the direction of the marks. Append `?scene=fox&samples=3000` to the mesh viewer URL to open that comparison.
- **Samples**, **Splat size** and **Stretch** rebuild the splats in a worker. **Underpaint** fills spaces between them with the shaded model. Set it to zero to let paper show through or to see the coverage of a sparse brush.
- **Lighting** works on both **Paint** and **Mesh**. **Intensity** blends the result with the unlit pigment. **Exposure EV** controls brightness in stops. **Sun angle** and **Elevation** move the key light while the brush marks stay in place. **Sky fill** lifts the shaded side. **Highlights** and **Normal maps** control surface sheen and fine relief.
- **Shadows** controls the strength of cast shadows. Raise **Softness** to widen their edges away from contact points. **Occlusion** darkens recesses and **Ground shadow** anchors the model to the paper. Set **Ground shadow** to zero to leave the area outside the silhouette untouched by lighting. **Lines** always skips lighting.
- **Outlines** draws pencil marks over the painting. Set the colour, line width and opacity. **Pressure** varies thickness and darkness along a line, **Wobble** moves it sideways and **Pencil grain** adds the texture of graphite on paper. Set all three to zero for a uniform line. Lower **Creases** to soften folds while retaining silhouettes, seams and depth breaks.
- Use **Export settings** and **Import settings** to keep the mesh options with a look. Share links include the camera, mesh settings and selected model or URL. Local files stay on your device.

## Choosing a sampler

**Adaptive** reserves up to 20% of the budget for strokes just inside open edges and creases. It gives curved areas more candidates, then removes redundant samples. Similar colours and normals compete more strongly, so a texture boundary can keep samples on both sides. The sampler uses [weighted sample elimination](https://www.cemyuksel.com/research/sampleelimination/) with a distance metric specific to Sploot. Other direct conversion approaches include [Mesh2Splat](https://github.com/electronicarts/mesh2splat) and [TexMesh2GS](https://github.com/CHU-ZP/TexMesh2GS).

[contours.ts](contours.ts) fits how normals and colour change along the tangent plane within three sample spacings. Strokes run along the direction of least change. Nearby boundary strokes steer that direction towards the edge. Denser patches get smaller marks. The field stays fixed in model space, so rotating the camera projects the same splats onto a new silhouette.

**Even** uses geometric distance alone for sample elimination. It usually covers more of the model with the same number of splats. **Area** scatters by triangle area and is the fastest. Both use the original jittered brush direction projected onto the tangent plane.

Run `npm run compare:mesh` for a comparison on the seven examples. It renders two views each at 1,000 and 3,000 splats with Impressionist and measures the mean absolute RGB difference from the mesh on both black and white paper. Changing the paper colour also measures how much paper shows through. The test disables lighting, outlines, underpainting and effects. Lower values are better for both measures.

| Sampling | Mean RGB error on a 0–255 scale | Uncovered area |
| --- | ---: | ---: |
| Adaptive | 18.79 | 0.22% |
| Even | 19.54 | 0.16% |
| Area | 20.49 | 0.75% |

These results describe a local Chrome WebGPU run. The metrics assess coverage and colour fidelity. The look of the brushwork is a separate choice.

## How clipping and lighting work

1. [model.ts](model.ts) freezes a Three.js scene, centres it and scales its longest dimension to two units. Each node, instance and material group has independent part IDs. Disconnected pieces within a primitive get separate IDs after welding matching positions across UV and normal seams.
2. [sample.ts](sample.ts) distributes the requested sample budget. Each sample stores a tangent-aligned Gaussian, its unlit base colour and the part it came from. A fixed seed keeps the marks anchored as the camera moves. Simplification, smoothing and distance detail preserve that ownership.
3. [surface.ts](surface.ts) rasterizes the exact triangle mesh with the current camera and a depth buffer on WebGL2 or WebGPU. Each pixel records the frontmost part ID, depth, colour and normal. The [stroke shaders](../src/shaders.ts) check the owner at each fragment so a dab can stop halfway across an overlap. A depth tolerance based on sample spacing rejects distant folds of the same part. Gaussian colour sampling, gap filling and reduced-resolution WebGPU bands also check part IDs.
4. [lighting.ts](lighting.ts) shades pigment in linear RGB. A GGX specular lobe and a procedural studio environment respond to roughness, metalness and the camera angle. The sun uses a 2,048 × 2,048 shadow map. The filter radius grows with the distance between caster and receiver. A separate depth atlas records 47 directions for ambient visibility and one underside view for contact with the paper. These maps are independent of the camera. Orbiting reuses both, while moving the sun updates only the sun map.
5. [shaders.ts](shaders.ts) detects outlines from neighbouring IDs, depth changes and differences between normals. It estimates the distance and direction to the contour and shifts the pencil across it. Pressure and wobble follow the model as you orbit. The fine grain stays on the paper. Silhouette lines sit inside the visible mesh. Whole-image effects such as blur can soften the finished edge.

To use the conversion from another page in this repository, start with a Sploot viewer and a Three.js object.

```ts
import { convertMesh, defaults, prepareModel } from './mesh';

const model = prepareModel(object);
const options = { ...defaults, samples: 80000 };
const { data, surface } = convertMesh(model, options);
await viewer.setSplats(data, { surface, up: [0, 1, 0] });

options.outlines = false;
viewer.invalidate();
```

Use `loadModel(fileOrUrl, signal)` in place of `prepareModel(object)` for a file or URL. Run `convertMesh` again when changing sampling settings. The viewer releases the old surface's GPU resources when replacing the scene or disposing the viewer.

## Input and limits

Use a self-contained GLB or glTF for local files. A direct glTF URL can also reference buffers and textures served with cross-origin access. Meshopt compression is supported. Draco and KTX2 require extra decoders and are unsupported here. OBJ reads geometry and vertex colours without external MTL files.

The renderer uses one pose, base colour, glTF metallic-roughness factors and textures, tangent-space normal maps and alpha cutouts. Animated rigs stay in that pose. Transparent materials use an alpha threshold. Reflections approximate studio lights and the environment. The renderer does not trace reflected geometry, glass transmission or multiple bounces of light. ID boundaries are exact on the render grid. Self-overlap within one connected part uses the depth tolerance.

## Models

All seven examples come from [Khronos glTF Sample Assets](https://github.com/KhronosGroup/glTF-Sample-Assets). The picker thumbnails and comparison above were rendered in Sploot.

- [Toy Car](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/ToyCar) by Guido Odendahl, scene by Eric Chadwick, [CC0](https://creativecommons.org/publicdomain/zero/1.0/). The bundled `Car.glb` keeps the car, glass, normal and metallic-roughness maps, removes the backdrop and cameras, tints the glass and uses Meshopt compression.
- [Cesium Milk Truck](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CesiumMilkTruck) © 2017 Cesium, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The bundled GLB is unchanged.
- [Fox](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Fox) by PixelMannen (2014, [CC0](https://creativecommons.org/publicdomain/zero/1.0/)), rig and animation © 2014 tomkranis, glTF conversion © 2017 AsoboStudio and scurest ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)). The bundled GLB is unchanged.

The four larger [CC0](https://creativecommons.org/publicdomain/zero/1.0/) examples load on demand. They are Microsoft's [Avocado](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Avocado), [Lantern](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/Lantern) and [Barramundi Fish](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/BarramundiFish), and [Antique Camera](https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/AntiqueCamera) by Maximillan Kamps / UX3D.

## Testing

Run `npm run test:mesh` with hardware Chrome and WebGPU available. It tests both backends with a bundled model and synthetic fixtures. Checks cover settings, share links, stroke direction, clipping, pencil marks, normal maps, exposure, occlusion, moving shadows, softness and the shadow on the paper. Run `npm run shaders:webgpu` after changing GLSL to regenerate the checked-in WebGPU programs.
