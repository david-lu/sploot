# Light, surfaces, weather and effects

Everything here serves `painting.md`. The usual realism toolbox (PBR detail, scans, ray traced reflections, film grain, lens dirt) pulls away from the goal: borrow its structure, not its surface.

Contents: light, surfaces, clouds and sky, plants, rain and water, effects, characters, post, dressing, where the code is.

## Light

- One **key light** per view and one family of shade. Light is a big shape with a warm side and a cool side, in the look's own colours.
- Read the scene in **three values**: light, half-tone, shade. Then sky and accents. If greyscale shows seven, group them.
- **Shade is even.** The same rule for every face that sees the sky, whatever its tilt. A physically split light model was tried in Soar and rejected as dark and uneven.
- Bounced light is one soft tint, not visible pools. Don't let traced light add patches near the camera.
- Contacts get a painted wash along the joint. Screen-space occlusion stays faint.
- **Air carries depth.** Darks lift first, contrast goes before colour, lower floors dissolve before roofs. Planes should separate like layers of scenery.
- A glow is a broad, soft wash round the sun, not bloom on every bright pixel.

## Surfaces

- Albedo is a mixed colour with a wash across the whole object, not a photo. Keep a map's average and its largest shapes only.
- Roughness and metalness steer where one highlight goes. The highlight has a dabbed edge.
- Relief from normal maps only up close and weak. Far away it turns to glitter.
- Wear, rust and dirt are a few placed strokes at seams and drips with a reason, never a uniform layer.
- Give how a material takes shade as a **property any material can set** (`soar/src/shadeResponse.ts`), not a special case for one.
- Repetition: vary the wash per object by its position. Never two identical stains in view.

## Clouds and sky

`soar/AGENTS.md` is binding here: smudge near, dissolve far, marks on the rim at every distance, each puff its own softness.

- Shade from the shared density field, so lobes flow into each other. Giving small puffs their own normals broke that before.
- Volume comes from few large tones and overlapping silhouettes.
- Check from below, from above and inside.

## Plants

- One plant is one gesture: a stem, a few leaves, each a single brush mark with a wash from root to tip.
- Colour comes from the moss at the root, so the bed is one shape. Flowers are the accents: few, grouped.
- Wind moves the clump first, then the tips. Strokes stay on the leaf.
- Far away: broad green dabs on the ground, no thin blades.

## Rain and water

- Rain is a few tapering strokes at varied weight, plus softer air. Wet ground is darker with broken, vertical reflections of big shapes.
- A puddle shows the sky's colour in dabs, never a mirror.

## Effects

Effects are where painted games most often turn back into CG. Paint each as a small sequence of drawings:

- **Shape first:** a clear silhouette with one direction, readable in a single frame. Opaque core, two or three tones, a dry ragged edge.
- **Timing like hand animation:** full size within a few frames, hold, then break into separate dabs that shrink. Don't fade everything's alpha together.
- **Smoke** is lit with the clouds' tones and smudge, so it belongs to the sky. Big puffs with small satellites.
- **Fire and flashes** are two or three flat hot colours with brush tips. Additive glow only for one or two frames.
- **Trails, wind and updrafts** are ribbons with a pressure curve: thin, thick, dry tail. Gaps are good.
- **Sparks** are short strokes along their velocity, few, of unequal length.
- **Impacts and debris:** a star of dry strokes, chips as flat dabs, dust as one low wash.
- An effect must not hide the player, the next opening or an enemy's warning.

## Characters

- Clean silhouette and clear value against the background, then hair and cloth in long strokes. Two shade tones with soft contours.
- Faces stay simple. No pores, no wet eyes, no subsurface show.
- Same light and shade colours as the world, or the figure looks pasted on.

## Post

- The paint filter, tone curve and antialiasing already exist. Add nothing to hide weak paint.
- Off the table without a request: film grain, chromatic aberration, lens dirt, strong vignette, sharpening, heavy bloom, paper overlay fixed to the screen.

## Dressing

- Ask who lived here and what weather and time did. Place groups with overlap: one large, a few medium, small traces.
- Leave most of a roof quiet. One worked corner beats clutter all over.
- Nothing blocks a landing, a path or a line of sight.

## Where the code is

| Part | WebGPU | WebGL and shared |
|---|---|---|
| clouds and their smudge | `src/gpu/cloud.wgsl`, `composite.wgsl`, `air.wgsl` | `src/cloudvol.ts`, `cloudGradientShader.ts` |
| buildings, moss, plaster | `src/gpu/materials.wgsl`, `mesh.wgsl`, `distantPaint.wgsl` | `src/plaster.ts`, `moss.ts`, `wallAO.ts` |
| pencil | `src/gpu/pencil.wgsl` | `src/city.ts` |
| characters, props, animals | `src/gpu/mesh.wgsl` | `src/charcoal.ts`, `animalPaint.ts` |
| sky, horizon | `src/gpu/horizon.wgsl` | `src/paintsky.ts`, `skyGradient.ts` |
| paint filter, grade | `src/gpu/grade.wgsl` | `src/takram.ts` |
| effects | `src/gpu/mesh.wgsl` | `src/effects.ts` |
| stroke texture, Brushwork | | `src/brushstroke.ts` |

Paths are inside `soar/`. For Monet and Sploot the strokes themselves are the renderer: brushes and presets in `src/brushes/`, guide in `docs/demo.md`. There, the size, direction and layering of the splat strokes do this job.
