# The goal: a painting

Every frame must look painted by hand, the way a Studio Ghibli background
is. Take its brushwork: big simple shapes, wet washes, tones dragged into
each other, edges that run from crisp to lost, a few dry strokes and quiet
areas between them. Do not take its colours. Each look keeps its own
palette, and a change in handling keeps the average colour of every area.

This outranks realism, detail and effects, and it covers everything on
screen, including props, effects, distant meshes, Low quality and the HUD.

Before changing the picture, read
[Painting the frame](../.claude/skills/gamedev/references/painting.md). It
covers the brushwork for each subject, how to build it in a shader and the
questions to ask of the result. The rules below are specific to Soar and
win where the two disagree. To photograph a change, see
[Review a change](RENDERING.md#review-a-change).

# Shadow values

A shadow must never have a higher value than its light. Compare the same
material, view and depth with and without light reaching it. This applies
to shaded faces, cast shadows and cloud folds. Keep this ordering through
bounce, sky colour, both layers of haze and the final grade. A fully
obscured pair may converge to the same value. Check the final pixels in
grayscale, including grazing light, dark paint and a bright sky behind it.

Tune the existing preset controls first. Check ambient bounce and local
shadow depth up close, sky fill and darkening in the distance, and the
haze lift limit through both layers. Preserve the artist's controls.

# Cloud texture

Cloud texture depends on distance. Check every new or revised preset and
every cloud shader change both up close and from far below.

Up close, keep the dabs off the colour boundaries. The whole surface
carries a subtle painterly texture instead, like neighbouring paint blended
while wet. Each soft stroke shifts hue, saturation and value a little.
Varying the lighting alone is not enough. Visible grain, speckle or
hard-edged marks up close are a defect. Large patches of stronger colour are
a defect too.

Brush strokes leave the silhouette at every distance. Up close they cover
fewer stretches of the rim with a lighter touch. Never remove them.

The farther a cloud is, the softer it gets. Its silhouette fades into the
sky on both sides of the rim, and the marks at its colour boundaries run
into each other. Compare it with photographs of real cumulus seen from
below. A distant cloud should never read as a solid cut-out or a blocky
outline. Hard-edged dabs and single bristles on a distant cloud read as
dirt.

Blend one shade into the next as a painterly smudge: soft streaks of
neighbouring paint pulled into each other. A smooth, airbrushed gradient
between two shades makes each lobe read as a ball. The smudge must never
add a hard boundary. Specks, grit, rings, thin lines and hard-edged
patches inside a cloud are defects. Check a view looking down on the low
deck as well as one from below.

Each puff has its own softness. Render from it. A soft puff is thin and
translucent toward its rim, with a wide wash and blended marks. A firm one
has a crisp rim and keeps its marks. Do not replace it with a world-space
pattern.

Vary the softness and the brushwork so the cloud looks natural. Along one
rim, some stretches fade widely, some stay nearly crisp and some keep a
shorter dry stroke with its bristles. Noise that eats holes into the cloud
reads as soap scum. Keep the marks fixed on the cloud as the camera pans.

# Lighting and atmosphere

Use [Light, colour and depth in Soar](RENDERING.md) for the render order,
visual checks and the observations behind them. Review values in grayscale
and colour temperature in the full image.

Treat diffuse light, cast shadows, specular reflections, distance haze and
cloud-top mist as one lighting system. Changes to one need a check against
the others. Light the air with the same sun, skylight and shadow casters as
the world. Keep light scattered into the view separate from the light that
reaches the eye from a surface. Attenuate highlights along with diffuse paint.

Keep building shadows in the same colour family as the shaded cloud banks.
Preserve differences in value so the city still reads against the clouds.
Check the same skyline toward the sun and away from it. Haze over the city
should pick up the same directional sky colour as haze over the clouds.
In daylight, keep distant sunlit faces luminous while their contrast with
shade decreases. Check both sides of the same building before the skyline fades.

Shadows are more sensitive to haze than lit planes. Let their darks lift and
their contrast recede sooner, in both distance haze and cloud-top mist.
Keep this separate from the shadow cast into the air itself, which reduces
direct scattering while diffuse skylight still fills the volume.

Review actual gameplay views at cloud level and above it, in daylight, low
sun and dusk. Keep the player silhouette clear, group values by depth and
preserve the warm/cool relationship of light and shade. Check that distant
contrast recedes smoothly and that extra shadow lift never reverses those
value relationships. Keep the height and player-distance controls independent.
