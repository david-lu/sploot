# Sploot for Blender

Sploot's renderer as a Blender render engine: Gaussian splats painted as brush
strokes, in the viewport and in final renders, with the web viewer's brushes
and looks.

## Install

1. Build the zip: `blender/build.sh` (writes `blender/sploot-0.1.0.zip`).
2. In Blender: **Edit > Preferences > Get Extensions**, the arrow at the top
   right, **Install from Disk**, and pick the zip.

Tested on Blender 5.3 on macOS (Metal). The manifest allows 4.2 and later, but
older versions and the OpenGL and Vulkan backends are untested.

## Use

**A splat file.** *File > Import > Gaussian Splat* takes `.ply` (3DGS and
PlayCanvas compressed), `.splat` and `.spz`. With *Set Up Scene* on (the
default) the import also switches the scene to the Sploot engine and the
Standard view transform, and the 3D viewports to Rendered, so the painting
shows straight away. Most captures are stored Y down; if yours comes in on its
side, change *Up* in the import options.

**A Blender scene.** Sploot paints splats, not meshes. *Object > Convert >
Mesh to Splats* scatters splats over the selected meshes, coloured by each
face's material (base colour, the image feeding it, or the colour attribute)
and shaded by the scene's first sun. The meshes are hidden, not deleted.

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
| `sploot/presets.json` | Brush and effect presets, written from `src/` by `tools/export-presets.mjs` |
| `sploot/assets/brushes.npz` | The brush scans, packed from `src/brushes/` by `tools/bake_assets.py` |
| `sploot/shaders.py` | The stroke, Gaussian and present shaders, ported from `src/shaders.ts` |
| `sploot/painter.py` | The renderer: textures, sorting, passes |
| `sploot/brush.py`, `effects.py` | Brush rules and tips (`src/brushes/packing.ts`), colour effects (`src/grade.ts`) |
| `sploot/loaders.py` | `.ply`, `.splat`, `.spz` |
| `sploot/engine.py`, `settings.py`, `ui.py` | The render engine, its settings, operators and panels |

After changing presets or brush scans in `src/`, run `blender/build.sh
--refresh` to rewrite `presets.json` and `brushes.npz` before packaging.
