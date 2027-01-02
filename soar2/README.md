# Soar2

[Play Soar2](https://gsploot.com/soar2) · [Compare the sunlight](https://gsploot.com/soar2/compare/?pair=sun-after#sunward) · [Play the original Soar](https://gsploot.com/soar)

Soar2 draws [Soar](../soar/README.md) with a WebGL2 forward renderer. It uses the same game entry points, city, actors, physics, controls, HUD and save format.

![Fey at the edge of the rooftop in the Apricot sky preset](comparison/painted/pilot.webp)

## Style presets

Choose **Style preset** in the pause menu or the Style editor. **Apricot sky** opens the game with peach light over lavender clouds. **Wind garden** keeps the roof green under a pale blue sky. For the brightest daylight, try **Clear day**. Its softer film curve and extra skylight keep the shaded side of the garden visible.

![Sixteen Soar2 presets from the same garden camera](presets.jpg)

**Cherry blossom** pairs a blue sky with pink clouds. **Sea glass** brings mint light into the shade under the cloud banks. **Honey rain** catches the low sun on wet stone during a light shower.

**Kingfisher** brings copper light across a turquoise skyline. **Paper lantern** puts a low sun over coral haze. **Moonlit sea** uses a pale disc and cool light to suggest moonlight on wet stone.

The [Soar2 library](engine/presets.ts) has its own lighting and menu order. The original Soar keeps its 19 choices. Both menus preserve quality settings. Shared links and files retain their saved colours, and a hand-edited style can still open as **Custom**. Unedited local selections follow these replacements.

| Previous selection | Soar2 preset |
| --- | --- |
| Blood dawn, Wild rose | Paper lantern |
| First light | Wisteria |
| Morning mist | Wind garden |
| High summer, Porcelain | Clear day |
| Moonstone | Moonlit sea |
| Sunshower | Golden hour |
| Polar glow | Blue hour |

## Painted light

In **Apricot sky**, [compare the three rooftop directions with Soar1](http://localhost:5182/compare/?pair=classic-painted#toward) or [compare the previous lighting with the earlier painted study](http://localhost:5182/compare/?pair=cast-painted#toward). Turn from the gold horizon through the rose band to the cooler sky behind the garden.

[Compare eight views](http://localhost:5182/compare/?pair=undercoat-painted#rooftop) with the earlier Soar2 renderer at `edbf167`. Start at the garden, then look at the light on Fey’s shoulder, the wall and the clouds from below. Use **Split** to move the dividing line across the same view. **Grayscale** separates changes in brightness from changes in colour.

Direct sunlight brings out broad planes on the towers, with cooler light returning from the sky. Light passing through the actual cloud banks shapes the shafts in the mist. In Apricot sky, gold near the horizon gives way to rose and violet overhead. Set **Brushwork** to zero to see the lighting on its own. Inside each bank, [directional strokes](PAINTING.md#blending-inside-a-cloud) pull warm and cool tones across the turn from light to shade. The cloud seed and the position in the bank anchor each mark. Curved oil and watercolour strokes follow silhouettes and overlapping banks.

**Style → Picture → Brushwork** controls the new marks along with the existing ones. Near the camera, the brush runs from the attachment of each leaf or petal towards its tip and follows the bend in the wind. The actor mask protects Fey while light catches one side of each folded blade. The brush follows the outer walls and roof edges. Turn toward the sun and its reflection spreads over the raised paint. Every cloud combines a translucent watercolor wash and raised oil strokes. The brush runs up and down the light gradient on each billow. Distant buildings and clouds receive larger patches with fewer small strokes. Broad patches of warm light follow the painted planes of Fey’s skin. A broken stroke catches along her silhouette. Strokes follow the silver hair and the weave of the shawl as it opens into wings. Wind ribbons taper and pick up the colour of the sky. The brush follows the selected palette and leaves the game controls unchanged.

Look at the purple flowers on the starting roof. A rounded brush follows the body of a petal, turns to a point at the tip and splits into a fan where it crosses something else. On stone, the [same selection rule](PAINTING.md#which-brush-to-use) chooses a flat, a bevel or a dry chisel. Quiet areas keep their own colour. The final smoothing filter follows the painted parts of the picture and backs off near the camera.

In **Clear day**, look down between the towers. A broad ridge of cloud casts blue shade over several smaller curls. On the stone, narrow recesses share the light of the larger face as the tower recedes into haze.

[Read about the methods and sources](PAINTING.md), including production talks on *11-11 Memories Retold*, *The Wild Robot*, *Sea of Thieves*, *INSIDE*, *Firewatch* and *Far Cry 6*.

## Run the game

Follow [Soar’s installation instructions](../soar/README.md) once. Both renderers use the same dependencies. From the repository root, run `npm run dev:soar2` and open the [city](http://localhost:5182/), [movement park](http://localhost:5182/course/) or [rogues’ gallery](http://localhost:5182/gallery/).

| Renderer | URL on the Soar2 server |
| --- | --- |
| Soar2 forward | [Default](http://localhost:5182/) |
| Original WebGPU, with WebGL fallback | [WebGPU](http://localhost:5182/?renderer=webgpu) |
| Original WebGL | [WebGL](http://localhost:5182/?renderer=webgl) |

On the original Soar server, use [`?renderer=soar2`](http://localhost:5181/?renderer=soar2) to try the forward renderer with your current browser settings. Browsers keep local storage separate across ports. On the demo site, `/soar/` and `/soar2/` share an origin. Append `&renderer=soar2` to a link that already has a query string to compare an exact camera position.

### Loading the city

Run `npm run build --prefix soar2` from the repository root to bake the default city. Both the standalone and demo builds do this automatically. They reuse the version in `soar/.city-cache/` while the generator and its inputs stay the same. Restart the development server after building to use the same files locally. Without a matching bake, development builds generate the city in the browser.

The current city adds about 350 MiB to the build. The game downloads about 47 MiB for distant walls, the skyline and shelter volumes while preparing the sky. It loads detailed walls around the starting point first, including when you open a saved view. As you fly, it fetches nearby models ahead of their detail transitions. If a wall is needed for physics before it arrives, the game generates the original collision triangles locally. The browser also keeps one starting sky per cloud grid in IndexedDB when storage is available.

### Distant scenery behind clouds

The [standard High renderer](http://localhost:5182/?performance=high) uses a mesh of the blended cloud field on desktop to calculate opacity, light and colour. The atmosphere pass then skips the distant deck, skyline and background mist where the cloud blocks at least 99.5% of the background and no solid geometry covers the pixel. It keeps the mist when it colours the horizon on a visible cloud. Even a partly covered edge keeps the original calculation. The cutoff is the same while moving and standing still.

[Disable the cutoff](http://localhost:5182/?performance=high&opt=skipHiddenScenery:0) to compare. You can also toggle **Soar2: skip scenery behind dense clouds** under **Debug → Optimizations**.

### Mist over the cloud deck

Soar2 uses [analytical mist](http://localhost:5182/?performance=high) by default. [Use the original mist march](http://localhost:5182/?performance=high&mist=march) to compare. The atmosphere shader fits two slopes to the height of the cloud deck along each sightline. It samples the deck at the start, a point near the middle and the end of the visible path. It integrates the density over each slope to find how much mist is in the way and where to light it. Small folds between the three points can change the haze on distant buildings and clouds, especially near the horizon. Resolution, cloud paint and lighting settings stay the same in flight and at rest.

### Cloud rendering methods

Desktop High and Ultra use the blended mesh by default, as do custom settings with Fine geometry and Detailed cloud lighting. Low, Medium and mobile layouts keep the [original march](http://localhost:5182/?performance=high&clouds=march). Use the links below to override the choice. All methods use the selected cloud grid and brush passes.

- [Blended mesh](http://localhost:5182/?performance=high&clouds=mesh) extracts one connected surface per region of the blended puff field when the layout loads. Three draws record the distances where a view enters and leaves cloud. The last draw reaches the farthest exit so thin foreground curls can reveal a deeper bank. It can span several banks with open air between them, so the shader searches each gap for the next bank and starts its samples again there. Inside these intervals the shader combines four density samples for each lighting calculation. The same sampling applies in motion and at rest. The result can change thin folds and shadows, especially where several clouds overlap.
- [Grouped ellipsoids](http://localhost:5182/?performance=high&clouds=chords) surround occupied regions of the baked cloud field. A ray intersects those bounds first, then samples the existing density field within them. Near the camera, the initial spacing increases from about 3.1 m to 8 m. Most of the measured speedup in flight comes from this wider spacing. Thin folds can change.
- [Six samples](http://localhost:5182/?performance=high&clouds=shells) uses four concentric shells on each large puff to place up to six samples along a ray. It avoids the long march but leaves visible rings where puffs meet. Use this for comparison only.

## Compare the renderers

[Compare cloud blending](http://localhost:5182/compare/?pair=soft-billows#billows) in eight matching flight views. [At cloud level](http://localhost:5182/compare/?pair=soft-billows#crossing), look for small curls flowing into the larger bank and a sharper line between its sunlit top and shaded folds.

![Before and after cloud blending on a low glide, at cloud level and looking down](clouds.jpg)

[Compare sunlight on meshes](http://localhost:5182/compare/?pair=sun-after#sunward) in eight matching views. Look for gold on the exposed sides of the distant towers. The [last view](http://localhost:5182/compare/?pair=sun-after#shadowcheck) shows how little changes on the shaded faces.

![Sunlight on the skyline and nearby stone before and after the change](sunlight.jpg)

[Compare the tower and cloud shadows](http://localhost:5182/compare/?pair=far-after#spires) in eight flight views. In the first view, look at the bases of the two towers on the right. Switch to grayscale to check how dark the walls are beside the shaded clouds.

![Tower shadows before and after the lighting change in three flight views](shadows.jpg)

[Compare mesh lighting at flight distance and up close](http://localhost:5182/compare/?pair=mesh-after#towers). This pair isolates the mesh and aerial perspective changes from the earlier sky and cloud work. Both sides use the same cameras, game and lighting controls.

![Mesh lighting in daylight, above the cloud deck and beside a concrete wall](mesh-light.jpg)

[Compare original Soar and Soar2](http://localhost:5182/compare/?pair=classic-after#toward), [inspect concrete and moss](http://localhost:5182/compare/?pair=atmosphere-after#climb) or [check the sunset colours](http://localhost:5182/compare/?pair=classic-after#dusk). Use the split slider and grayscale to compare the same camera in both renders. Captures use Medium at 1280 × 800 with adaptive resolution off. The materials comparison adds four close views of the wall and roof.

![Starting roof, cloud deck and tower wall in original Soar, earlier Soar2 and current Soar2](comparison.jpg)

[Compare the previous and current Soar2 lighting](http://localhost:5182/compare/?pair=cast-after#flight) in eight matching views. Both sides use the same presets. Look at the edges of the sunbeams in flight, the folds in the cloud deck and the bright colours at sunset.

![Previous and current Soar2 lighting in flight, over the cloud deck and at sunset](shared-light.jpg)

## Light and colour

Open [Soar2 with the editor](http://localhost:5182/?debug=1) and go to **Style → General → Environment lighting**. **Light colour** filters direct sunlight. **Sun intensity** controls its strength. **Sky tint** colours the visible atmosphere and distant mist. White leaves each filter neutral.

| Ambient source | Light on surfaces |
| --- | --- |
| Atmosphere | Uses the sampled sky and reflected light from the cloud deck. Wind garden, Clear day and Blue hour use this source. |
| Gradient | **Sky colour** lights roofs and **Ground colour** lights undersides. **Equator colour** sets the average for walls. The sampled sky adds directional variation around that average. |
| Colour | Uses one ambient colour for every orientation. |

Use **Ambient intensity** to adjust the fill independently of the sun. For an easy comparison, set **Sun intensity** to zero and switch between the three sources. **Reset environment lighting** restores white filters, the sampled atmosphere and the preset’s sun strength. Select the preset again to restore its colours. The game saves these controls with the look and includes them in settings links and files. Original Soar ignores the extra controls.

In **Style → General → Light and shade → Surface shadows**, **Shadow lift** lightens dark surfaces. **Sky colour near** and **Sky colour far** blend the material in full shade toward the colour of the shaded cloud bank. Both use the same cloud gradient, skylight and reflected light. At 0% shadows retain the local colour. At 100% they take the cloud shade while retaining relief. The atmosphere then adds the directional sky colour to buildings and clouds together. Sunlit faces keep their usual lighting.

The presets start at 9% sky colour and rise to 96% between 40 and 1,800 metres from the camera. The effect grows fastest just beyond **Shadow colour fade start** and levels off at **Shadow colour fade end**. These distances are independent of cloud height. Use **Lighting → Shadow strength** to change how much direct sunlight the casters block.

**Apricot sky** uses golden sunlight, lavender skylight and a rose ground bounce. **Last embers** uses a deeper violet sky tint at sunset. Both use Gradient for ambient light. Existing saves pick up these settings only when the previous preset was unedited.

![Original Soar, previous Soar2 and current lighting from the same cameras in Apricot sky and Last embers](atmosphere.jpg)

Soar2 uses Takram's atmospheric scattering model for the sky, sunlight and air between the camera and the towers. The sun spans about 0.53° at 100% size. City and character shadows follow it down to 0.5° above the horizon, where direct light fades out. With Atmosphere selected, a wall facing the bright part of the sky picks up more light than one facing the darker sky. The cloud deck reflects light back up into the shade.

The same lighting model runs for every preset and custom setting. As the sun sets, the sky and cloud deck continue to light surfaces after the direct beam fades. Where clouds cover the sky, shadows get less ambient light. A thin cloud can soften a shaft of sunlight while still letting diffuse light through to a roof. Turn the camera and the patches of sunlight stay anchored to the world.

The preset's horizon and upper sky colours filter the scattered daylight. In **Apricot sky**, the air near the horizon takes on a peach tone and the upper sky keeps its blue. The filter fades as the sun sets. **Sky tint** still applies on top of these colours. The same settings apply in every compass direction.

[SkyEnvironment](engine/sky.ts) samples the sky without the solar disc into a 128 × 48 texture when the sun's elevation or sky filters change, or the camera climbs or descends 48 metres. The cloud haze samples this texture directly. A [WebGL worker](engine/skyProbeWorker.ts) uses the same scattering table and sky filters to project the hemisphere onto nine spherical harmonic coefficients for diffuse lighting. The worker reads just nine pixels. This keeps the GPU wait off the game thread. Browsers without worker WebGL or floating-point render targets use the original asynchronous sky readback. Turning the sun around the horizon rotates both the texture lookup and the measured lighting immediately. The renderer uses Takram's analytical probe while the first sample loads. At twilight, residual light from the cloud layer also colours the horizon and the probe.

The lower cloud deck keeps the four exposure-adjusted colours from Soar's primary cloud gradient. Higher banks take more of their colour from sunlight and skylight. Mist is densest near the lower clouds and thins with height. Try **Palette → Cloud gradient** to change the four colours. The same gradient applies in every direction. Changing the cloud colours leaves the shapes and opacity intact.

With one palette and six linear haze stops, the atmosphere shader can locate the two surrounding stops with five comparisons. The distances, colours, opacity and ground haze remain editable. Adding a sky stop, switching on upper haze or blur, or changing the profile to another shape selects the general shader automatically. Use `?opt=linearHaze:0` to force the general shader for comparison.

Soar2 skips the old surface shadow tints, painted light overrides, pencil outlines and separate Away settings. Original Soar can still read them from a shared save. You can still pin a sky colour at a chosen elevation or switch on **Single colour**. Clear pinned stops with **Reset** and turn off **Single colour** to see the atmosphere.

## Roughness maps

Smoother patches catch a narrower, brighter reflection. Rougher patches spread the same light over a wider area. Soar2 reads roughness from [existing texture channels](engine/surfaceLight.ts) in the material shaders, so the pattern moves with each surface and needs no extra texture units.

| Surface | What varies the finish |
| --- | --- |
| Concrete and pipes | The blue channel of the concrete weather map smooths damp patches and picks out pores. Pipes use the steel layer for scratches and rust |
| Broken slabs and exposed steel | The gravel and fracture masks, rust colour, and the wear and gloss channels of the plaster map |
| Panels, cases and dishes | Enamel wear at seams, stains and rust. Each finish has its own starting roughness |
| Armour, equipment and animals | Broad charcoal marks in the model’s rest pose |
| [Fey](engine/feyPaint.ts) | Brush pressure along hair and cloth, with smoother brass and turquoise and a matte finish on skin |
| Rooftop gardens | Moss height and nap, folds along leaves and the brush marks on each petal |

Try **Clear day** and **Sunshower** from the same roof. Under **Style → General → Weather**, **Surface wetness** adds the rain film and **Specularity** controls the strength of the highlights. **Picture → Brushwork** controls how much of the painted texture comes through.

## Concrete and moss

![Climbing wall, rooftop garden and concrete in raking light before and after the change](surfaces.jpg)

The [surface shader](engine/concrete.ts) uses continuous cast concrete on the walls and a smoother trowelled finish on the roofs. The [procedural maps](engine/concreteMaps.ts) give worn patches exposed aggregate and shallow air pockets. The same height field supplies both relief and surface normals. The rough diffuse response scatters light across dry concrete. A narrower reflection catches the sun on damp areas. Pipes and broken edges retain their own finishes.

The [Concrete Society’s guide to surface finishes](https://www.concrete.org.uk/fingertips/assessing-concrete-surface-finishes/) describes how the visible features change with viewing distance. Small pores fade first. A second, coarser set of surface slopes carries highlights across the slab. Broad differences in curing colour and moisture remain visible as you fly past the towers.

[Flow and Changes in Appearance](https://graphics.stanford.edu/papers/flow/) by Dorsey, Pedersen and Hanrahan informed the rain marks. Soar2 traces short downhill paths when it builds the texture. The centres darken and pale deposits accumulate at the margins. Roofs collect damp patches in low areas.

[Mustafa and colleagues’ study of moss on concrete](https://www.mdpi.com/2071-1050/13/13/7453) links surface geometry with water retention and growth. Within each garden, the material favours pockets and damp streaks. Rounded cushions overlap, with short leafy shoots catching light at their tips.

**Wall relief** in Quality uses Standard on Low and Medium and Detailed on High and Ultra. Parallax occlusion fades by 14 or 21 metres respectively. Moss detail follows the projected pixel size. Relief changes shading while silhouettes, collision and landing height stay fixed.

Earlier comparisons show the [first volume renderer](lighting.jpg) and [painted surfaces](buildings.jpg). That earlier brushwork experiment drew on [Jeff Budsberg's account of lighting *The Wild Robot*](https://beforesandafters.com/2025/01/10/if-you-want-a-painterly-bush-paint-the-bush/) and the [Academy Software Foundation's production breakdown](https://www.aswf.io/blog/how-animated-blockbuster-the-wild-robot-utilized-open-source/).

## Rendering

[The backend selector](../soar/src/renderBackend.ts) loads the chosen renderer. [RasterScene](../soar/src/takram.ts) prepares the posed scene, cached city shadows, moving actor atlas and cloud geometry for both WebGL renderers.

1. [ForwardRenderer](engine/forward.ts) draws the existing Three.js meshes directly with the sky probe and two directional shadow maps. It uses the scene graph for culling, instancing, skinning and materials. It skips the WebGPU ray scene and light field.
2. [FrameTargets](engine/targets.ts) keeps four coverage samples for geometry. A depth and stencil snapshot separates translucent effects and actor masks from the live world buffer.
3. [Wall bounce](engine/wallBounce.ts) uses the tower's existing joint distances and near shadow map to return sunlight from neighbouring walls and sills. This works outside the camera view for one diffuse bounce at nearby concrete joints. [ContactLight](engine/contact.ts) estimates how much of the sky nearby surfaces block, samples the sky toward openings and returns some of the neighbours’ reflected colour to the shade. It traces short rays toward the sun for shadows under feet, leaves and ledges. It estimates rounded highlights at convex edges from the visible depth buffer. The depth and colour samples in ContactLight can only see surfaces in the current view. Light from nearby clouds uses the world volume and stays in place as the camera moves. [SkyField](engine/skyField.ts) keeps the distance to the nearest tower wall in a 45 metre grid around the camera. ContactLight follows five wide cones through it to see how much sky a surface can reach, including past walls outside the view, and returns one bounce of sunlight. A worker rebuilds the grid after the camera moves. Rooftop machinery, plants and characters aren't in it. Beyond the grid, samples of the depth buffer replace it. On High and Ultra the near sun shadow is narrow beside its caster and widens with distance, up to 1.5 metres. It returns to the fixed filter between 55 and 100 metres from the camera.
4. [CloudLight](engine/cloudLight.ts) projects the upper banks along the sun direction. It caches transmission for the narrow beam and wider scattered light, the average cloud height and a vertical estimate of sky cover. [Surface lighting](engine/surfaceLight.ts) uses these values while the materials can still shade sunlight, skylight and reflections separately. Light also passes through thin leaves and fibres.
5. [CloudVolume](engine/clouds.ts) integrates opacity and scattered light front to back through the game's 3D field. On desktop High and Ultra, [CloudMesh](engine/cloudMesh.ts) finds the visible intervals. Each group of four density samples shares a probe toward the sun and samples skylight from above. Two broader scattering contributions soften shadows inside each cloud. Density varies in world coordinates even deep inside a bank. A separate foreground depth and opacity keep objects between banks visible.
6. [Sunlight](engine/sunlight.ts) samples the city shadows, clouds and mist along each view ray. It accumulates the narrow beam, broader glow and loss of visibility independently at 160, 580, 1580 and 4600 metres. At 1× and above this uses one ray per 4 × 4 CSS pixels. Below 1× it uses one ray per 4 × 4 drawing buffer pixels. Cloud and scene depths limit the visible length of the ray at full resolution. **Haze shadows** adjusts the total from 24 to 40 atmospheric steps per ray. Within each step, a directional filter averages building shadow comparisons along the ray's projection on the shadow maps. Each comparison uses its own depth, with at most 42 metres between checks. This keeps the shadow connected to the tower without repeating its outline in the mist.
7. The renderer adds shafts in HDR before bloom and tone mapping. With bloom off, one pass combines the shafts and tone curve. A soft roll-off near the display limit preserves the colour of bright highlights.

The atmosphere reuses the current frame’s shaft lighting. Each pixel interpolates the accumulated beam and loss at its own depth. Their ratio estimates how much sun reaches the air. This can shift the brightness of haze near a shadow. The shared lighting toggle leaves cloud density, in-cloud lighting, mist thickness and brushwork unchanged. To compare with the independent lighting calculation, load the same view with `?opt=sharedAir:0`.

The aerial perspective, the sky and the haze change slowly from one view ray to the next, so High computes them on coarse grids and keeps each pixel’s own depth. `airTable` fits the physical haze over distance on 96 × 64 rays, and keeps the sun disc at full resolution. `skyRays` stores the open sky and its whole mist column at an eighth of the resolution. `airVolume` lights the haze at 24 distances on 80 × 96 rays. Walls, clouds and the distant deck read it at their own distance, so silhouettes stay sharp. At spawn `airTable` changed the picture by 0.015% on average and `airVolume` by 0.049%. Turn one off with, for example, `?opt=airVolume:0`. Night uses the full shader for `airTable`, and a look with less than full sky colour in its haze does the same for `airVolume`.

[Aerial perspective](../soar/src/hazeLighting.ts) estimates the diffuse light of a shaded cloud at the surface’s height using the [same shadow calculation](../soar/src/cloudLighting.ts) as the volume. Beyond 45 metres, distance and haze gradually bring shaded surfaces closer to that colour and brightness. The geometric mean of the two brightness values keeps recesses darker than exposed stone. Bright highlights retain more of the material’s colour. This applies to all opaque meshes. Where a surface enters a cloud, each layer fades around the average distance of its droplets.

[ContactLight](engine/contact.ts) estimates how much direct sun reaches each visible surface from its normal, skylight and shadow maps. It strengthens the colour of the incident beam on exposed surfaces. In the distance, the light also picks up colour from the bright parts of the cloud ramp. The estimate travels in the upper half of the resolved alpha channel. Partly covered pixels use the lower half for coverage alone, so the renderer can still resolve thin silhouettes against the sky.

Clouds start as overlapping ellipsoids. Soar2 samples their combined distance field and [the softness of the nearest puff](engine/cloudSoftness.ts) along each ray. The [density shader](engine/cloudLight.ts) blends small curls into larger billows where they meet. Each keeps its shape away from the join. Density rises quickly at the edge of a nearby bank and more gradually in distant clouds and thin wisps.

The local slopes of the 3D noise steer the brush marks and shift where the [renderer](engine/clouds.ts) samples sunlight. The marks follow the folds and stay fixed in the volume as the camera turns. **Brushwork** controls their strength.

The **Cloud geometry** and **Cloud lighting** settings control ray resolution and sampling. Low traces at 31.25% of each cloud buffer dimension, Medium at 43.75%, and High and Ultra at 67%. The shared controls for painting individual mesh puffs are inactive on the volume. The optional final image filter still works.

## Measure on your machine

Run `npm run benchmark --prefix soar2` with Chrome installed. It flies the same route at native High, 3024 × 1964, and alternates Soar2's optimization switches off and on inside one page. It prints milliseconds per frame, the slowest 5% and the time spent in JavaScript. Add `-- --each` to time each switch alone, `-- --passes` to rank the passes one at a time, `-- --cut` to see what each step costs in a real frame by leaving it out, or `-- --size 1728x1117` for a 16-inch display. To see where today's frame goes, run `npm run benchmark --prefix soar2 -- --diagnose`. In about five minutes it ranks every step of the frame, tells whether script or the GPU is the limit, and compares the flight with the pace of your display, which shows whether waiting for a refresh is holding the frame rate at 30. Plug the computer in, turn off Low Power Mode and close other GPU work. The result is throughput, so it can exceed the display's refresh rate.

## Verify

Run `npm test --prefix soar2` with Chrome installed to exercise the city, actor mask, quality settings, movement and both versions of the park. The test checks the direction of low sunlight, sky probe, deck bounce, bloom order and separate moss and concrete height fields. It reads the cloud and air textures to check that thinner banks transmit more light and that shadows reduce light while preserving haze density. Set `CHROME_PATH` for another Chrome installation. Run `npm run typecheck --prefix soar` to check both renderers. The standalone build command is `npm run build --prefix soar2`. It writes to `soar2/dist/`.
