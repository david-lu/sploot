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

For every new or revised preset and every cloud shader change, keep visible cloud
texture confined to the boundaries between different colours. Brush marks can
break up the transition from light to half-tone or from half-tone to shadow.
Broad areas of one colour should stay smooth, even up close.

Existing presets show too much texture inside those areas. Treat visible grain
or strokes there as a defect when reviewing a look.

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
