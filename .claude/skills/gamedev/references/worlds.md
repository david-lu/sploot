# Building a place

Design it as a series of paintings the player moves between.

## Order

1. **Thumbnails.** From the main approach, the landing and the way out, describe the picture in three values: what is near, the subject, the far range.
2. **One view at final quality,** painted, before widening. If that view isn't a painting, more content won't help.
3. **Big shapes:** skyline and cloud banks. Uneven heights and gaps, one landmark visible from everywhere, a clear lane to fly.
4. **Routes:** updrafts, landings, sight lines, cover. Check with real flight speed and turn radius.
5. **Surfaces:** washes, moss, wear by exposure and drip, following the building.
6. **Dressing** in groups, from a fixed seed, each layer with its own random stream so that older placement doesn't move.
7. **Life:** wind, birds, fish, soldiers with a reason to stand there, weather, sound.
8. **Budget:** measure while flying fast, not hovering.

## Techniques worth using

- Generated things follow rules with weights and exceptions. **Poisson disk** with density maps for scatter. Clusters, then gaps.
- **Modular kits** hide their joints under paint: a wash and moss that run across modules, trims at seams.
- Silhouettes carry a far tower: broken tops, setbacks, leaning parts. Shape variety beats texture variety.
- A far tier may be a painted card or a few boxes, if value, edge and colour match the near version when they cross-fade.
- The same seed gives the same world.

## Check

Fly from start to goal without a map. Look for repeated towers or stains, even spacing, seams between kit pieces, floating plants, pop-in, places you can't leave, hitches when parts stream in, and any stretch where the view stops being a picture.

City code starts at `soar/src/world.ts`, `ruins.ts`, `cityPlan.ts` and `capital.ts`. The course and gallery maps have their own.
