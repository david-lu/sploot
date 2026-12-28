# Composition, colour roles and interface

## Composition

A Ghibli background is staged like a landscape painting. In a game the camera moves, so build places that compose from where players actually look.

- **Three planes:** a near frame (roof edge, flowers, a wall in shade), a middle subject, a far range dissolving in air. One is dominant.
- **One subject per view.** Highest contrast, crispest edge and strongest colour meet there and nowhere else.
- **Large against small:** a tiny figure against a huge cloud gives the scale. Keep big calm masses.
- **Rest areas.** At least a third of the picture has almost no marks.
- **Overlap and rhythm:** uneven gaps, uneven heights, groups of unequal size. Even spacing looks generated.
- **Leading lines:** updrafts, cloud edges and tower gaps point at the next place to go.
- The player and the next opening read first.

## Colour roles

The palettes belong to Soar's looks. This is about how they are used, never a reason to change them.

- **Value first,** then temperature, then saturation.
- Light and shade differ in temperature as well as value. Neighbouring strokes shift hue a little around the area's colour.
- Strongest colour in small amounts, at the subject.
- Danger, pickups and goals differ from the ground in value and shape, not only in hue.
- Need a new colour? Take it from the look's cloud gradient, sky or material swatches.

## HUD and menus

The HUD should look made with the same materials: ink, brush and paper (`soar/src/hud.css`, `hud-paint.png`, `hud-flourish.png`, the Black Chancery face).

- Bars are a stroke that empties, icons are brush marks of one weight, panels have a painted edge. No glass, neon gradients, glow or equal rounded cards.
- Text stays crisp and readable on bright cloud and dark wall. Paint the frame, not the letters.
- Show parts when they matter, otherwise leave the painting clear.
- One display face, one text face, a clear type scale, room for notches and thumbs on phones.
- The debug sidebar is a tool, so it stays plain. Settings that don't apply are grayed out in place, never hidden.

## Check

Without the HUD, is the mood clear? At 200 px, is the place recognisable? In greyscale, are player, goal and danger distinct?
