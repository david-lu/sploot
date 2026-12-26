"""
The scene's Sploot settings (Render properties) and the brush they add up to.
"""
import json
import re

import bpy
from bpy.props import BoolProperty, EnumProperty, FloatProperty, FloatVectorProperty, PointerProperty

from . import brush as brushes
from . import effects as fx


def _title(key):
    """A preset's key as a label: 'dryBrush' is "Dry brush"."""
    if key == 'default':
        return 'Default'
    words = re.sub(r'(?<=[a-z0-9])(?=[A-Z])', ' ', key).lower()
    return words[:1].upper() + words[1:]


def _redraw(self, context):
    for window in context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == 'VIEW_3D':
                area.tag_redraw()


STYLES = [(k, _title(k), "The web viewer's %s look" % _title(k)) for k in brushes.preset_names()]
EFFECTS = [('STYLE', 'From style', "The colour effects that come with the style")] + [
    (k, _title(k), "The %s colour effects" % _title(k)) for k in fx.preset_names()]


class SplootSettings(bpy.types.PropertyGroup):
    style: EnumProperty(name="Style", description="The brushes each splat is painted with", items=STYLES, default='default', update=_redraw)
    mode: EnumProperty(name="Mode", items=[
        ('sploot', "Sploot", "Each splat is a brush stroke"),
        ('splat', "Splat", "The plain Gaussians, for comparison"),
    ], default='sploot', update=_redraw)
    effects: EnumProperty(name="Colour", description="Colour effects over the finished picture", items=EFFECTS, default='STYLE', update=_redraw)
    paper: FloatVectorProperty(name="Paper", description="The colour left where nothing is painted", subtype='COLOR_GAMMA',
                               size=3, min=0, max=1, default=(0.953, 0.929, 0.886), update=_redraw)
    grain: FloatProperty(name="Grain", description="Paper grain and vignette", min=0, max=1, default=0.6, subtype='FACTOR', update=_redraw)

    stroke_scale: FloatProperty(name="Stroke Scale", description="Size of the brushes' pixel measures (smallest and largest stroke, "
                                "brush sets) against the picture: 1 paints a 1080-pixel-high picture as the viewer paints its window",
                                min=0.1, max=10, default=1, update=_redraw)
    width: FloatProperty(name="Width", description="Every brush's stroke width, times this", min=0.05, max=5, default=1, update=_redraw)
    length: FloatProperty(name="Length", description="Every brush's stroke length, times this", min=0.05, max=5, default=1, update=_redraw)
    color_jitter: FloatProperty(name="Colour Jitter", description="Every brush's colour variation from stroke to stroke, times this",
                                min=0, max=4, default=1, update=_redraw)
    use_thinning: BoolProperty(name="Thinning", description="Set how much splats smaller than the smallest stroke are thinned out, "
                               "in place of the style's amount", default=False, update=_redraw)
    thinning: FloatProperty(name="Thinning", description="0 keeps every splat; toward 1, fewer of the splats smaller than the "
                            "smallest stroke are painted (faster)", min=0, max=1, default=0.5, subtype='FACTOR', update=_redraw)

    color_sampling: BoolProperty(name="Sample Colour", description="Strokes take colour from a Gaussian render of the scene, so "
                                 "overlapping transparent splats don't show as blotches", default=True, update=_redraw)
    occlusion: BoolProperty(name="Occlusion", description="Fade strokes hidden behind closer surfaces", default=False, update=_redraw)
    underpaint: FloatProperty(name="Underpaint", description="Fill the paper the strokes leave bare with the Gaussian render",
                              min=0, max=1, default=0, subtype='FACTOR', update=_redraw)

    animate: BoolProperty(name="Animate Strokes", description="Redraw every stroke a little differently each step, like hand-drawn frames",
                          default=False, update=_redraw)
    animate_fps: FloatProperty(name="Steps per Second", min=0.1, max=120, default=6, update=_redraw)
    animate_turn: FloatProperty(name="Turn", description="Degrees either way", min=0, max=90, default=1, update=_redraw)
    animate_move: FloatProperty(name="Move", description="Pixels along and across the stroke", min=0, max=200, default=0.4, update=_redraw)
    animate_size: FloatProperty(name="Size", description="Share of the stroke's size either way", min=0, max=0.95, default=0.02, update=_redraw)
    animate_curve: FloatProperty(name="Curve", description="Bow at the middle, of the stroke's width", min=0, max=2, default=0.08, update=_redraw)
    animate_hue: FloatProperty(name="Hue", description="Degrees either way", min=0, max=180, default=3, update=_redraw)
    animate_saturation: FloatProperty(name="Saturation", min=0, max=1, default=0.05, update=_redraw)
    animate_brightness: FloatProperty(name="Brightness", min=0, max=1, default=0, update=_redraw)

    look: PointerProperty(name="Custom Look", type=bpy.types.Text, update=_redraw,
                          description="A text holding brush settings as JSON (the viewer's BrushSettings: shape, rules, tip, "
                          "brushSizes, effects and so on), laid over the style")


def _custom(scene):
    text = scene.sploot.look
    if text is None:
        return None, ''
    source = text.as_string()
    try:
        data = json.loads(source) if source.strip() else None
    except ValueError as e:
        return None, 'Custom look: %s' % e
    if data is not None and not isinstance(data, dict):
        return None, 'Custom look: expected a JSON object of brush settings'
    return data, ''


def look_error(scene):
    return _custom(scene)[1]


def key(scene):
    """Everything the brush and effects depend on, to tell when they need rebuilding."""
    s = scene.sploot
    return (s.style, s.mode, s.effects, round(s.width, 4), round(s.length, 4), round(s.color_jitter, 4),
            s.use_thinning, round(s.thinning, 4), s.color_sampling, s.occlusion, s.look.as_string() if s.look else None)


def build(scene):
    """The brush (as the viewer's BrushSettings) and the colour effects for a scene's settings."""
    s = scene.sploot
    b = brushes.preset(s.style)
    custom, _ = _custom(scene)
    if custom:
        b = brushes.merge(b, {k: v for k, v in custom.items() if k != 'look'})
    effects = b.get('effects') or []
    if s.effects != 'STYLE':
        effects = fx.preset(s.effects)

    def scaled(shape, tip):
        if s.width == 1 and s.length == 1 and s.color_jitter == 1:
            return tip
        base = brushes.DATA['pencilTip'] if shape == 'pencil' else brushes.DATA['defaultTip']
        t = dict(tip or {})
        for name, factor in (('width', s.width), ('length', s.length), ('colorJitter', s.color_jitter)):
            t[name] = t.get(name, base[name]) * factor
        return t

    b['tip'] = scaled(b['shape'], b.get('tip'))
    b['rules'] = [dict(r, tip=scaled(r.get('brush'), r.get('tip'))) for r in (b.get('rules') or [])]
    if s.use_thinning:
        b['thinning'] = s.thinning
    return b, effects


def boil(scene):
    """The stroke animation for the scene's current frame, or None."""
    s = scene.sploot
    if not s.animate:
        return None
    fps = scene.render.fps / max(scene.render.fps_base, 1e-6)
    step = int((scene.frame_current + scene.frame_subframe) / max(fps, 1e-6) * s.animate_fps)
    return {
        'step': step, 'turnBy': 'object', 'turn': s.animate_turn, 'moveBy': 'screen', 'movePx': s.animate_move,
        'sizeBy': 'object', 'size': s.animate_size, 'curve': s.animate_curve,
        'hue': s.animate_hue, 'saturation': s.animate_saturation, 'brightness': s.animate_brightness,
    }
