# Painting the frame

The target is the handling of a hand-painted Ghibli background: opaque poster colour on paper, laid with wide flat brushes while wet, finished with a few dry strokes. **The brushwork, not the palette.** Soar's looks keep their own colours.

Contents: what makes it painted, the brush by subject, building it in a shader, faults, in motion, is it a painting.

## What makes it painted

1. **Big shapes first.** A cloud bank, a tower or a roof is one readable shape with two or three values. Everything smaller sits inside those values and never breaks them.
2. **Form by planes of paint.** Light, half-tone and shade are separate mixed colours that meet, not one colour multiplied by a smooth ramp.
3. **Paint is dragged, not faded.** Where two tones meet they are pulled into each other along the form while wet: soft streaks with direction. A perfect gradient reads as airbrush. Speckle at the join reads as noise.
4. **Edges vary along one contour.** Crisp here, soft there, lost in the next stretch, a dry bristle where the brush lifted. The same edge everywhere, sharp or blurred, is the surest sign of a computer.
5. **Few marks, in the right places.** Strokes gather at turning edges, tips, contacts and the focal point. Broad areas stay quiet, with only a slight drift of hue and value from the wash.
6. **Strokes follow the form.** Down a wall, along a floor's joints, round a cloud's billow, up a stem, with the hair, along the wind.
7. **Detail is suggested.** Three dabs say "windows" and one ragged edge says "moss". Drawing every leaf, crack and rivet is modelling.
8. **Distance is less paint.** Far things get fewer, broader, softer shapes closer to the air's colour. They never get finer detail, and never a hard cut-out edge.
9. **Shade is a colour, and it's even.** Lifted, luminous and calm across floors, ramps and walls. No black, no dirty patches from light sources that are right but uneven.
10. **The hand is visible, the tool is not.** No visible tiling, equal spacing, identical dabs or screen-aligned pattern.

Ghibli puts a **clean figure on a painted ground**. Fey and enemies can have simpler, flatter shapes and clearer edges than what is behind them. That is contrast on purpose, but their hair, cloth and shade still carry brushwork.

## The brush by subject

| Subject | Painted | Not painted |
|---|---|---|
| clouds near | whole surface like neighbouring paint blended wet; lobes smudged into each other; a few light strokes on the rim | grain, thresholded dabs ("mosaic", "leopard spots"), each lobe a shaded ball |
| clouds far | silhouette dissolving into the sky on both sides of the rim | solid cut-outs, hard dabs, single bristles that read as dirt |
| sky | one broad wash in a few soft zones, faint wide strokes | banding, a perfect ramp, visible noise |
| concrete, walls | a tall wash over the whole face, medium vertical strokes over that, fine plaster only up close | photo texture, uniform grime, normal-map relief that glitters |
| far towers | one or two values, vertical pulls, feathered dry-brush edges, windows as dabs | a grid of windows, crawling thin lines |
| moss, grass | soft cushions in two or three greens, dabs where greens meet, ragged tufts at the edge | leaf noise, a flat green mask, repeated clumps |
| plants, flowers | one wash from root to tip, one brush mark per petal or leaf | alpha-card leaves with photo veins |
| cast shadow | one connected shape, an outline that wanders like a brushed one, solid inside | stair steps, perfectly straight blur, blotches |
| corners, contacts | a narrow, broken wash pulled along the joint | an even dark halo (screen-space AO look) |
| metal, glass, wet | one or two placed highlights with a dabbed edge | mirror reflections, sparkle |
| hair, cloth | long strokes along the flow, two shade tones, a few strands at the edge | satin sheen, per-strand noise |
| smoke, fire, trails | a few overlapping strokes, opaque core, dry tail, breaking into dabs as they fade | soft additive sprites, round glowing particles |
| rain, wind, wisps | tapering single strokes of varied pressure | uniform lines, streak textures |
| pencil lines | varied pressure and gaps, at open rims and creases | an even outline on everything |

## Building it in a shader

- **Displace the lookup, don't overlay a texture.** To smudge two tones, carry the light value or colour along the flow (as a mixer brush or **line integral convolution** does) and read it there. `smudge` in `soar/src/gpu/composite.wgsl` is the model. Multiplying noise onto a finished colour is an overlay and looks like one.
- **Strokes have a direction field.** Take it from the surface's tangent, gravity, the gradient of the light or the cloud's own density. Stretch marks 3 to 8 times longer than wide along it.
- **Three scales with a big gap between them:** a wash as large as the object, strokes a fraction of it, bristle only up close. Each fades out by distance before it gets near the pixel size. Mid-frequency noise everywhere is mud.
- **Break an edge with a brush, not with noise.** Shift the edge by a slow wobble, then vary its width and opacity with a bristle mask on part of its length.
- **Reuse the project's paint:** the stroke texture in `soar/src/brushstroke.ts` (red is coverage, green is thickness) and the shared `BRUSHWORK` amount, so **Picture → Brushwork** scales every mark together. Moss dabs, the plaster wash and the wall wash have their own modules. A new material should bind these before it invents a noise.
- **Keep the value.** Let strokes vary around the mean, so the area keeps its colour and the shadow order of `soar/AGENTS.md` holds. Shift hue and saturation a little along with value: varying light alone looks like dirt.
- **Lighting stays soft and grouped.** Shade from broad forms (the density field, the bent or shared normal), not from every facet or bump.
- **A full-screen filter is the last touch.** The Kuwahara pass ties shapes together at a radius of 1 to 1.5 px. It cannot make unpainted surfaces painted, and a larger radius eats the skyline.

## Faults

| It looks | Because | Do |
|---|---|---|
| airbrushed, like balls | a smooth ramp between tones | smudge the tones along the form; share the lighting slope between neighbouring lobes |
| like noise, grain, soap scum | marks are thresholded or isotropic noise | remove them; drag paint in one direction |
| like a filter over 3D | the same marks everywhere, in screen space | paint in object space, fewer marks, placed at edges |
| like a photo | high-frequency albedo, relief, specular | keep only the broad colour of the map; repaint the rest |
| like a cut-out | constant hard silhouette | vary the edge; lose it where values are close |
| blurry, not soft | everything softened equally | restore a few crisp edges near the focus |
| busy | marks on every area | clear the flats; keep marks at turns and contacts |
| dirty | dark strokes in light, grey in shade | lift the darks, tint them, group them |
| cel-shaded or posterised | hard steps with no wet join | widen and smudge some joins, keep others firm |
| plastic | an even highlight | broken, dabbed, or gone |
| muddy in the distance | detail survived the haze | fewer values, broader strokes, softer rim |
| Ghibli-coloured but still CG | the palette was changed instead of the handling | put the colours back; fix edges, joins and marks |

## In motion

- Marks **stick to what they are painted on**: object or world space, or the cloud's own coordinates. Marks fixed to the screen swim like a dirty window (the "shower door").
- Size strokes by distance in one continuous curve and cross-fade scales. No pop, no conditionals for near and far.
- Fade marks out before they shimmer. Watch at least one slow pan and one fast approach.
- Things that move can hold their strokes and let the shape change. Do not re-roll strokes every frame.

## Is it a painting?

Open the check sheet and answer each one. A "no" is work left to do.

1. **Postcard:** at 200 px, does it read as a painted landscape, with a clear subject?
2. **Squint:** three to five connected shapes, not confetti? Is the player still clear?
3. **Values:** every shadow at or below its light, shade even and never black, depth stepping back?
4. **Edges:** along one contour, can you point to a crisp, a soft and a lost stretch?
5. **Joins, at full size:** are tones pulled into each other, with neither a ramp nor speckle?
6. **Rest:** is there a large quiet area next to the worked one?
7. **Direction:** do the strokes describe the form?
8. **Odd one out:** is anything less painted than its neighbours? Look at props, VFX and the far LOD first.
9. **Colour:** did the palette stay the look's own? Compare the averages with "before".
10. **Motion:** do marks stay on their surfaces, without shimmer or popping?
