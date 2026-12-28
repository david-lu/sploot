---
name: gamedev
description: How to make Soar, Monet and Sploot look, move, sound, play and run better, with one goal above the rest - every frame must look like a hand-painted Ghibli background (its brushwork and painterly handling, not its colours). Use for ANY change that can alter the picture - shaders, light, shadow, clouds, sky, haze, buildings, moss, plants, props, characters, VFX, particles, LOD, post-processing, HUD - and whenever something looks flat, plastic, CG, noisy, airbrushed, blocky, empty, cheap or "AI made". Also for new worlds, props, enemies or effects, stiff or floaty motion, game feel, combat, level design, sound, quality presets, and low fps, stutter, memory or loading.
---

# Gamedev, painted

## The goal: a painting you can fly through

**Every frame of this game must look painted by hand with a brush, the way a Studio Ghibli background is.** Not a 3D scene with a painterly filter, not realism with softer edges. If someone pauses anywhere, the still should pass for gouache on paper.

- **Take the brushwork from Ghibli:** big simple shapes laid in first, wet washes, dry-brush marks where they count, edges that go from crisp to lost, quiet areas beside worked ones, detail suggested rather than modelled.
- **Do not take the colours.** Soar has its own palettes, one per look, made by the artist. Never shift hue, saturation or grading "to look more Ghibli". A change in handling keeps the average colour of every area where it was.
- **It outranks realism, detail and effects.** When a technique is physically right but reads as CG, paint wins. When a cheaper version looks more painted, take the cheaper one.
- **It applies to everything on screen:** clouds, concrete, moss, a missile trail, a muzzle flash, a loot crate, the far LOD and the HUD. One unpainted thing breaks the picture.

**Read [references/painting.md](references/painting.md) before any work that changes the picture.** It says what the brushwork is, how to build it in a shader, and how it goes wrong.

Before showing a visual change, answer this in words: *what in this picture could only have come from a brush, and what still looks like a computer made it?* If the second answer is something you added, it isn't finished.

## The project's own rules come first

| Read | For |
|---|---|
| `soar/AGENTS.md` | shadow values, cloud texture by distance, light and haze as one system. Binding |
| `soar/RENDERING.md` | render order, why each step is there, "Review a change" |
| `soar/README.md`, "The painted look" | what every Style control does |
| `soar/OPTIMIZATIONS.md` | switches, measured gains, how to measure |

Where this skill and those files disagree, they win. Soar draws with **WebGPU by default**: the WGSL in `soar/src/gpu/` is what players see. Change the GLSL twin too, or say that WebGL was left behind.

## Loop

1. **See it.** Photograph the running game (below). Never judge from code. For a glitch in the user's screenshot, crop it and say which thing you mean before investigating.
2. **Name the fault as a painter would:** "the shade on this wall is one airbrushed gradient", "every edge is equally sharp", "the marks are noise laid on top". Then find it in `painting.md` or `recipes.md`.
3. **Find the mechanism.** Prefer one general rule or per-material property over a special case, and one continuous function of distance over near and far overrides. After two or three tries that only move constants, stop and rethink.
4. **Work in a painter's order:** big shapes and values, then edges, then the wash inside each shape, then a few marks, then small detail. Marks on weak values never help.
5. **Change one thing,** behind a control or switch, so both can be compared. Controls that don't apply are grayed out, never hidden.
6. **Check it as a painting,** still and moving: the check sheet, then `painting.md`, "Is it a painting?".
7. **Check the cost,** then make it cheaper: `references/optimization.md`.
8. **Look for damage nearby:** other looks, toward and away from the sun, close and far, Low quality, the course and gallery maps.

Ask only when the answer changes the work and the project can't supply it. If the user dislikes a result, ask which part, and for a painting that shows what they mean, instead of guessing again.

## Photograph and compare

From the repository root:

```sh
S=.claude/skills/gamedev/scripts
SHOTS=$(mktemp -d)                                # outside the repository
node $S/shots.mjs $SHOTS/before                  # then make the change
node $S/shots.mjs $SHOTS/after
uv run $S/compare.py $SHOTS/before $SHOTS/after $SHOTS/compare
uv run $S/paint_check.py $SHOTS/after $SHOTS/check
```

- `shots.mjs` runs its own server and browser and leaves the user's settings alone. `--looks "Clear day,Last embers"`, `--only skyline,wall`, `--quality Low`, `--renderer webgl`, `--time`, `--soar DIR` for another checkout. Loading the city takes most of a minute, each view a few seconds, so ask for all views and looks in one run. Views of your own: `--views FILE`, with positions from **Debug → Copy position**.
- `paint_check.py` puts colour, values, squint, postcard and full-size crops on one sheet. **Open the sheets and look.** The numbers from `compare.py` only say how much changed.
- `grid.py` lays one view from several folders side by side, with `--crop`.
- Birds, wisps and enemies differ between runs. Compare two unchanged runs first to know the noise.
- A still hides shimmer. For anything that touches marks, also watch it while flying and turning.

## Which reference to read

| Complaint or request | Read |
|---|---|
| **anything that changes the picture** | **`references/painting.md`, always** |
| a common complaint with a known starting point | `references/recipes.md` |
| light, shade, materials, clouds, plants, rain, VFX, post | `references/graphics.md` |
| composition, colour roles, HUD, menus, fonts | `references/art-direction.md` |
| new place, skyline, course, level | `references/worlds.md` |
| prop, weapon, enemy, character, reference picture | `references/objects.md` |
| stiff, floaty or snapping motion | `references/animation.md` |
| boring, confusing, unfair, weak combat | `references/design.md` |
| missing, cheap or wrong sound | `references/sound.md` |
| Low to Ultra, what each keeps | `references/quality-levels.md` |
| low fps, stutter, heat, memory, loading | `references/optimization.md` |

## Rules

- Ask before changing story, layout, the art direction or a preset's colours.
- Never trade away the paint for speed without saying so. Lower quality means fewer or broader strokes, never bare CG.
- Learn from Ghibli paintings by looking. Never ship, trace or sample frames, artbook scans or characters as assets.
- Use only assets with a licence that allows it, and record source and licence. Photographic textures and scans must be repainted before they appear.
- New sounds are real recordings, not generated noise.

## Report

Say what looked unpainted, what changed, before and after pictures, frame time before and after, what was tried and dropped, and what a person still has to judge. Name what you didn't check: other looks, WebGL, long flight, other hardware. Never call it perfect.
