# Light, colour and depth in Soar

Light, colour and depth serve one goal: a frame that looks painted by hand,
with the brushwork of a Ghibli background and Soar’s own colours.
[Painting the frame](../.claude/skills/gamedev/references/painting.md)
covers the brushwork. This page covers the light.

From the chase camera, the player and the next opening between towers need
to read first. The lower floors should disappear into the banks before the
roofs lose their light. Against a late sun the distance can be the warmest
part of the scene.

This design draws on James Gurney’s *Color and Light* and his painting
studies. The [chapter summary](https://www.bookey.app/book/color-and-light)
gives an overview of light, materials and colour. The linked studies below
explain the observations. The formulas, limits and controls are Soar’s choices.

## Rendering quality

Expand **Quality** in the Soar sidebar and choose a preset. Selecting a preset restores
its detail controls and distances, including automatic building transitions.
Resolution stays under manual control. Both the world and cloud geometry keep
four samples per pixel. Applying a **Style preset** preserves quality settings.

The panel and saved settings hold the player's choices. When those choices
change, [frameSettings.ts](src/frameSettings.ts) resolves them for the active
renderer. Resizing reapplies display and device limits without changing the
saved sharpness. Adaptive sharpness can reduce the drawing buffer and cloud
targets while cloud mesh detail stays at the chosen resolution.

Phones and tablets keep the Medium default. To limit graphics memory use,
the drawing buffer stays within 540,000 pixels at up to one pixel per CSS
pixel. Shadow maps are half the desktop width and height. The fog and shadow
volume uses up to 256 × 144 × 256 cells with the same visible cloud geometry.

| Preset | What changes |
| --- | --- |
| Low | Uses the same settings as the old Performance mode. |
| Medium (default) | Uses High cloud detail within 2,000 m. Restores fine cloud geometry and outlines at all distances, six haze samples, final SMAA, 8× wall filtering, finer rooftop props and shawl, full schools and longer wisp range. |
| High | Matches the old mode switched off. Restores full brushwork, cloud lighting, separate haze layers, wall relief, longer building and prop ranges and four samples on translucent effects. |
| Ultra | Keeps full building, Walrus, wisp, plant and fish meshes. Extends plants to 96 m, lights fish individually and animates up to 16 nearby NPCs. This can be expensive over a dense skyline. |

An individual override shows **Custom** until the controls match a preset again.
For example, start with **Low** and set **Cloud outlines** to **Use style** to
bring back the style’s pencil lines. The style still sets the line width and colour.
To share a custom quality mix, leave **Include personal settings** on.

Drag a number left or right, or click it to type a value. **Haze shadows**
runs from 2 to 6 samples and **Cloud sea** from 5 to 12 steps. **Effect
smoothing** snaps to the two available sample counts, 1 and 4.
**Prop detail** sets the end of the mesh transition. Moving it from 90 to
140 m also moves the start of the fade from 55 to 90 m.

### Nearby clouds

In **Quality → Clouds and haze**, click the **Nearby clouds** number to
type a distance in metres and press Enter. Drag left or right to slide
between 0 and 2,000 m, or drag up or down for finer adjustments. The
arrow keys move in 1 m steps. **Medium** starts at 2,000 m.
Detail fades smoothly over the next half of the selected distance, so
Medium returns to its usual cloud settings by 3,000 m.

**0 m** disables the override. Low, High and Ultra start at 0 m. Changing
style keeps the distance, and personal settings include it in shared links
and files.

Nearby puffs use finer geometry, six sunlight samples, the style’s outlines
and brushwork, and separate lighting where two layers overlap. Settings
already at High stay there. Haze shadows, the distant cloud sea and
resolution keep their own settings.

The renderer chooses a mesh from the distance to the front of each puff.
Depth and colour use the same subdivision blend. Lighting and washes fade
by distance to the visible surface. Enabling nearby brushwork on Low or Medium uses
the extra multisampled pigment buffer, even when all clouds are far away.
Crossing the distance in flight reuses the same buffers and shaders.

### Low settings

- Distant schools keep a stable half of their fish. The others shrink
  between 75 and 145 m from the school boundary. Nearby schools retain
  their full size, individual swimming paths and reactions.
- Wisps fade out at half their normal distance. This limit stays at or
  above 900 m unless the chosen distance is shorter. Debug tubes retain
  the selected range.
- The shawl uses every other row and column of the surface. Its cloth
  simulation, guides and the points used to keep hair clear stay the same.
- With **Nearby clouds** set to **0 m**, the cloud pass omits the unused pigment buffer and its multisample
  resolve. The bank keeps four samples per pixel. A close puff uses continuous opacity.
- Automatic building transitions use 35% of the preset distances. Pencil lines
  use 25% of the selected reach. Only nearby storeys draw exposed rebar.
  Wall paint uses 2× anisotropic filtering and skips the relief map.
  Rooftop props switch to simpler models between 55 and 90 m and fade
  out by 650 m. Collision geometry and interaction distances stay the same.
- Clouds use coarser meshes. The depth and colour passes use the same
  subdivision thresholds. Local clouds keep their shaded folds and soft
  edges but skip the extra pigment pass and silhouette line. A shorter
  light ray march estimates cloud shadows.
- Two overlapping clouds keep separate contact depths for objects crossing
  between them. Their air lighting uses one coverage-weighted distance.
  City shadows in the air use two samples. Narrow shafts can disappear.
- The final paint filter takes four neighbouring samples and favours colours
  close to the centre. The full mode uses the eight-sector Kuwahara filter.
- The cloud composite and translucent effects share the full-size paint
  buffer. Wisps and particles use one sample per pixel here. The last
  active colour pass draws directly to the canvas, skipping SMAA. Thin
  translucent edges may look sharper in motion. Wind streaks use the
  fraction of the pixel covered by each ribbon to soften narrow tails.

## Building geometry

In **Quality → Buildings**, **Triangle reduction** sets how much wall geometry to
remove as each storey recedes. The percentages describe the original meshes.
Across the nine designs the full models contain 161,054 wall triangles,
the medium ones 96,433, and the original far ones 31,575. Baked façades
replace the far walls by default with 1,068 triangles. Rebar is counted separately.

| Reduction | Simplify at | Low poly at |
| --- | --- | --- |
| Off | Keep the full mesh | — |
| 40% | Switch to medium | — |
| 40% → 80% (default) | Switch to medium | Switch to far walls |
| 80% | Switch straight to far walls | — |

Distances are measured from the camera to the bounding sphere of each
storey. Each transition fades over 6% either side of its centre. Moving the
first distance too close to the second pushes the second fade back to
prevent a third mesh drawing at once.

At **Building detail** 100%, the default centres are 315 and 910 m in
**Low** and **Medium**, or 900 and 2,600 m in **High**. Drag or type a distance
to override it in metres. Enter 0 or Alt-click on a value to return it to
automatic. **Use preset distances** restores both to the automatic scale.
The reduction and overrides are personal settings. They survive changes
of look, and travel only when including personal settings in a link or file.

The wide moving shadow uses the mesh at its fade distance. Collisions, the
near shadow map and the baked city shadow always use the full mesh. At very
short distances simplified openings may differ from the surface Fey hits.

### Comparing building meshes

Open the [building comparison](http://localhost:5181/test/building-detail.html)
with the local dev server running. It shows the full walls, the reduced mesh,
a selection of visible triangles and the baked façades from the same angle.
The budget selector affects the visible triangles only. Try **Silhouette** to
check for missing wall sections and **Wireframe** to see the planes behind
the masks. Drag **Façade brushwork** to compare the paint on the fourth
model in **Concrete** or the cutouts alone in **Silhouette**. The viewer
omits rebar and uses simple lighting.

#### Baked façades

**Quality → Buildings → Baked façades** starts on for **40% → 80%** and **80%**.
Only the far walls change, at the usual transition distance. **Off** and **40%**
skip the façade download. Turn the switch off to [use the original far mesh](http://localhost:5181/?facades=0).
The opt-out stays in the page URL and leaves saved presets alone.

The bake groups nearly coplanar wall and floor faces and builds a complete
RGBA texture for each design. It samples the concrete through the original
triangles’ UVs and records the window openings in alpha. Each layer has its
own depth, so the rooms behind openings shift as the camera moves. Thin walls
lose their thickness and broken edges can look flat or flicker up close.
The original transforms, shadow casters and collision geometry stay in use.

A single paint pass over the finished texture lays down short, staggered
strokes. Each stroke averages the plaster under it and drags paint across
openings. Narrow windows can shrink or change shape. Red holds the stroke
value, green the original cutout and blue the painted cutout. The shader
reads all three channels in one texture lookup and blends the cutouts
before lighting.

Use **Style → General → Picture → Brushwork** to adjust the strokes on both
the façades and the rest of the painted concrete. At zero the façade keeps
its window mask without the strokes. Turning off **Painted buildings** uses
the original concrete texture.

The nine designs use 1,068 triangles for the far walls. The masks and planes
load on first use from `public/city/facades.glb` and stay cached for the page.
After changing `buildings.glb`, run `node scripts/bake-facades.mjs` from
`soar/` with the offline dependencies listed in `scripts/bake-city.mjs`.

#### Visible surfaces

The city bake already skips glass. Windows are openings between wall and floor
triangles. The optional visibility bake samples the opaque walls from 60 angles,
giving extra weight to surfaces with nothing behind them. It keeps original
triangles, including their texture coordinates, so it cannot stretch a wall
across a window. Thin frames and interior surfaces may drop out, exposing sky.
The comparison runs separately from the game.

With the dependencies listed in `scripts/rebake-lods.mjs` installed, create a
separate preview asset with either command.

```sh
node scripts/rebake-lods.mjs public/city/buildings.glb matched.glb --visibility
node scripts/rebake-lods.mjs public/city/buildings.glb smaller.glb --visibility=35,12
```

The two numbers are percentages of the full triangle count to **keep** for
middle and far meshes. An omitted pair matches each existing mesh's triangle
count. This option leaves the near geometry and rebar in place. Rendering cost
also depends on vertex count and pixel coverage, so compare flight times as
well as triangle counts before replacing the game asset.

## What changes the picture

| Observation | Renderer decision | Check in flight |
| --- | --- | --- |
| [The ratio of direct to fill light determines contrast.](https://gurneyjourney.blogspot.com/2021/04/lighting-ratio.html) | Meter the natural light once. Apply softness, colour and direct intensity afterward. Feed the same finished light to the surface and air shaders. | Extra skylight opens the shade without an exposure change cancelling it. |
| [Different planes see different reflected light.](https://gurneyjourney.blogspot.com/2011/01/vertical-planes-in-shadow.html) | Sample the upper and lower hemispheres of the light probe. A roof sees sky, a vertical wall sees both, and an underside sees the cloud deck. **Even shadows** blends toward the roof lighting. | Compare a shaded roof and the wall below. Their relative warmth should follow the light at that hour. |
| [Contact shadows form where little indirect light can reach.](https://gurneyjourney.blogspot.com/2010/02/light-and-form-part-2.html) | Use shelter and ambient occlusion on the surface. Keep the air between a window and the camera illuminated independently. | A nearby recess stays dark. Its depth becomes less obvious through thick mist. |
| [A highlight moves independently of the diffuse light on a form.](https://gurneyjourney.blogspot.com/2010/02/light-and-form-part-1_15.html) | Evaluate the reflection against the eye and visible sun. Apply visibility, haze and then bloom. | Orbit a sunlit wall. The glint moves across it while the broad lit plane stays put. |
| [Darks change first with distance, as Gurney illustrates with James Perry Wilson’s observations.](https://gurneyjourney.blogspot.com/2009/01/james-perry-wilsons-dioramas-part-2.html) | Give shade extra lift toward brighter air. Allow a bright cloud or glint to darken toward the same air colour. | Window detail recedes before lit edges. A white crest can still stand out above the haze. |
| [A shadow in mist receives less sunlight.](https://gurneyjourney.blogspot.com/2009/12/shadowbeams.html) | Trace sunlight into the air using the city shadow map and cloud field. Keep diffuse fill under cover. | A roof over the flight path dims the mist. A shaded wall behind sunlit mist still lightens. |
| [Low sunlight changes the colour of the distance.](https://gurneyjourney.blogspot.com/2008/01/golden-hour.html) | Use the sun and sky at the current hour. Give the beam a broad forward scattering lobe. Keep sky colour, layer tint and diffuse bounce separately editable. | In **Last embers**, look toward and away from the sun. Keep warm air around the sun and cooler planes in shade. |

## Render order

1. [Picture.light](src/takram.ts) computes irradiance and exposure. Reflections
   and cloud cover on the city and in the air follow the visible sun down
   to the horizon. The city and actor shadow maps keep a minimum elevation
   of 16° for stable rooftop shadows. After metering, [sky fill](src/skyFill.ts)
   shapes the existing light probe. A broad side light turns with the sun and fades
   at the zenith. Bright cloud banks add a band around the horizon. Both leave
   the roof light unchanged as **Even shadows** moves toward 100%.
2. [Surface shading](src/shadowColour.ts) combines direct diffuse light,
   reflected fill, occlusion and specular reflection. Local and distant shadows
   borrow hue from the cloud shadow and deep shadow swatches in a 65/35 mix.
   Normalizing that mixture to unit luminance keeps the material’s value.
   [Shade response](src/shadeResponse.ts) sets how much of its own colour each
   paint keeps under these hues. Concrete takes the shade's hue. Moss and plants
   are lit by it like coloured light, so they stay green and cooler at the same value.
   **Facade bounce** mixes the opposite sky with this hue on shaded building
   faces. Every open face that sees half the sky or more recovers up to 34%
   of the light lost to shade, limited by the available skylight. This covers
   walls, ramps and floors under a cast shadow alike, so a ramp turned away
   from the sun matches the floor shadow beside it. Faces turned downward
   receive less, and a soffit none. Full shelter reduces the return to 24% of
   that amount. Apply it before the wall wash, distance tint and glints.
   The material combines character and building coverage before applying the shadow
   strength. A single watercolour wash breaks up the transition, leaving solid shade
   and sunlit paint smooth. On WebGPU the wall wash volume carries a small
   copy of the cloud dabs in its blue channel, since the mesh pass has no texture slot
   left for theirs. Noise in their place gives either a blur or teeth. Building surfaces also read
   the shadow maps a few centimetres aside, by a wobble a metre long and fixed in the world, so the
   outline wanders like a brushed shape. Ease between the wobble's samples and turn the
   volume's cells off the building's axes, or the edge turns in steps. Performance materials and the cached atmosphere
   take extra taps only where the first lands on a rim. Check a rebar shadow up close
   and a slab shadow past 120 m, where the wide map takes over, for stair steps.
   Under a low sun a floor comes a foot nearer the light with each texel of the close map, so a tap
   beside the lookup finds the floor in front of the surface being shaded: floors shade themselves in a
   grid and the foot of a sunlit wall darkens in steps. Each tap of the close map's filter passes whatever
   a level surface through the lookup would cover. Don't store floors deeper in the map instead:
   that takes the shadow off a low kerb and leaves the map's stair steps in its place. Cloud cover follows. The physical atmosphere sets aerial brightness and sky.
   The [wall wash](src/wallAO.ts) absorbs a portion of the remaining indirect light
   on nearby concrete. The [shelter volume](src/shelter.ts) stores sky cover in red
   and signed offsets to the closest nearly axis-aligned surfaces along X, Y and Z
   in the other channels. Each instance converts those offsets back to metres.
   Cover is the share of the sky a roof hides from a floor four cells below it, a low storey,
   beyond the half an outside wall loses: x / hypot(x, 4) at x cells inside
   a straight edge. It keeps rising across the floor, so shade deepens into a room
   without a band along the perimeter. A slab does not shelter its own underside.
   Read a ceiling's cover from the air below it, and leave the base of a model open.
   Sun glints and bare-wall exposure still stop three cells inside an opening.
   A face that looks down keeps the quiet paint of a room, whatever its cover. The wall
   wash smears into streaks across it.
   Check the base of a tower and the ceilings of an open storey from below.
   In Painted mode, use vertical strokes on walls and follow the joints on floors. Where the strokes meet,
   apply the second wash only to the area left uncovered by the first. Check
   ceiling corners for a diagonal seam. Inward joints use the wash alone.
   The brush should break up the falloff while leaving open
   surfaces and direct sunlight unchanged.
   At the side and depth limits of the wide shadow map, blend into the
   [baked city shadows](src/cityShadow.ts). Each [tile](src/shadowTiles.ts)
   includes every full-detail storey along its sun rays, even outside the draw
   distance. Neighbouring tiles share a projection and depth range so filtered
   samples can cross their edges. Large maps use an 8 × 8 atlas. Fill at most
   one tile per frame within 3.7 km of the camera in light space. Normally,
   cast shadows fade from 2.2 to 3.2 km in world space. While tiles load,
   end that fade before the closest missing edge, allowing room for filtering.
   Expand the range gradually as neighbouring tiles finish. This keeps a jump
   or a sun change from revealing a partially shadowed rectangle.
   The startup sun can reuse individual tiles from browser storage. A change of
   projection invalidates the atlas. Otherwise only tiles touched by changed
   geometry need a new bake. Flying, changing detail and adjusting **Shadow reach**
   leave resident tiles intact. Moving objects keep their live shadows.
   On WebGL, save a copy of the rendered depth. Rendering again with a cropped
   camera can move thin edges by a pixel. Run `npm run test:webgpu -- --shadow-tiles`
   to compare the tiled atlas with a single full-city draw on both backends.
   The check includes fresh tiles, cached tiles and a mix of the two.
   Blend coverage before applying shadow strength, reflections and
   **Distant sunlight**. Check the [covered floor](http://localhost:5181/test/interior-light.html)
   through the fade and watch the neighbour's shadow move as the sun turns.
   Check a window reveal with **Debug → Rendering → AO only**. The shade should follow
   the sill and jamb. The vertical strokes should stay on the plaster as the camera moves.
   **Facade contrast** uses the surface normal and the direction of the sun
   and side lighting. The same adjustment scales diffuse and reflected light
   after shadow colour and before haze. Keep it separate from shadow coverage.
   A wall at a shallow angle to the sun should stay warm while getting dimmer.
   On the skyline, apply the adjustment after separating the beam from the fill.
   To estimate the direction of a window opening, sample shelter along the
   wall in both directions. A sharp drop in cover along a jamb points outside.
   Limit the direct light on that jamb to the light entering the opening.
   The estimate needs overhead geometry. Open ruins with little change in
   cover use their own surface normals and the usual shadow maps.
   Check the rotated L-shaped building in [Building lines](http://localhost:5181/test/building-lines.html)
   in grazing sunlight, under a cast shadow and with both walls facing away.
   The **Away** controls in **Building lighting** use the horizontal components of the view ray and sun
   direction at each pixel. The away settings fade out toward the sun and overhead.
   Apply the same sun tint and gain to the incident beam and its unoccluded reference
   so the cast shadow stays in place. Keep the away shade tint local to the wall.
   Interpolate between **Window depth** and **Away window depth** for the fraction
   of indirect fill lost under a slab. On stacked ruins, the next section's
   base can shelter the posts and broken floors below it. Approximate that
   floor by its footprint. It hides the same share of the sky as a roof in the
   volume, less near its perimeter and farther below it.
   Take the greater of this estimate and the model's own cover.
   The concrete keeps the same base colour under cover. Where a wall has
   fallen away, measure how many rays from each side reach the surface
   across a strip of the facade. A broad opening removes up to 88% of
   the shelter applied to indirect light. A single post casts a shadow
   without darkening the whole floor. Keep the original overhead cover
   for reflections, distant sunlight and moss.
   Check that an unobstructed low beam still enters from the side in
   [Interior light](http://localhost:5181/test/interior-light.html).
   From 35% to 100% of **Window fade distance**,
   ease back to 54% fill under full cover so distant rooms share the broad shadow.
   Apply the wall wash after that. Each colour
   channel transmits 1 / (1 + pigment) so even the densest joint keeps some light.
   The wash fades from 18 m to 65 m. Screen-space contacts remain independent.
   In [roof gardens](src/garden.ts), the wind bends each leaf and its shading normal
   together. Sunlight warms thin tips after the shadow maps have attenuated the beam.
   Each root stays visible while its wind envelope or its contact shadow intersects
   the view. From 16 m, individual plants switch to simpler strips drawn from the
   same vertices. Check for sudden changes along the edge of the bed during a turn.
   Each stem takes a single colour from the two [moss washes](src/moss.ts) at its
   root. Check the smooth gradients to the tips and the translucent leaf edges
   against the sky and darker foliage. The smaller wash should break up the broad,
   soft cushions. Look for groups of dabs where greens meet and check for repeated
   patches from above. Fern leaflets should stay on their stems as they bend.
   Varying **Brushwork** should leave the leaf and petal gradients unchanged.
   **Plant shadows** is off by default. The [root shade](src/gardenShade.ts) draws
   once per visible garden, before the translucent leaf edges. Match each stem
   to the centre of its soft ground mark. A little of the shaded moss should
   show through the base, especially where marks overlap. Each leaf inherits
   the shade at its attachment. The green channel of the [leaf texture](src/brushstroke.ts)
   fades that shade along the stroke before lighting, even on a downward curl.
   The red channel controls only the bristle opacity.
   Check the roots on a parapet in **Wind garden** and **Apricot sky**. The marks
   should stay anchored as the leaves move, then recede with them by 48 m.
   As the camera rises, the fine moss dabs should give way to larger groups of
   strokes. Both stay fixed on the surface. Check a large roof from above and
   at a grazing angle. Zooming out should soften the last marks before they
   start to shimmer.
   [Fey's charcoal shader](src/charcoal.ts) also shades soldiers, equipment,
   rooftop props, fish, the whale and the walrus. It binds their shared paper,
   brushwork and shadow inputs. [Animal paint and motion](src/animalPaint.ts)
   supply only the extra strokes and deformation each animal needs.
   Keep changes to shader source reflected in the material defines so Three
   can cache each program correctly. Use uniforms for changes in paint alone,
   as on the radar dishes and cases. Batches with matching paint and textures
   share a material while each geometry holds its own fade attributes.
   The shared half-tones and soft contours
   use the light left after the cast shadow, including reflected skylight.
   On planes facing away from both sun and skylight, the shader lifts the
   paint partway toward a reference based on the open sky and full daylight.
   This lift keeps the hue of the skylight. In **Blue hour**, look for the same
   blue-violet light on the silver hair, skin, armour and cargo panels.
   The two shadow tones still shape the folds. Grain and contour ink go on
   last. In **Wind garden**, check the shawl and cargo panels in a shaded aisle.
   The imported rooftop models use a 1.8× multiplier on their linear base
   colours before lighting, shared across detail levels.
   [Sky fish](src/fish.ts) blend from individual lighting to one shadow
   sample per school over the same 95–135 m interval as the mesh dissolve.
   Measure from the nearest edge of the school's bounds. The two meshes use
   complementary pixels anchored to each fish and the same pose and tint.
   [School lighting](src/fishLight.ts) tracks city and moving shadows in red
   and cloud cover in green, with one persistent texel per route. Both ease
   toward the current coverage with a 0.18 s time constant. Apply the shadow
   strength controls after this blend. Fish receive cloud cover in the
   material, so the blue actor mask skips the second pass for those pixels.
   Use centroid interpolation for fish vertex colours. A thin fin can cover
   a single MSAA sample while missing the pixel centre. Sampling there
   extrapolates the paint and can flash green. [Fish lighting](test/fish-light.html)
   checks moving fins at 55–350 m in the multisampled HDR buffer and a pair
   crossing shade together before receiving individual light up close.
   The cloud pass preserves the same diffuse fill on other charcoal surfaces.
   Fey's materials use her surface normals to receive shadows from the
   walrus and soldiers before MSAA resolves. Original Soar skips her own atlas tile.
   [Soar2](../soar2/PAINTING.md#painting-fey) also reads this tile near the
   camera for shadows beneath her fringe and chin and across the shawl.
   Check a moving edge across the crown and shawl together, especially
   while passing under the walrus. In **Apricot sky**, compare the shaded side
   of a cargo container and a soldier under cloud cover. The armour plates
   and recessed panels should remain distinct.
   The [walrus](src/walrusDetail.ts) shares its skinned vertices and morph
   targets across the camera and all shadow tiles. Each draw selects an
   index range by pixels per metre in that viewport. Check that the full
   skin returns at boarding distance. After editing the procedural mesh,
   run `npm run bake:walrus` in `soar` and check in the updated
   `public/characters/walrus-lods.bin` alongside the geometry.
   The [building pencil](src/city.ts) draws after the opaque cloud mask has
   cleared hidden surfaces. Test strokes against the cloud front at their own
   distance so a buried window grid cannot reappear below a tower. Check the
   stroke centre and each covered pixel against the scene. Write the nearest
   surviving pencil depth first, then blend only the strokes at that depth.
   In perspective, keep the full pencil width to 5 m of camera depth.
   Beyond that, multiply the width at each endpoint by `15 / (10 + depth)`
   with depth in metres. Interpolate the widths linearly along the projected
   edge. Keep the pencil grain fixed in page pixels on both axes and fade the
   stroke as a page pixel grows from 27 to 60 cm on the wall.
3. [Cloud compositing](src/cloudvol.ts) evaluates a separate sightline to
   each visible wall, puff and bank. Before lighting the puffs, the renderer
   draws depth for the four largest projected size ranges. The depth shader
   skips lighting and shares the colour shader's vertex positions and
   coverage test, so a dissolving puff still reveals the bank behind it.
   Both draws read the same [two noise samples per vertex](src/puffNoise.ts).
   Their positions in the noise volume depend only on the puff and the
   vertex direction. Keep camera distance, subdivision blending and lighting
   outside the cache. Each detail level has a fixed number of slots. Puffs
   beyond that limit sample the volume directly, as do GPUs without a
   floating-point colour target. A detail level can reuse its GPU buffers
   while the same puffs remain visible in the same order.

   Resolve the bank before adding puffs that fade between 22 and 56 m.
   Keep the strongest opacity along each ray so overlapping lobes dissolve
   as one surface. From 56 to 59 m the close layer gives way to the bank
   as its edge filter fills in. WebGL stores the close layer separately.
   WebGPU selects it with depth and stencil and blends into the resolved
   targets. Carry both coverage-weighted depths through the same filters
   as the colour. Anchor the brush to the bank beneath a faint puff so a
   changing mean depth cannot move the marks across the sky.

   At the silhouette, ease displaced vertices back toward the puff's
   projected ellipse. Reduce fine noise more than the broad rolls and
   leave the facing surface at full relief. The wash picks up pigment
   just inside the same rim that supplies its colour. On silhouettes and
   overlaps, sample a broad sweep and a finer tip from the brush texture.
   Vary the marks slowly along the rim and quickly across it. Where a
   pixel blends distant layers, fade the bristles back to the pigment
   painted on each puff so a slow pan keeps the marks steady.
   In **Apricot sky**, check a bright crest against a darker bank at both
   the preset bleed width and 65%.

   Every puff has a softness from 0 to 1, baked beside its form centre.
   A firm puff is a rising billow and a soft one is a wisp about to
   evaporate. Small, low and outlying puffs are softer, each cloud has an
   age, and each puff has its own offset. The low deck stays firm. The
   facing term of a puff is the length of the sightline through it, so a
   soft puff takes its coverage from that thickness and stays translucent
   far in from its rim. Dither the bank's few coverage levels and let
   the composite blur them. Softness also widens the wash at the
   puff's rim and lets its dabs run together at a distance. A firm puff
   keeps a narrow rim and more of the shape of its dabs. Sunlight crosses
   a thin puff, so the light wraps past the terminator of a soft puff by
   the transmittance along the sun's path through it. Seen against the
   sun, its thin rim brightens. The sun march still shades a puff buried
   in a bank.

   The composite smudges the wet paint. Each cloud pixel mixes with the
   paint upstream of it, along one of two directions fixed in the world.
   A smooth field sets how far it reaches: up to 9 m within 320 m, either
   way, changing from one streak to the next and hardly at all along a
   streak. So a boundary between two shades is combed forward and back
   into soft fingers, and flat colour stays flat. The streaks have one
   size, fixed on the cloud. Beyond 320 m only the reach grows with
   distance, so it keeps its length on the page. Solve for the step in
   pixels that covers the reach at this pixel's depth, ease it into 3% of
   the picture height, and average six taps along it. Coverage does not
   change.

   The smudge must add no edge of its own. Keep these rules.

   - The reach is a smooth field. Do not mask the smudge with strokes or
     dabs, and do not move the paint by an amount that jumps from pixel to
     pixel. Both leave hard lines and rings.
   - Only paint about twice as far away, or half as far, counts as another
     cloud and stays out of the mix. A tighter test leaves the paint in a
     gap between two lobes unsmudged, as a hard line.
   - The cached path finds colour folds by comparing a pixel with its
     neighbours. The neighbours are unsmudged, so compare them with the
     unsmudged pixel.
   - A tap gives paint only where the drag runs the same way as at the
     pixel. The drag is anchored to the surface it is read on, so it jumps
     at a silhouette, and without this the two sides trade paint: lit paint
     outside a lit lobe and shade inside it, which flickers as the camera
     moves. Read the drag once, where the stroke ends, and let each tap
     share it as far as its depth has moved toward the end's. Reading it at
     every tap costs several milliseconds.
   - The rim and overlap strokes carry the smudged paint of the bank they
     come from. With raw paint, the rim stroke lays the unsmudged shade over
     the smudged cloud, as a dark seam just inside a lit edge. Smudge the
     rim paint only where the stroke lays some, not under a covered pixel.
   - Where one lobe overlaps another of the same cloud, the overlap stroke
     blends in softly at any distance. Bristles stay on the silhouette
     against the sky and against other clouds.
   - Do not cross-fade between sizes of streak by distance, as the rim
     bristles do. The whole blend then shifts as the camera flies toward a
     cloud, and it flickers.
   - The composite already binds 16 sampled textures, the most WebGPU
     guarantees for one shader stage. Do not bind another for the smudge.

   The two coats of strokes that vary the near surface sample one level
   above the sharpest, so they do not speckle.

   Light that enters a cloud scatters many times before it leaves. Out of
   direct sun that is the only light, so it keeps no trace of a lobe
   narrower than the distance it travels, 110 m in a firm puff and up to
   three times that in a soft one. Blend the shading normal of such a lobe
   toward the form of the whole cloud by `exp(-radius / distance)`. The
   same light fills the creases between lobes. Reduce their occlusion with
   the multiple bounce form `o (1 - a) / (1 - a o)` at an albedo of 0.85.
   Direct sun keeps both the lobe and its crease. This is one rule for
   every surface. Do not add a separate case for the underside.

   Paint changes with distance. Within 40 m the boundary marks are off,
   and by 400 m they reach full strength. A puff is a few hundred metres
   across, so the deck seen from above is mostly 300 to 700 m away.
   Without marks there, the smooth shading between light and shade makes
   every lobe read as a balloon. The surface of a nearby puff also
   carries two crossing coats of soft strokes from the wash volume. They
   fade between 200 and 1,100 m.
   Each stroke shifts hue, saturation, warmth and value together by a few
   percent and multiplies the paint, so a shadow stays below the light
   beside it. A stroke can dull the paint more than it can enrich it.
   Filter the strokes by the pixel footprint so they fade as the bank
   recedes.

   The silhouette wash runs at every distance. Within 40 m it has 45% of
   its strength and frays fewer stretches of the rim. It reaches full
   strength with the boundary marks, by 400 m. A distant silhouette
   takes a longer stroke, because the same brush covers more of a bank
   that is small on the page. The softest stretch of a rim reaches twice
   the bleed width up close and eight times at a distance. The crispest
   stretch keeps 12% of the bleed width up close. Open sky
   has no depth of its own, so search the full reach and shorten the stroke
   for the bank it finds. These strokes continue past the nearby brushwork
   range.

   A distant bank is soft. Its rim fades on both sides of the contour, so
   the cloud thins into the sky. A lighter touch narrows the fade. The dabs
   at its colour boundaries sample a blurred level, so they run into each
   other. Patches a few hundred metres across vary the rim. One field sets
   how far each stretch reaches, from nearly crisp to the full reach.
   Another marks the stretches that dried. A dry stretch keeps a shorter
   stroke and its bristles. Beyond 320 m the
   bristles double in size with each doubling of distance. Each size stays
   fixed on the cloud and the two nearest cross-fade.

   With cached light, four neighbours find the colour folds and the full
   stroke runs only at silhouettes and overlapping banks. Keep those four
   at the width of the fold. Colour pulled from the reach of a distant
   brush turns a soft boundary into dark blotches. Four depth taps look
   that far for a rim instead. The fade never thins a pixel the bank
   still covers past the contour, which happens at gaps between puffs.
   From the launch
   tower, look straight up in **Clear day** and **Apricot sky** and compare
   with a photograph of cumulus from below. Pan a few degrees and check
   that the soft and dry stretches keep their place on each bank.

   The composite checks coverage and depth across each 8 × 8 tile and its
   eight neighbours. It can skip a filter only when the entire sampling
   area lies in open sky or a continuous cloud surface. A wider brush
   always runs the full filter. The [cloud edges test](test/cloud-edges.html)
   compares the finished pixels with each optimization disabled in turn,
   including the noise cache, the depth pass and the tile checks.

   Up close, widen the transition from shade through half-tone to sunlight.
   Brush neighbouring colours across a fold before haze, using a shorter
   reach across the stroke than along it. Keep the shadow in the crease
   and stop at open sky or a separate bank. Check the sunlit folds in
   **Apricot sky** and the dark rolls below the towers in **Sunshower**.

   Low sunlight can reach a downward curve
   even under heavy overhead cover. Trace through the puffs toward the sun
   and apply building shadows to that light before choosing the cloud colours.
   The horizon dips with height above the cloud sea, so high banks catch
   sunlight longer. Check the same folds at 3°, −1° and −4° with bounce off.
   [Cloud-top mist](src/cloudHaze.ts)
   integrates only the portion above the bank and below the ceiling.
   Player distance controls local density. Camera distance controls how
   much air the sightline crosses.
4. [Distance haze](src/haze.ts) can thin with world height. With **Volumetric
   height drop off** on, the density halves every **Half-density height** metres
   above world zero. Scale distance optical depth and blur by the mean density
   along the sightline. Scale the painted tint by the density at the far end
   so low roofs keep their warm air when seen from above.
   **Ground haze** fades in over 750 m above the player's **Flight threshold**.
   The camera determines the vertical drop from the layer ceiling to each
   surface, clipped to the visible segment above zero. Optical depth scales
   with the square of this drop divided by the square of the ceiling altitude.
   Add its depth and first moment to the bank mist so both layers share the
   same light and directional tint. Check **Wind garden** looking down at
   1,150 m, 1,525 m and 1,900 m. Level views and nearby clouds stay clear.
   **Upper atmosphere** rises linearly from zero at **Start altitude** to
   full density 800 m higher. Strength sets the opacity of 2 km at full
   density. Integrate both parts of the path, including on descent.
   The cloud-top integral stays independent. [Haze lighting](src/hazeLighting.ts)
   adds the optical depths of all four layers. Their
   relative contributions determine the scattering colour and where to
   sample light. Clouds and buildings use the same directional sky colour
   without the sun disc. **Sky colour in haze** can reduce this to neutral
   over the city before the distance tints apply. Mix the sky and tint at
   equal luminance, then restore their interpolated luminance. This keeps a
   bright gold tint from overpowering the blue sky above the launch roof.
   The height gradient colours the wall itself. The resulting pixel is the
   transmitted surface colour plus light scattered into the view. Open sky
   receives the ground, bank and upper layers because it already includes distance scattering.
5. Resolve partial coverage, draw the transparent wisps and rain, then apply optional
   distance blur, bloom, tone mapping and paint. Keep texture at colour
   boundaries and broad areas quiet as distant contrast falls.

**Updraft wisps.** Keep the painted stroke translucent. Where sunlight
reaches the strand through the city and clouds, scatter some of the sun's
colour toward the eye. The highlight peaks when looking along a shaft
toward the sun and fades as the view turns across it. Check the same
updraft facing into the sun, across it and away from it. A bright sky
behind a shaded strand should leave the paint alone.

**Rain.** Wet surfaces reflect the sky probe more strongly at grazing angles.
The direct highlight follows the visible sun and the same shadow coverage as
the underlying paint. **Specularity** scales both reflections, dry building
glints and enabled cloud sheen before haze. On buildings, tapered strokes vary
the width and brightness of glints and break up grazing sky reflections.
The strokes stay fixed to the wall or roof as the reflection moves. The
plaster map stores their pressure in alpha, separate from the colour wash.
Moving models use watercolour dabs in their undeformed paint coordinates
and leaves reuse the pigment on each blade. Filter the small marks first as
the surface recedes. Cloud sheen saturates at its full highlight colour. Apply
the dabs through the colour boundary check on puffs and the slope change on
the distant deck. Check the launch
roof with **Rainfall** at zero, then vary **Surface wetness** while looking
across the concrete and the flowers. With both controls up, watch for small
rings in the puddles. [Falling drops](src/rain.ts) use the simulation clock,
world depth and cloud coverage. Nearby tower boxes approximate shelter indoors.

**Editing each direction.** The panel tabs select controls. The renderer always samples
both directions using the view ray and sun. [Away presets](src/awayLooks.ts) supply
the opposite sky stops, distance curve and mist. Linked stops follow the preset as its
sun height changes. A manual swatch overrides that stop until **Follow sun** is enabled.
The highest stops keep the shared zenith. Share links carry the preset colours and
their reference sun height alongside manual edits.
[Sky gradients](src/skyGradient.ts) sample the preset at each stop’s elevation before
the halo, brushwork and grade. Moving a linked stop carries its source elevation along.
When a stop is painted, its two adjacent intervals blend back into the original sky at
untouched neighbours. The background, haze and surface shaders share these samples.

[Distance haze](src/haze.ts) holds two independently sorted curves. When they match,
the shader uses one lookup. Otherwise, blend the optical depths and weight each tint
by its contribution to the air. For a stop above 98% opacity, ease the optical depth
into the stop before thinning the air by height or direction. This keeps a fully
opaque stop from drawing a ring on the cloud deck. **Step** keeps its abrupt change.
Check all four corners from 1,900 m in **Apricot sky**.

The same directional blend applies to blur, height falloff and wisp transmission.
For mist, blend the near and far densities,
distances, ceiling and falloff before tracing the bank. Use the selected tints on
both surfaces and open sky. The cloud and bounce editors can have different stop
counts on each side. Sample each gradient separately and blend its paint in linear light.

**Directional sky and haze.** [The painted sky](src/paintsky.ts) projects the
view and the visible sun onto the horizon. Their signed dot product keeps both
projected lengths, so the contrast fades out looking straight up or down and
when the sun is overhead. The sky and haze use the same smooth transition
through the sideways view. At full strength a level view with a low sun gains
0.28 stops toward it and loses 0.85 stops facing away. Match the luminance of
the glow or opposite swatch to the local colour before borrowing its hue.
Reduce the tint above the horizon band to keep the upper sky blue at sunset.

**Sunward spread** sets the bearing where the sunward response drops to half
its peak for a level ray at sunset. Bend only the positive half of the dot
product. A spread of 60° restores the original curve. **Horizon band height**
scales the transitions from the horizon to the middle sky and out of the
two low tints. The zenith, sun disc and mist height stay fixed.

Compare [Venice Sunset](https://polyhaven.com/a/venice_sunset) and
[Joburg Central Sunset](https://polyhaven.com/a/sunset_jhbcentral) from Poly Haven.
At 30° elevation, the median linear luminance in an 8° by 2.8° patch above
the brightest heading was about 2.5 and 2.3 times the opposite patch,
respectively. The warmth changed much faster with elevation in Venice.
[Cloud cover at Cedar Bridge](https://polyhaven.com/a/cedar_bridge_sunset_1)
even reverses the brightness ordering at 30°. Use the panoramas to judge the
shape of the glow. The painted gradient keeps the opposite side darker in
every preset, and the scene adds its own clouds.

Untinted air already sees the directional sky. Apply **Directional haze** to
the distance tints and cloud-top mist independently, before illuminating them
with the shadowed beam and diffuse light. Use the same mist source over open
sky. Changing the directional tint alone leaves optical depth and blur unchanged. In
[cloud edges](http://localhost:5181/test/cloud-edges.html), compare the upper
sky, horizon, fully tinted air and bank mist facing toward, across and away from the
sun for every look. With the disc, halo and direct beam off, each sequence
should still get darker. Check the colours in the graded frame too. In
Golden hour and Last embers, keep rose light over the skyline with cooler
shadows below it. In Apricot sky, compare the peach horizon at 5° with the
blue sky at 25°. Warm light should catch the crests and towers. The mist over
a dark surface should stay cool. In Blood dawn, keep orange around the sun
and carry scarlet light into darker burgundy shadows and plum mist opposite
the sun. A dark orange horizon can pass the grayscale
check while losing the distinction between sunlit towers and the air.

**Cloud lighting.** Keep the direction tied to each ray from the eye.
The near puffs, low deck and distant banks share the [same palette blend](src/cloudLighting.ts).
Project both the ray and the sun onto the horizontal plane, retaining their lengths.
The opposite colours ease in past a right angle to the sun. Looking straight up or down,
or putting the sun overhead, removes the bearing. Solve both sets of colours at the
same exposure. The reflected colour is independent of the four direct paint stops.

When neighbouring away-facing cloud bands differ strongly in value and hue,
soften the preset boundary with **Away band softness** in **Away → Cloud gradient**.
Compare the warm tops and cool half-tones at cloud level and from above.
Keep the shadow shapes distinct, the outline crisp and the sun-facing view
unchanged. Check the final image in colour and grayscale.

In **Cloud gradient**, the black-to-white scale represents the light reaching
each fold. **Cloud colour** maps that value to paint. The preset points start
at 0%, 32%, 66% and 100%. After solving and limiting shadow brightness, sample
the edited gradient at those same values for shadow tint, mist and sheen.
Use the blend between neighbouring points even if a point has moved or been
removed. **Bounce light** maps reflected light on the lower folds independently.
**Bounce strength** scales the light after the gradient is sampled. Switching
looks shows the new preset’s points and keeps the last edits available under
**Restore edits**.

Check the same bearing on a wall, on a cloud and in the mist between them.
Cloud colour in shadows uses each palette's shade and deep shadow at unit
luminance. Untinted cloud-top mist follows the same half-tone as fog inside
the bank. Apply the layer tint and directional air colour after that blend.
On the far skyline, use the directional cloud shadows for fill and the
building sun colour for direct light. Reduce the contrast of the whole
opposite facade against the sky together. A brightness-dependent fade here
can reverse the order of two sunlit surfaces after colour grading.

**Distant cloud contrast** contracts each fold towards the directional sky
without the sun disc. In original Soar, light and shade at a given depth retain
the same fraction of their difference. Contract the shaded fraction too, so the
extra haze lift cannot separate colours that have already merged. Keep the first
15% of **Cloud fade distance** clear of this adjustment. By the selected distance,
the remaining contrast equals the slider value in original Soar. By 2.5 times
that distance it equals the square of that value. Soar2 uses the square root of
the slider value for this curve because its volume already absorbs light.
The two haze layers and the final skyline fade still apply. Test the same bank
at 260, 920, 1,700 and 3,300 m, then compare fully faded paint against open sky.

**Horizon values.** From the rooftop, compare the open sky with a tower and a
cloud at the same elevation and bearing. Use the sky through the full cloud-top
mist column, excluding the sun disc. A long grazing path through distant mist
picks up the sky colour so the bank does not draw a dark horizontal stripe.
Keep the near mist and the reflections on nearby façades visible.

Around eye level, ease distant highlights below this sky value from 1.9 to
3.1 km. Apply the same increasing curve to walls and banks after lighting both
haze layers. Fade the remaining silhouettes into the same sky. The
[cloud checks](test/cloud-edges.html) compare the final graded pixels in
each preset toward, across and away from the sun.

In Soar2, [sunlit cloud crests](src/cloudLighting.ts) brighter than the local
sky retain more colour through the distance tint and horizon curve. The sunlight
reaching each fold determines how much. Shaded folds take the full tint. Both
lose contrast according to transmission through the distance haze, cloud-top
mist and upper atmosphere. In opaque air, the distant bank should merge with
the sky without leaving a dark outline. Check the tall bank from the starting
roof in **Clear day** at 144° yaw and −9° pitch. Set **Start altitude** to 0 m
and increase **Upper atmosphere** while keeping **Draw distance** fixed.

**Highlight fade** reduces the contrast of a reflection or cloud crest above
the local air value. For a fixed path, the positive excess in exposure-adjusted
units follows `x / (1 + k * x)`, where `k` is the slider times the fraction
lost to haze. This stays increasing and leaves clear air and dark silhouettes
unchanged. Check the bright wall and cloud folds before increasing overall haze.

**Distance and light.** The visible sun supplies the same incident light at
every distance. For the painted look, **Distant sunlight** strengthens exposed
building faces from 60 m to the start of the skyline fade. This affects direct
diffuse light before haze. Leave specular reflections dependent on the viewing
angle and let the air soften them. Compare one roof at 4 m and 3,850 m.
In daylight the distant lit patch should be lighter, with less contrast to
its shaded side. In Blue hour the sky and air carry the light.

**Shadow sensitivity is an artistic control.** At 100% the base optical
depth multiplier is 0.45. For luminance alone the darkest values can reach
1.60 before the shared lift cap. The extra lift adds equal amounts to all
three linear channels. Check the whale in **Golden hour**. Its dark fins
should keep a cool tint under the same air as the pale belly.
At 0% every surface gets the same optical depth. The city
estimates shade from luminance relative to daylight, so dark paint can
respond like shade. Clouds supply their shaded fraction before sheen.
At full detail the air samples six points along the ray and estimates cloud visibility
at the density-weighted centre. Both the mist and the cloud fronts use
the baked city shadows beyond the wide map. Thin or separated shafts can be missed.

## Review a change

**Check that it still looks painted.** From the repository root, photograph
the game before and after the change, then lay the shots out for review.

```sh
S=.claude/skills/gamedev/scripts
SHOTS=$(mktemp -d)
node $S/shots.mjs $SHOTS/before    # then make the change
node $S/shots.mjs $SHOTS/after
uv run $S/compare.py $SHOTS/before $SHOTS/after $SHOTS/compare
uv run $S/paint_check.py $SHOTS/after $SHOTS/check
```

This needs Chrome, [uv](https://docs.astral.sh/uv/) and current installs in
the root, `monet` and `soar`. The city takes most of a minute to load, then
each of the eight views a few seconds. Add `--looks "Clear day,Last embers"`,
`--only skyline,wall`, `--quality Low` or `--renderer webgl` to change what is
drawn. Each check sheet shows a shot in colour, in grayscale, blurred to five
values, at postcard size and as crops at full size. Open them and go through
[Is it a painting?](../.claude/skills/gamedev/references/painting.md#is-it-a-painting)
Then watch the change in flight, since a still hides shimmer and popping.

**Keep the shadow at or below the value of its light.** Compare the same
material at the same distance, from the same view. Flip the light or
move the caster. Check the final grayscale pixels, including saturated
paint where the grade can change the apparent value. A distant pair
can merge as both dissolve into the air.

Tune **Ambient bounce mix** and **Local shadow depth** for a nearby reversal.
Check **Sky shadow fill** and **Darken distant shade** as the surface
recedes. With **Tint by world height** off, the raw sky tint can be much
brighter than the wall. Deepen the tint until the shadow reads correctly.
If the reversal appears only in mist, lower **Haze lift limit** to retain
the colour and depth of the air while keeping the lit plane lighter.

Use the same camera and exposure for each comparison. First check the
player, nearby opening and skyline in grayscale. Restore colour to judge
the temperature of light and shade. Compare **Clear day**, **Morning mist**,
**Golden hour**, **Last embers** and **Blue hour** from above the deck and
in a low glide. Change one control at a time.

On the dev server, [building lines](http://localhost:5181/test/building-lines.html)
measures shade, cast shadows, reflected colour and glints. [Cloud edges](http://localhost:5181/test/cloud-edges.html)
checks the layer, pencil visibility, player distance, cloud and roof shadows in the air,
and convergence of bright and dark values.
