# Light, colour and depth in Soar

From the chase camera, the player and the next opening between towers need
to read first. The lower floors should disappear into the banks before the
roofs lose their light. Against a late sun the distance can be the warmest
part of the scene.

This design draws on James Gurney’s *Color and Light* and his painting
studies. The [chapter summary](https://www.bookey.app/book/color-and-light)
gives an overview of light, materials and colour. The linked studies below
explain the observations. The formulas, limits and controls are Soar’s choices.

## What changes the picture

| Observation | Renderer decision | Check in flight |
| --- | --- | --- |
| [The ratio of direct to fill light determines contrast.](https://gurneyjourney.blogspot.com/2021/04/lighting-ratio.html) | Meter the natural light once. Apply softness, colour and direct intensity afterward. Feed the same finished light to the surface and air shaders. | Extra skylight opens the shade without an exposure change cancelling it. |
| [Different planes see different reflected light.](https://gurneyjourney.blogspot.com/2011/01/vertical-planes-in-shadow.html) | Sample the upper and lower hemispheres of the light probe. A roof sees sky, a vertical wall sees both, and an underside sees the cloud deck. **Even shadows** blends toward the roof lighting. | Compare a shaded roof and the wall below. Their relative warmth should follow the light at that hour. |
| [Contact shadows form where little indirect light can reach.](https://gurneyjourney.blogspot.com/2010/02/light-and-form-part-2.html) | Use shelter and ambient occlusion on the surface. Keep the air between a window and the camera illuminated independently. | A nearby recess stays dark. Its depth becomes less obvious through thick mist. |
| [A highlight moves independently of the diffuse light on a form.](https://gurneyjourney.blogspot.com/2010/02/light-and-form-part-1_15.html) | Evaluate the reflection against the eye and visible sun. Apply visibility, haze and then bloom. | Orbit a sunlit wall. The glint moves across it while the broad lit plane stays put. |
| [Darks change first with distance, as Gurney illustrates with James Perry Wilson’s observations.](https://gurneyjourney.blogspot.com/2009/01/james-perry-wilsons-dioramas-part-2.html) | Give shade extra lift toward brighter air. Allow a bright cloud or glint to darken toward the same air colour. | Window detail recedes before lit edges. A white crest can still stand out above the haze. |
| [A shadow in mist receives less sunlight.](https://gurneyjourney.blogspot.com/2009/12/shadowbeams.html) | Trace sunlight into the air using the city shadow map and cloud field. Keep diffuse fill under cover. | A roof over the flight path dims the mist. A shaded wall behind sunlit mist still lightens. |
| [Low sunlight changes the colour of the distance.](https://gurneyjourney.blogspot.com/2008/01/golden-hour.html) | Use the sun and sky at the current hour. Give the beam a broad forward scattering lobe. Keep sky colour, layer tint and diffuse bounce separately editable. | In **Last embers**, look toward and away from the sun. Keep warm air around the sun and cooler planes in shade. |

## Render order

1. [Picture.light](src/takram.ts) computes irradiance and exposure. Reflections
   and cloud cover on the city and in the air follow the visible sun down
   to the horizon. The city and actor shadow maps keep a minimum elevation
   of 16° for stable rooftop shadows. After metering, [sky fill](src/skyFill.ts)
   shapes the existing light probe. A broad side light turns with the sun and fades
   at the zenith. Bright cloud banks add a band around the horizon. Both leave
   the roof light unchanged as **Even shadows** moves toward 100%.
2. [Surface shading](src/shadowColour.ts) combines direct diffuse light,
   reflected fill, occlusion and specular reflection. Local and distant shadows
   borrow hue from the cloud shadow and deep shadow swatches in a 65/35 mix.
   Normalizing that mixture to unit luminance keeps the material’s value.
   The material combines character and building coverage before applying the shadow
   strength. A single watercolour wash breaks up the transition, leaving solid shade
   and sunlit paint smooth. Cloud cover follows. The physical atmosphere sets aerial brightness and sky.
   The [wall wash](src/wallAO.ts) absorbs a portion of the remaining indirect light
   on nearby concrete. The [shelter volume](src/shelter.ts) stores sky cover in red
   and signed offsets to the closest nearly axis-aligned surfaces along X, Y and Z
   in the other channels. Each instance converts those offsets back to metres.
   Check a window reveal with **Wall occlusion → AO only**. Brush marks should
   follow the sill, turn up the jamb and stay on the plaster as the camera moves.
   A covered slab keeps 54% of the indirect fill before the wall wash. Each colour
   channel transmits 1 / (1 + pigment) so even the densest joint keeps some light.
   The wash fades from 18 m to 65 m. Screen-space contacts remain independent.
   In [roof gardens](src/garden.ts), the wind bends each leaf and its shading normal
   together. Sunlight warms thin tips after the shadow maps have attenuated the beam.
   The [root shade](src/gardenShade.ts) draws once per visible garden, multiplying
   the slab colour while preserving its coverage. Check the bases of clumps on a
   parapet in **Wind garden** and **Apricot sky**. Keep the moss visible where
   the canopy shade and several root shadows overlap. The shade should stay on
   the slab as the leaves move, then recede with them by 48 m.
   [Nessa's charcoal shader](src/charcoal.ts) also shades the soldiers, their
   equipment, rooftop props and fish. The shared half-tones and soft contours
   use the light left after the cast shadow, including reflected skylight.
   On planes facing away from both sun and skylight, the shader lifts the
   paint partway toward a reference based on the open sky and full daylight.
   This lift keeps the hue of the skylight. In **Blue hour**, look for the same
   blue-violet light on the silver hair, skin, armour and cargo panels.
   The two shadow tones still shape the folds. Grain and contour ink go on
   last. In **Wind garden**, check the shawl and cargo panels in a shaded aisle.
   The imported rooftop models use a 1.8× multiplier on their linear base
   colours before lighting, shared across detail levels.
   The cloud pass preserves the same diffuse fill on all charcoal surfaces.
   It handles soldier shadows on Nessa separately so she can cast into the
   actor atlas without sampling her own shadow. Check a moving edge across
   the crown and shawl together. In **Apricot sky**, compare the shaded side
   of a cargo container and a soldier under cloud cover. The armour plates
   and recessed panels should remain distinct.
   The [building pencil](src/city.ts) draws after the opaque cloud mask has
   cleared hidden surfaces. Test strokes against the cloud front at their own
   distance so a buried window grid cannot reappear below a tower.
3. [Cloud compositing](src/cloudvol.ts) evaluates a separate sightline to
   each visible wall, puff and bank. Low sunlight can reach a downward curve
   even under heavy overhead cover. Trace through the puffs toward the sun
   and apply building shadows to that light before choosing the cloud colours.
   The horizon dips with height above the cloud sea, so high banks catch
   sunlight longer. Check the same folds at 3°, −1° and −4° with bounce off.
   [Cloud-top mist](src/cloudHaze.ts)
   integrates only the portion above the bank and below the ceiling.
   Player distance controls local density. Camera distance controls how
   much air the sightline crosses.
4. [Distance haze](src/haze.ts) can thin with world height. With **Volumetric
   height drop off** on, the density halves every **Drop-off height** metres
   above world zero. Scale distance optical depth and blur by the mean density
   along the sightline. Scale the painted tint by the density at the far end
   so low roofs keep their warm air when seen from above. The cloud-top
   integral stays independent. [Haze lighting](src/hazeLighting.ts) adds the two optical depths. Their
   relative contributions determine the scattering colour and where to
   sample light. Clouds and buildings use the same directional sky colour
   without the sun disc. **Sky colour in haze** can reduce this to neutral
   over the city before the distance tints apply. Mix the sky and tint at
   equal luminance, then restore their interpolated luminance. This keeps a
   bright gold tint from overpowering the blue sky above the launch roof.
   The height gradient colours the wall itself. The resulting pixel is the
   transmitted surface colour plus light scattered into the view. Open sky
   receives only the bank crossing because it already includes the atmosphere.
5. Resolve partial coverage, draw the transparent wisps, then apply optional
   distance blur, bloom, tone mapping and paint. Keep texture at colour
   boundaries and broad areas quiet as distant contrast falls.

**Distance and light.** The visible sun supplies the same incident light at
every distance. For the painted look, **Distant sunlight** strengthens exposed
building faces from 60 m to the start of the skyline fade. This affects direct
diffuse light before haze. Leave specular reflections dependent on the viewing
angle and let the air soften them. Compare one roof at 4 m and 3,850 m.
In daylight the distant lit patch should be lighter, with less contrast to
its shaded side. In Blue hour the sky and air carry the light.

**Shadow sensitivity is an artistic control.** At 100% the base optical
depth multiplier is 0.45. For luminance alone the darkest values can reach
1.60 before the shared lift cap. The extra lift adds equal amounts to all
three linear channels. Check the whale in **Golden hour**. Its dark fins
should keep a cool tint under the same air as the pale belly.
At 0% every surface gets the same optical depth. The city
estimates shade from luminance relative to daylight, so dark paint can
respond like shade. Clouds supply their shaded fraction before sheen.
The air uses six city shadow samples and one cloud visibility estimate
at the density-weighted centre. Thin or separated shafts can be missed.

## Review a change

**Keep the shadow at or below the value of its light.** Compare the same
material at the same distance, from the same view. Flip the light or
move the caster. Check the final grayscale pixels, including saturated
paint where the grade can change the apparent value. A distant pair
can merge as both dissolve into the air.

Tune **Ambient bounce mix** and **Local shadow depth** for a nearby reversal.
Check **Sky shadow fill** and **Sky shadow darken factor** as the surface
recedes. With **World height gradient** off, the raw sky tint can be much
brighter than the wall. Deepen the tint until the shadow reads correctly.
If the reversal appears only in mist, lower **Haze lift limit** to retain
the colour and depth of the air while keeping the lit plane lighter.

Use the same camera and exposure for each comparison. First check the
player, nearby opening and skyline in grayscale. Restore colour to judge
the temperature of light and shade. Compare **Clear day**, **Morning mist**,
**Golden hour**, **Last embers** and **Blue hour** from above the deck and
in a low glide. Change one control at a time.

On the dev server, [building lines](http://localhost:5181/test/building-lines.html)
measures shade, cast shadows, reflected colour and glints. [Cloud edges](http://localhost:5181/test/cloud-edges.html)
checks the layer, pencil visibility, player distance, cloud and roof shadows in the air,
and convergence of bright and dark values.
