# Painting a scene in sploot

[Open the demo](https://www.gsploot.com/) · [Run locally](../README.md#run-locally) · [Library reference](reference.md)

The [demo](https://www.gsploot.com/) opens on the wharf in eggman’s Utrecht canal, with charcoal strokes and warm haze in the distance. The **Gaussian splat / Gaussian sploot** switch lets you compare the original scene with the painting at any point. Click **?** beside a setting for help.

## Open a scene

Use the panel at the top left to pick a sample, open a `.ply`, `.splat` or `.spz` file, or paste a URL. You can also drop a file onto the picture. For SOG, paste the URL of `meta.json` or `lod-meta.json` so the viewer can fetch the textures.

Each sample has a thumbnail of its opening view in `public/thumbs/`. If a thumbnail is missing, the picker can show the last view saved in this browser.

Alongside Utrecht, the picker offers a path through a ginkgo grove (≈1.2M splats by default), [Autumn at Cobb Cave](https://superspl.at/scene/0d2b285b) by whitephoenixstudios, sunrise on Ko Yao Yai beach, the Roman ruins of Jerash in Jordan, splatmania's Cyborg girl and eggman's Van Gogh sunflowers display in Sydney.

Cobb Cave loads all 5M splats together (59.6 MB), so devices with a smaller splat budget can't open it. Cyborg girl also loads in one piece (200k splats, 4.8 MB). The other samples stream at multiple levels of detail.

For streamed scenes, **Detail** selects the resolution. The default is the finest level that fits within 1.5 million splats and the device budget. Try a coarser level if the scene runs slowly. You can also set **Rendering → Resolution** to ½ or raise **Stroke limits → Thin tiny strokes**.

### Scene links

Paste a direct file URL or use a link from one of these sites.

- **SuperSplat**: `superspl.at/scene/<id>`, opened where SuperSplat's own viewer starts.
- **Polycam**: `poly.cam/capture/<id>` or `poly.cam/explore/capture/<id>/<name>`, for Gaussian splat captures (Y-up, set for that scene).
- **Hugging Face**: a file's page (`…/blob/main/scene.ply`, in a model, dataset or Space), opened from `…/resolve/…`.
- **GitHub**: a file's page (`github.com/<owner>/<repo>/blob/<branch>/<path>`), opened from raw.githubusercontent.com, or, for a file kept in Git LFS, media.githubusercontent.com.

StorySplat and SplatMart don't let other sites read their scenes, so their links say so instead of opening.

If your capture appears upside down, toggle **Scene is Y-down**. The reference 3DGS trainer uses Y-down. For Y-up files, add `&up=y` to a link that uses `?url=`.

Try these scenes from the antimatter15/splat sample set on Hugging Face with the local server running.

```
http://localhost:5173/?url=https://huggingface.co/cakewalk/splat-data/resolve/main/train.splat
http://localhost:5173/?preset=impressionist&url=https://huggingface.co/cakewalk/splat-data/resolve/main/plush.splat
```

| URL parameter | What it opens |
| --- | --- |
| `?scene=ginkgo` | The ginkgo grove |
| `?url=https://example.com/scene.ply` | A remote capture |
| `?lod=0` | The finest level of a streamed scene, if it fits |
| `?mode=splat` | The original Gaussian splats |
| `?preset=watercolor` | A [built-in style](#built-in-styles) |
| `?sky=venice` | A panorama for this visit |

## Camera controls

Drag to look around in a window. Press **Tab** or **F**, or click the fullscreen button, for FPS-style controls. Move the mouse to look around without holding a button. Press **Tab** or **F** again to exit. **Esc** releases the mouse. If the browser denies pointer lock, mouse look still works until the cursor reaches the edge of the screen. Tab still moves between controls when the panel has focus.

Move with **WASD** or the **arrow keys**. Hold **Shift** to speed up or **C** to slow down. **Walk** keeps movement level. **Fly** moves along the line of sight. Use **E** to rise and **Q** to descend in either mode. Scroll to move forward or back. Right-drag or Ctrl/Cmd-drag to pan. On touchscreens, drag with one finger to look, pinch to move or drag two fingers to pan.

Open **Camera** at the bottom left to change between Walk and Fly. **Drag, idle** and **Drag, moving** let you choose how dragging works in each case. **Look** turns towards the drag. **Grab** moves the picture with your pointer. The browser saves both preferences.

**Move speed** (0.1×–100×) affects keys, scrolling and panning together. The demo [chooses a starting speed](reference.md#camera) for each scene. You can also edit the lens, roll, position, rotation, target and distance, then copy a link to that view (`?cam=x,y,z,yaw,pitch,roll,mm,distance`).

For a third-person character who can walk, jump and collide with the scenery, open the same scene in [Monet](../monet/).

## Paint and adjust the scene

1. **Pick a preset.** Type in the **Preset** menu to search. Try **Pencil** for fine lines or **Watercolour** for soft washes.
2. **Choose a brush.** Under **Brush**, click the swatch on **Otherwise** to open the [brush library](#brush-library). Choose **Brush Settings** to change the mark.
3. **Mix brushes.** Use **+ Add rule** to match splats by shape, opacity, colour, screen angle, screen size or a random value. For example, *pencil when ratio > 10* applies the pencil head to long, narrow splats. The first matching rule wins. Drag the grip to reorder rules.
4. **Adjust colour.** Under **Effects**, the preset menu shows the active stack or **Preset…** after edits. Pick a thumbnail to replace the stack or use **+ Add effect** to keep the current effects. Drag the cards to reorder them or click **fx** to disable one.
5. **Add depth.** Turn on **Volumetric** and click the gradient to add a keypoint. Lower the opacity near the lens to hide clutter, or tint distant splats to add haze.
6. **Finish the painting.** Use **Rendering → Fill gaps** where paper shows through, or **Crease shading** to darken corners. Under **Simplify**, try **Merge splats** for bolder strokes or **Smooth colour** to even out blotches.

Drag a number up or down to adjust it. Hold Shift for larger steps or Ctrl/Cmd for finer ones. Click to type or Alt-click to restore a default.

### Brush rule blocks

In Sploot and Monet, open **Brush** and choose **+ Add rule**. The blue menu picks what to test. Click **>** or **<** to flip it, then drag the number or click to type.

To paint a random sample of large, nearly horizontal splats, try this rule.

1. Choose **random** and leave the comparison at **> 0.7**. Each splat keeps its number, so roughly 30% qualify even as strokes animate.
2. Choose **+ group**. The group starts with **screen angle < 15° OR screen angle > 165°**. This catches both sides of horizontal. Angles run counter-clockwise from 0° to just under 180°, with vertical at 90°.
3. Below the purple group, choose **+ condition** and select **screen size > 20px**. This measures the splat’s long axis before the brush changes its size.

<img src="brush-rules.png" alt="Pencil head when random exceeds 0.7, the angle is below 15° or above 165°, and the size exceeds 20 pixels" width="333">

Click **AND** or **OR** to switch between requiring both tests and accepting either one. AND runs first. Purple groups act as parentheses. **Group all** wraps the blocks at that level, and **Ungroup** removes the parentheses while keeping the blocks. Drag a grip to move a block. With the grip focused, use ↑ or ↓ to reorder, → to move into a neighbouring group and ← to move out.

With screen tests active, percentages count scene splats whose centres are in view. They update when the camera stops. Here, 12% of those splats pass all three tests. With no screen tests, the percentages cover the whole scene.

### Color grading

Open **Effects → + Add effect → Color grading**. The menu inside the card starts at **Neutral**. Try **Pastel gouache** for lavender shadows, **Teal & orange** for warm light against cool darks, or **Moonlight** for a night scene. Use the arrows to compare grades. The card keeps your **Mix** setting and leaves the other effects alone.

Click any of the five swatches to change the colour at that brightness, from black on the left to white on the right. **Palette** controls how strongly these colours replace the original ones. **Mix** blends the entire grade with the incoming picture.

![The fifteen grading choices on eggman’s Utrecht canal with the Mixed brush preset](color-grades.jpg)

Drag a wheel toward a colour to tint the shadows (**Lift**), midtones (**Gamma**) or highlights (**Gain**). Drag the number below a wheel to adjust all three channels together. Double-click the wheel to reset it. For precise adjustments, open **RGB channels**. Editing a look changes the menu to **Custom**. Save the scene preset or share the link to keep the values.

### Surface blur

Select **Effects → + Add effect → Surface blur** to soften fine brush texture while keeping edges sharp. Start with **Radius** at 4 px and **Threshold** at 40. Increase Radius for broader areas of smooth colour. Lower Threshold if outlines soften, or raise it if too much detail survives. Reduce **Strength** to bring back some brush texture. Click **fx** to compare with the original.

Card order matters. Put Surface blur above a contrast adjustment to smooth fine variations before the adjustment brings them out. Put it below to protect the edges the adjustment creates.

### Animation

Sploot and Monet animate brush strokes at 6 fps by default. Turn off **Animate strokes** to keep them still.

In **Animate**, **Turn**, **Move** and **Size** each have a **Screen** or **Object** switch. The demos start all three at ±0.4 CSS px in Screen mode. Move shifts the centre along and across the stroke. Turn and Size measure how far the tip on the longer axis moves, so a large sky stroke turns through a smaller angle and changes size by a smaller percentage. Each setting applies independently from the original pose. Object mode uses degrees for Turn, a percentage of stroke width for Move and a percentage of stroke size for Size. Switching back restores the amount you set in that mode.

### Background

Choose a paper **Colour** or a **Sky**. Use the scene's own sky, pick one of 20 panoramas from [Poly Haven](https://polyhaven.com/hdris), or import an equirectangular `.hdr`, JPEG, PNG or WebP panorama. You can also drop a panorama onto the picture. Adjust **Exposure** in stops and **Rotation** in degrees. Grain and **Fill gaps** work with any background.

For SuperSplat scenes without sky splats, the scene sky can use the background colour from `settings.json`. The browser remembers the background for each scene, including exposure and rotation. Imported files and skies chosen with `?sky=` last only for the visit.

## Save or share

- **Save a preset.** Select **+ New preset…** and name it. Use **Save** to update it in this browser. Presets include brushes, animation, effects, volumetric settings and simplification. Camera, Background and Rendering stay separate.
- **Save a PNG.** Click the camera button at the bottom right to save the current view at full canvas resolution.
- **Share a link.** The link button copies the scene, view and appearance. Local scene files can't travel in a link. Send the file separately or host it and open its URL before sharing.
- **Export settings.** Save a JSON file to transfer settings and brush masks to another browser. The scene and view stay separate.

Shared links store the scene, detail, mode and camera in `scene` or `url`, `lod`, `mode` and `cam`. The `look` parameter stores the remaining visual changes, including background and shading. Opening a link leaves your saved presets and device performance settings intact.

## Brush library

Open the swatch on a rule or **Otherwise** in Sploot or Monet. Search by name or group, then click a brush to use it. The preview shows one tip and a short stroke drawn with the scene renderer. The scene updates while you edit.

**Brush Settings → From Gaussians** has three independent sliders for each brush. **Color** samples the rendered scene around each splat. **Opacity** brings in the splat’s own opacity and soft edges. **Shape** aligns the stroke with the projected splat and matches its size.

In **Shape details**, set **Length** and **Width** independently. At 100% each matches the projected splat. At 200% it doubles that dimension. Alt-click a value to follow Shape again.

**Pencil head** puts down a small round dab with a grainy graphite edge. Opacity and Shape start at 100%, so long splats stretch the dab along their own axis. Lower Shape to use the brush’s proportions, angle and bend. Lower Opacity to bring back the multiplier and curve in **Paint**.

For **Pencil head**, **Scratch** and **Crosshatch**, turn on **Paint → Detail inside strokes** to adjust **Paper grain** and **Pencil streaks**. Grain breaks up the pigment in small flecks. Streaks run along the bend of each mark.

<img src="brush-library.png" alt="Searchable brush library with tip and stroke previews" width="42%"> <img src="brush-settings.png" alt="Brush Settings with texture controls and a live preview" width="42%">

- **+ Tip** imports PNG, JPEG or WebP images. A transparent cut-out uses its alpha channel. An opaque image uses dark ink on white. Use the tip selector under **Brush Tip Shape** to change just the tip and keep the other settings.
- **+ Texture** imports a repeating pattern. Lighter pixels let more paint through. Use **Invert** for the opposite effect. **Protect texture** keeps the pattern when you switch brushes.
- **Import ABR** loads a Photoshop brush library. You can also drop ABRs on the scene, or drop images and ABRs in the brush panel. Drop an image in **Texture** to use it as a pattern. The first imported brush becomes active.
- **Brush Settings** groups tip geometry, shape dynamics, scattering, texture, dual brush, colour dynamics, transfer, brush pose and paint. Uncheck a group to compare the result while keeping its values. Drag the angle dial or the value fields. Click a value to type it and Alt-click to reset it.
- **Save as brush…** adds a copy to **My brushes** in this browser. **Reset** restores the selected brush's saved values. The scene preset menu saves the entire look. **Export settings** includes the masks in use, so another browser can open that look without importing the source library. Prefer a settings file for large masks, which can exceed link or browser storage limits.

The library uses IndexedDB per site. Imports stay on the device. The 18 original brush choices retain their ids, so existing rules, presets and links can still use them. Hard round and Soft round share a computed tip.

### Photoshop compatibility

The controls follow Adobe's [Brush Settings panel](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/display-brush-panel-brush-options.html) and [texture and dual brush controls](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/textured-and-dual-brush-settings.html). Sploot paints projected 3D splats. Size follows each splat, so a Photoshop diameter in pixels has no fixed screen equivalent. At zero spacing, one mark stretches over the splat. Positive spacing lays dabs along it. Spacing and count share a limit of 16 primary dabs per splat. Dense brushes can cost more to render.

Pen pressure follows splat opacity. **Brush Pose** supplies static pressure, tilt, rotation and wheel values. With pose disabled, controls requiring tilt, rotation or the wheel use full strength. Fade restarts on each splat. There is no live tablet path, stroke smoothing or Mixer Brush simulation. Bristle, erodible, wet edge, dual tip and blending effects are approximations.

The importer uses [ag-psd](https://github.com/Agamnentzar/ag-psd/blob/master/CHANGELOG.md) to read ABR versions 1, 2, 6, 7, 9 and 10. It maps sampled and computed tips, embedded patterns and supported settings. It reports missing samples, unsupported mappings and failed imports in the panel. Individual files and the ABR decoder each have a 256 MiB limit. Masks are reduced to at most 512 pixels on the longest side. Some files may have unreadable entries.

## Built-in styles

All built-in styles use **Vivid**, the default Effects preset. It contains just Utrecht’s two Hue / saturation adjustments. **All colours** adds +0.30 saturation and +0.12 lightness. **Blues** then lowers saturation by 0.12 and raises lightness by 0.23.

Choose a style in **Preset** or pass its key to `viewer.setBrush()`. Try `?preset=watercolor` in Sploot or `?style=pencil` in Monet to override a scene’s opening look. A viewer created without a brush uses `defaultBrush`.

| Style | Preset key | Brushwork |
| --- | --- | --- |
| Mixed | `mixed` | Splats below 20% opacity disappear. Watercolour covers those from 20% to under 40%. Of the rest, splats longer than 2.5:1 get dry brush strokes and the others get charcoal-textured oil strokes. |
| Impressionist | `impressionist` | Charcoal grain breaks up bright splatter strokes. |
| Splatter | `splatter` | Scattered ink marks. |
| Watercolour | `watercolor` | Soft washes with dark edges. |
| Ponyo | `ponyo` | Coloured pencil strokes follow each splat’s projected direction. Splats below 12% opacity disappear and those from 12% to under 40% add soft shading. |
| Pencil | `pencil` | Lines on long splats, crosshatching on round ones and scratches in between. |
| Dry brush | `dryBrush` | Streaks broken up by charcoal grain. |
| Graphic | `graphic` | Upright squares, dotted blobs and fine lines. |
| Hatching | `hatching` | Fine strokes at a fixed 45° angle. |
