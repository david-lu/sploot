# Recipes: complaint to first moves

Soar's controls are in the `?debug=1` sidebar and described in `soar/README.md`, "The painted look". Try a control by hand first: if it fixes the picture, the job is a preset value, not a shader. Change one, photograph, compare. Don't save a changed preset without asking. Values below are what the presets use today, so check them before relying on them.

| Complaint | First moves, in order |
|---|---|
| **looks CG, "not painted"** | check sheet, find the least painted object. Usual order: smooth ramps, then uniform edges, then photo texture, then glints. **Picture → Brushwork** at 0 % and 200 % shows which surfaces have no paint at all: those that don't change |
| clouds look airbrushed, like balls | **Blend overlaps** up; smudge the tones along the form. In code: shape the flow carry in `smudge`, share the density slope between lobes |
| clouds look noisy, spotted | lower **Texture strength**; remove thresholded marks near the camera. Blending comes from dragging the cloud's own colours, not from marks |
| distant clouds are cut-outs | soften with distance on both sides of the rim: the puff's own softness, **Edge softness**, **Distant cloud contrast** |
| cloud rims all alike | **Bleed width jitter**, **Wash variation**, **Edge size jitter** up; some stretches stay crisp |
| walls look like photo concrete | keep the broad colour, fade pores and relief sooner; **Wash width** and **Wash strength** for the tall wash; vertical strokes on top |
| tower edges look razor sharp | feather the silhouette with dry strokes in `distantPaint.wgsl`, more with distance |
| shade is dark or patchy | one rule for every face: **Facade bounce**, **Even shadows**, **Local shadow depth**. No new fill light, no per-source tint |
| shadow edges look computed | **Watercolour shadows** on, **Shadow wash strength**, **Dab size**, **Dab variation**; the outline wanders, the inside stays solid |
| shadow brighter than its light | `soar/RENDERING.md`, "Review a change" |
| corners look like a dark halo | painted **Wall AO**, **AO brushwork**; keep **Ambient occlusion** (screen space) low |
| flat, no depth | value steps between near, middle and far; haze that lifts the darks first; warm light against cool shade within the look's own colours |
| too grey in the distance | haze takes its hue from the sky behind it: **Sky colour in haze**; less density before more contrast |
| sparkle, glitter | specular to a few dabbed highlights (**Specularity**); fade relief; no sharp normals far away |
| thin lines crawl | fade or widen them with distance: **Pencil distance**, **Line width** |
| pencil looks like an outline shader | **Sketchiness**, pressure and gaps; only open rims and creases |
| moss or grass looks like noise | bigger cushions in two or three greens, dabs only where greens meet, ragged tufts at the edge |
| explosion or trail looks like game VFX | see "Effects" in `graphics.md` |
| a prop stands out | bind the shared charcoal material (`soar/src/charcoal.ts`), bring its values into the scene's range, drop the photo maps |
| LOD pop | cross-fade over distance, keep the same colour and value between levels |

## Motion and feel

Starting points, to be tuned by playing.

- **Spring for weight:** `velocity += ((target - value) * stiffness - velocity * damping) * dt; value += velocity * dt`. For one overshoot and a settle, `damping = 1.1 * sqrt(stiffness)`. Position about 1500, rotation about 1100, camera shake about 420. Step it at a fixed rate (Soar flies at 120 Hz).
- **Impacts** add velocity to the spring on the event's frame. They don't set a pose.
- **Heavy swing:** answers in the frame of the press, wind-up 0.25 to 0.35 s, strike 0.12 to 0.16 s speeding up into the hit, recovery 0.35 to 0.5 s with the next press buffered. Light weapon: wind-up 0.10 to 0.15 s.
- **Hit stop:** 40 to 60 ms light, 80 to 120 ms heavy, for attacker and target.
- **Jump:** gravity 1.5 to 2 times stronger falling, coyote time 80 to 120 ms, jump buffer 100 to 150 ms.
- **Shake:** 100 to 200 ms, falling to zero, with an off switch.
