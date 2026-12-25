"""
Packs the viewer's brush scans into blender/sploot/assets/brushes.npz, which
the add-on reads without needing an image decoder:

  Blender -b --factory-startup --python blender/tools/bake_assets.py

Run it again after changing the PNGs in src/brushes. Each strip becomes a
uint8 array of layers (layer, row, column), rows top first as in the files.
"""
import json
import os

import bpy
import numpy as np

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
SRC = os.path.join(ROOT, 'src', 'brushes')
OUT = os.path.join(ROOT, 'blender', 'sploot', 'assets', 'brushes.npz')


def grey(path):
    """A PNG's red channel as uint8, rows top first."""
    img = bpy.data.images.load(path)
    img.colorspace_settings.name = 'Non-Color'
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return np.round(px.reshape(h, w, 4)[::-1, :, 0] * 255).astype(np.uint8)


layout = json.load(open(os.path.join(SRC, 'layout.json')))
presets = json.load(open(os.path.join(ROOT, 'blender', 'sploot', 'presets.json')))
out = {}
for name in ('long', 'round', 'pencil'):
    a = grey(os.path.join(SRC, name + '.png'))
    spec = layout[name]
    assert a.shape == (spec['height'] * spec['layers'], spec['width']), (name, a.shape)
    out[name] = a.reshape(spec['layers'], spec['height'], spec['width'])
out['charcoal'] = grey(os.path.join(SRC, 'charcoal.png'))
out['grain'] = grey(os.path.join(SRC, 'noise.png'))
# The scanned tips the presets name, if the catalog has any (the shader reads up to eight).
tips = [grey(os.path.join(SRC, 'tips', t['key'] + '.png')) for t in presets['tips']]
assert len(tips) <= 8, len(tips)
out['masks'] = np.stack(tips) if tips else np.zeros((0, 160, 160), dtype=np.uint8)
os.makedirs(os.path.dirname(OUT), exist_ok=True)
np.savez_compressed(OUT, **out)
print('wrote', OUT, {k: v.shape for k, v in out.items()}, os.path.getsize(OUT), 'bytes')
