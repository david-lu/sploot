# Sploot for Blender

Sploot's renderer as a Blender render engine: Gaussian splats painted as brush
strokes, in the viewport and in final renders, with the web viewer's brushes
and looks.

![A train scan painted in the Impressionist style in Blender's viewport, with the Sploot render settings open](images/viewport.jpg)

## Before and after

Left, the scan as plain Gaussians (*Mode: Splat*); right, the same camera
painted by Sploot.

![The train scan as plain Gaussians, and painted in the Impressionist style](images/before-after-impressionist.jpg)

*Impressionist*

![The train scan as plain Gaussians, and drawn in the Hatching style](images/before-after-hatching.jpg)

*Hatching*

## Install

1. Build the zip: `blender/build.sh` (writes `blender/sploot-0.1.0.zip`).
2. In Blender: **Edit > Preferences > Get Extensions**, the arrow at the top
   right, **Install from Disk**, and pick the zip.

Tested on Blender 5.3 on macOS (Metal). The manifest allows 4.2 and later, but
older versions and the OpenGL and Vulkan backends are untested.

## Use

**A splat file.** Drag a `.ply` (3DGS and PlayCanvas compressed), `.splat` or
`.spz` onto the 3D viewport, or use *File > Import > Gaussian Splat*. With
*Set Up Scene* on (the default) the import also switches the scene to the
Sploot engine and the Standard view transform, and the 3D viewports to
Rendered, so the painting shows straight away. With *Frame and Add Camera* on
(the default) it points the view at the bulk of the splats, leaving out the
stray ones a capture scatters far away, and if the scene has no camera adds
one there and looks through it, so F12 renders that view. Most captures are
stored Y down; if yours comes in on its side, change *Up* in the import
options.

**The Sploot tab.** The 3D viewport's sidebar (N) has a *Sploot* tab with
the import and conversion buttons, *Paint with Sploot*, the style, mode,
colour, stroke scale and paper, *Frame Splats* (also in the *View* menu) and
*Camera View*. With no camera in the scene it offers *Add Camera from View*.

**A Blender scene.** Sploot paints splats, not meshes. *Object > Convert >
Mesh to Splats* scatters splats over the selected meshes, coloured by each
face's material (base colour, the image feeding it, or the colour attribute)
and shaded by the scene's first sun. The meshes are hidden, not deleted.

![Three primitives in Workbench, and the same meshes converted to splats and painted](images/mesh-to-splats.jpg)

**The look.** With Sploot as the render engine, *Render Properties > Sploot*
has:

| | |
|---|---|
| Style | The viewer's looks: default, mixed, impressionist, splatter, watercolour, pencil, dry brush, graphic, hatching |
| Mode | *Sploot* paints strokes; *Splat* shows the plain Gaussians |
| Colour | Colour effects over the picture: the style's own, or another preset |
| Paper, Grain | What shows where nothing is painted |
| Strokes | Stroke scale, width, length, colour jitter, thinning |
| From Gaussians | Colour sampling, occlusion, underpaint |
| Animate Strokes | Redraws every stroke a little differently each step, like hand-drawn frames |
| Custom Look | A text of brush settings as JSON (the viewer's `BrushSettings`), laid over the style. *New* starts one from the current style |

The nine styles, rendered with F12 from the same camera:

| | | |
|---|---|---|
| ![Default](images/style-default.jpg) Default | ![Mixed](images/style-mixed.jpg) Mixed | ![Impressionist](images/style-impressionist.jpg) Impressionist |
| ![Splatter](images/style-splatter.jpg) Splatter | ![Watercolor](images/style-watercolor.jpg) Watercolor | ![Pencil](images/style-pencil.jpg) Pencil |
| ![Dry brush](images/style-dry-brush.jpg) Dry brush | ![Graphic](images/style-graphic.jpg) Graphic | ![Hatching](images/style-hatching.jpg) Hatching |

The scan in these pictures is the *Train* scene from Tanks and Temples, as a
`.splat` file.

F12 renders the same picture as the viewport's camera view. Strokes are sized
against the picture's height, so a render at any resolution matches the
viewport; *Stroke Scale* changes that.

Splat objects are point clouds with `sploot_scale`, `sploot_rotation` and
`color` attributes, so they can be moved, duplicated, instanced and edited
with geometry nodes. They display as their bounding box outside Rendered mode
(a selected cloud of points would otherwise cover the painting in the
viewport); *Object Properties > Viewport Display > Display As* brings the
points back.

## Not here yet

- Meshes aren't drawn by the engine: convert them, or composite a second
  render with a transparent film.
- From the viewer: brush spacing and count (each splat is one dab), custom
  texture maps, volumetric strokes, ambient occlusion, gap fill, cast shadows,
  surface blur, and `.sog` scenes.
- Spherical harmonics beyond the base colour are dropped on import.
- Colours are the viewer's display colours, so a view transform other than
  Standard shifts them (the panel warns when one is set).

## Layout

| | |
|---|---|
| `sploot/` | The add-on |
| `images/` | The pictures in this README (not packaged) |
| `sploot/presets.json` | Brush and effect presets, written from `src/` by `tools/export-presets.mjs` |
| `sploot/assets/brushes.npz` | The brush scans, packed from `src/brushes/` by `tools/bake_assets.py` |
| `sploot/shaders.py` | The stroke, Gaussian and present shaders, ported from `src/shaders.ts` |
| `sploot/painter.py` | The renderer: textures, sorting, passes |
| `sploot/brush.py`, `effects.py` | Brush rules and tips (`src/brushes/packing.ts`), colour effects (`src/grade.ts`) |
| `sploot/loaders.py` | `.ply`, `.splat`, `.spz` |
| `sploot/engine.py`, `settings.py`, `ui.py` | The render engine, its settings, operators, panels and drag and drop |

After changing presets or brush scans in `src/`, run `blender/build.sh
--refresh` to rewrite `presets.json` and `brushes.npz` before packaging.
