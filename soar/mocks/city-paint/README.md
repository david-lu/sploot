# Soar city paint studies

The game uses **A · Bank mist** with the original building and prop textures across all style presets. [View the texture study with Bank mist](bank-mist.jpg).

The gallery below preserves the original four proposals. Its **Current** skyline shows the city before the mist change.

[Open the interactive comparison](index.html) · [Watch the five camera moves](comparison.mp4) · [View the full-size board](overview.jpg)

![Two skyline views compare the current render with Bank mist and Cloud colour. A wall and a rooftop compare the current finish with Gouache and Dry brush.](overview.jpg)

## Buildings and clouds

| Direction | Treatment | Best place to judge it |
| --- | --- | --- |
| **A · Bank mist** | Strengthen the existing low mist and let window detail fade earlier. Keep the warm and cool colours for opposite views of the sky. | **Backlight** shows the lower storeys dissolving into warm air. In **Tower bases**, some of the light between cloud folds disappears too. |
| **B · Cloud colour** | Mix the local cloud shadow colour into distant vertical walls, window recesses and pencil edges. Let the colour taper off above the bank. Leave nearby walls and horizontal roof faces out of that blend. | In **Roof gardens**, follow the roof edge down the wall. The lower floors should join the blue shadows while the landing edge stays clear. Check **High glide** for towers merging at dusk. |

## Props and buildings

| Direction | Treatment | Best place to judge it |
| --- | --- | --- |
| **C · Gouache** | Lay broad warm lights and cool shadows across plaster and metal. Turn the strokes with the surface, thin the outlines and reduce sharp glints. | In **Pipes & tanks**, look for three distinct curves over one connected shadow. **Loot crate** shows how quieting the nearby panels helps the lid stand out. Large tanks can feel freshly painted. |
| **D · Dry brush** | Break up the paint with shorter strokes, stronger pencil lines and ochre wear around seams. Fade the marks with distance. | **Windows** and **Shelter** show where worn edges add character. Repeated marks on every panel can compete with small props during a flyby. |

For a more weathered outpost, try **A + D** in **Pairings**. For a subtler variation on **B + C**, the first detail worth borrowing from D would be the chipped paint on pipe flanges and exposed corners.

## Review the proposals

Open `index.html` in a browser. The gallery has 15 matched views from the game renderer at High quality. Drag the divider, use the arrow keys to change views, or select **Grayscale** to check the light and shadow shapes. In **Pairings → In flight**, look for a clear path past the player and through the first two rows of towers.

To mix the treatments in the WebGL preview, run this from the repository root with Soar's dependencies installed.

```sh
node soar/mocks/city-paint/preview.mjs
```

Open the [rooftop](http://localhost:5398/?at=866,910.4,265,15,n&cam=15,21,1) or the [cloud layer](http://localhost:5398/?at=150,397,220,-141,n&cam=-141,20,1). Both start in free flight with **A · Bank mist** and the original textures. Press **1** to cycle the atmosphere, **2** to cycle the paint, **0** to see the city before Bank mist and **backtick** to hide the labels.

The preview applies the changes in memory and disables saving game options on its own server. B estimates the cloud height once per tower from the bank beneath its centre. A wide building can cross several different cloud heights, and moving wisps have no effect on this estimate.

The [mist files](mist/) contain full visual presets for the original study. **B** and **D** remain preview options. The study settings are in [study.mjs](study.mjs).
