# Props, weapons, enemies and references

## Reference pictures

- The user's picture is the first authority. Compare side by side, same angle and light.
- Collect two kinds and keep them apart: **the real object** for proportions and parts, and **paintings** (Ghibli backgrounds, gouache studies) for how such a thing is simplified. Write down what the painter left out.
- `uv run .claude/skills/gamedev/scripts/fetch_refs.py OUT "oil lamp" --count 6` finds CC0 and public domain photos. Delete what doesn't fit.
- References are for looking. Never ship one, trace a frame, or sample a texture from it.

Before modelling, write down: proportions, the three main shapes, the two or three values, which edges are crisp and which get lost, and the one detail that identifies it.

## Shape

- **Silhouette first,** seen from the chase camera at play distance. Exaggerate what identifies it, drop the rest.
- Slightly uneven: soft corners, a lean, varied thickness. Perfect boxes and even bevels read as CG.
- Spend triangles on the outline. Rivets, panel lines and scratches become a few strokes.
- Scale is real: a door about 2.1 m, a seat about 0.45 m.

## Paint

- Bind the shared charcoal material and the project's brush, so light, shade, Brushwork and distance work like everything else.
- Two or three materials told apart by value and highlight shape, not by texture.
- Broad wash over the object, a few strokes along its form, darker wash in the joints, one highlight.
- **Scans and photo textures** are raw material: keep the form, reduce the mesh, repaint the albedo to flat washes, drop the normal map or keep it very weak. Match the values of what stands beside it.
- Set it on the ground with a painted contact, and moss or dust where it has stood for years.

## Weapons, enemies, hands

- Moving parts are separate, with pivots on the real axis.
- A type of enemy reads by silhouette and pose alone, in shade, at fighting distance.
- A telegraph is a clear shape change first, then colour and light.
- Grips touch and don't pass through: solve wrist and fingers against the object's surface. Simple, well-posed hands beat detailed ones.
- NPCs keep their own turn speed: see `animation.md`.

## Check

Near, at play distance and as a far LOD, in one bright and one dark look: does it sit in the picture as if the same painter did it on the same day?
