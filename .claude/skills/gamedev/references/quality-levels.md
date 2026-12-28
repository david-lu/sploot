# Low, Medium, High, Ultra

Presets are defined in `soar/src/quality.ts` and explained in `soar/RENDERING.md`, "Rendering quality". Style belongs to the look, quality to the machine: a style preset never changes quality.

**Every level is a painting.** A painter in a hurry uses fewer, broader strokes. That is what Low is. It is not the painting with the paint taken off.

| | Give up first | Give up last |
|---|---|---|
| clouds | light samples, fine geometry, the second pigment pass | soft rims, tones pulled together, silhouette marks |
| buildings | pores, relief, rebar, far mesh | the tall wash, vertical strokes, feathered far edges |
| shadows | resolution, reach, penumbra samples | one even shade colour, a wandering outline |
| plants | number, range, wind detail | broad moss shapes and greens |
| effects | particle count, sample count | silhouette and core shape |
| post | filter samples (4 taps for the eight-sector filter), SMAA | the colours of the look |

- Same composition, mood, values and gameplay clues at every level. Low never makes enemies easier or harder to see.
- Judge Low by the same ten questions in `painting.md`. If it only passes at High, the paint was in the detail and the basics are weak.
- Medium is what most people see. Tune there first, then check Low and High.
- Ultra adds range and finer transitions, not more texture. More detail can look less painted.
- Level of detail switches by continuous cross-fade.
- A new option gets a row in Quality, a place in each preset and a description of what it costs. "Custom" must still work.
