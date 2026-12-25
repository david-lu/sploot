"""
Draws splats as brush strokes with Blender's GPU module: the splats and
their brushes go into textures, and each frame is a low-resolution Gaussian
render (for the strokes to take colour from), the strokes back to front,
then paper, colour effects and the output transform.

One Painter belongs to one GPU context (a viewport's or a render's): its
textures and shaders are only used from draw calls made there.
"""
import math
import os

import gpu
import numpy as np
from gpu_extras.batch import batch_for_shader

from . import brush as brushes
from . import effects as fx
from . import shaders

LEVELS = 6
ORDER_WIDTH = 4096
SPLATS_PER_ROW = 1024
MAX_SPLATS = SPLATS_PER_ROW * 16384
# The Gaussian render is drawn at half a pixel per brush pixel, blurred by
# this much (px squared) more than usual.
OCCLUDE_SCALE = 0.5
OCCLUDE_BLUR = 1.0

_assets = None


def assets():
    global _assets
    if _assets is None:
        with np.load(os.path.join(os.path.dirname(__file__), 'assets', 'brushes.npz')) as z:
            _assets = {k: z[k] for k in z.files}
    return _assets


def _buffer(a):
    a = np.ascontiguousarray(a, dtype=np.float32)
    return gpu.types.Buffer('FLOAT', a.size, a)


def _upsample(a, f, wrap):
    """Bilinear, by a whole factor, over the last two axes."""
    for axis in (a.ndim - 2, a.ndim - 1):
        n = a.shape[axis]
        x = (np.arange(n * f) + 0.5) / f - 0.5
        i0 = np.floor(x).astype(np.int64)
        t = (x - i0).astype(np.float32)
        i1 = i0 + 1
        if wrap:
            i0, i1 = i0 % n, i1 % n
        else:
            i0, i1 = np.clip(i0, 0, n - 1), np.clip(i1, 0, n - 1)
        shape = [1] * a.ndim
        shape[axis] = -1
        a0 = np.take(a, i0, axis=axis)
        a = a0 + (np.take(a, i1, axis=axis) - a0) * t.reshape(shape)
    return a


def with_levels(layers, wrap=False):
    """
    Layers (l, h, w) 0-255 and five blurred copies of each, stacked level by
    level: what a mipmap would hold, at full size, so a small stroke can read
    a copy as coarse as it is small.
    """
    base = layers.astype(np.float32) / 255
    count, h, w = base.shape
    out = [base]
    for k in range(1, LEVELS):
        f = 1 << k
        small = base.reshape(count, h // f, f, w // f, f).mean(axis=(2, 4))
        out.append(_upsample(small, f, wrap))
    return np.concatenate(out)


def _array_texture(layers, wrap=False):
    data = with_levels(layers, wrap)
    count, h, w = data.shape
    tex = gpu.types.GPUTexture((w, h), layers=count, format='R8', data=_buffer(data))
    tex.filter_mode(True)
    tex.extend_mode('REPEAT' if wrap else 'EXTEND')
    return tex


def _interface():
    iface = gpu.types.GPUStageInterfaceInfo('sploot_stroke')
    iface.smooth('VEC2', 'vUV')
    for kind, name in (('VEC4', 'vColor'), ('VEC3', 'vTint'), ('VEC2', 'vSize'), ('FLOAT', 'vSeed'), ('FLOAT', 'vBend'),
                       ('INT', 'vStyle'), ('INT', 'vSlot'), ('FLOAT', 'vWhole'), ('FLOAT', 'vFalloff'), ('VEC2', 'vLayer'),
                       ('VEC2', 'vLod'), ('VEC4', 'vTexture'), ('VEC4', 'vDabOffset'), ('VEC2', 'vStrokePattern')):
        iface.flat(kind, name)
    return iface


def _shader(vert, frag, samplers, iface, outs, params=True, constants=()):
    info = gpu.types.GPUShaderCreateInfo()
    if params:
        info.typedef_source(shaders.params_struct())
        info.uniform_buf(0, 'SplootParams', 'P')
    for kind, name in constants:
        info.push_constant(kind, name)
    info.vertex_in(0, 'VEC2', 'aCorner')
    for slot, (kind, name) in enumerate(samplers):
        info.sampler(slot, kind, name)
    info.vertex_out(iface)
    for slot, name in enumerate(outs):
        info.fragment_out(slot, 'VEC4', name)
    info.vertex_source(vert)
    info.fragment_source(frag)
    return gpu.shader.create_from_info(info)


class Frame:
    """What one picture needs besides the splats and the brush."""

    def __init__(self, view, proj, width, height, px_scale=1.0, ortho=False, near=0.05):
        self.view = np.asarray(view, dtype=np.float64).reshape(4, 4)   # world to camera, rows
        self.proj = np.asarray(proj, dtype=np.float64).reshape(4, 4)   # camera to clip (OpenGL's), rows
        self.width = int(width)
        self.height = int(height)
        self.px_scale = max(float(px_scale), 1e-3)
        self.ortho = bool(ortho)
        self.near = float(near)
        self.paper = (0.953, 0.929, 0.886)
        self.grain = 0.6
        self.underpaint = 0.0
        self.linear = False        # scene linear out (a render), else display colours (the viewport)
        self.transparent = False
        self.boil = None           # animation: the viewer's AnimationOptions as a dict, plus 'step'


class Painter:
    def __init__(self):
        self.ready = False
        self.count = 0
        self.positions = None
        self.splat_tex = None
        self.meta_tex = None
        self.order_tex = None
        self.order_key = None
        self.order_count = 0
        self.keep = None
        self.tips = None
        self.brush = None
        self.mode = 'sploot'
        self.color_sampling = True
        self.occlusion = False
        self.lut_tex = None
        self.use_lut = False
        self.targets = {}
        self.shares = None
        self.scene_version = 0

    # Shaders and the brushes' textures: once.
    def _setup(self):
        if self.ready:
            return
        a = assets()
        self.long_tex = _array_texture(a['long'])
        self.round_tex = _array_texture(a['round'])
        self.pencil_tex = _array_texture(a['pencil'])
        # Eight layers a level, whatever the catalog holds: the shader counts on it.
        masks = np.zeros((8,) + a['masks'].shape[1:], dtype=np.uint8)
        masks[:len(a['masks'])] = a['masks'][:8]
        self.masks_tex = _array_texture(masks)
        self.charcoal_tex = _array_texture(a['charcoal'][None], wrap=True)
        self.grain_tex = _array_texture(a['grain'][None], wrap=True)
        noise = np.random.default_rng(7).random((256, 256), dtype=np.float32)
        self.noise_tex = gpu.types.GPUTexture((256, 256), format='R8', data=_buffer(noise))
        self.noise_tex.filter_mode(True)
        self.noise_tex.extend_mode('REPEAT')
        self.blank_tex = gpu.types.GPUTexture((1, 1), format='RGBA16F', data=_buffer(np.zeros(4)))
        self.blank_lut = gpu.types.GPUTexture((2, 2, 2), format='RGBA8', data=_buffer(np.zeros(32)))

        data = [('FLOAT_2D', 'uOrder'), ('FLOAT_2D', 'uSplats')]
        self.stroke_shader = _shader(
            shaders.STROKE_VERT, shaders.STROKE_FRAG,
            data + [('FLOAT_2D', 'uMeta'), ('FLOAT_2D', 'uDepth'), ('FLOAT_2D', 'uGauss'), ('FLOAT_2D', 'uNoise'),
                    ('FLOAT_2D_ARRAY', 'uLong'), ('FLOAT_2D_ARRAY', 'uRound'), ('FLOAT_2D_ARRAY', 'uPencil'),
                    ('FLOAT_2D_ARRAY', 'uMasks'), ('FLOAT_2D_ARRAY', 'uCharcoal'), ('FLOAT_2D_ARRAY', 'uGrain')],
            _interface(), ['fragColor'])
        gi = gpu.types.GPUStageInterfaceInfo('sploot_gauss')
        gi.smooth('VEC2', 'gUV')
        gi.smooth('FLOAT', 'gAlpha')
        gi.smooth('FLOAT', 'gZ')
        gi.smooth('VEC3', 'gColor')
        self.gauss_shader = _shader(shaders.GAUSS_VERT, shaders.GAUSS_FRAG, data, gi, ['oDepth', 'oColor'])
        si = gpu.types.GPUStageInterfaceInfo('sploot_screen')
        si.smooth('VEC2', 'vUV')
        self.present_shader = _shader(
            shaders.SCREEN_VERT, shaders.PRESENT_FRAG,
            [('FLOAT_2D', 'uLayer'), ('FLOAT_2D', 'uUnder'), ('FLOAT_3D', 'uLut')], si, ['fragColor'], params=False,
            constants=[('VEC4', 'uPaper'), ('VEC4', 'uOut'), ('VEC4', 'uMix')])
        corners = [(-1, -1), (1, -1), (-1, 1), (1, 1)]
        self.quad = batch_for_shader(self.stroke_shader, 'TRI_STRIP', {'aCorner': corners})
        self.gauss_quad = batch_for_shader(self.gauss_shader, 'TRI_STRIP', {'aCorner': corners})
        self.screen_quad = batch_for_shader(self.present_shader, 'TRI_STRIP', {'aCorner': corners})
        self.params = np.zeros(shaders.params_size(), dtype=np.float32)
        self.offsets = shaders.params_offsets()
        self.ubo = gpu.types.GPUUniformBuf(_buffer(self.params))
        self.gauss_ubo = gpu.types.GPUUniformBuf(_buffer(self.params))
        self.ready = True

    def set_scene(self, scene):
        """The splats: a splats.Scene (world space), or None for an empty picture."""
        self._setup()
        self.scene = scene
        self.scene_version += 1
        self.order_key = None
        self.meta_tex = None
        self.count = 0 if scene is None else min(scene.count, MAX_SPLATS)
        self.positions = None
        self.splat_tex = None
        if not self.count:
            return
        n = self.count
        rows = (n + SPLATS_PER_ROW - 1) // SPLATS_PER_ROW
        data = np.zeros((rows * SPLATS_PER_ROW, 16), dtype=np.float32)
        data[:n, 0:3] = scene.positions[:n]
        data[:n, 4:10] = scene.covariances[:n]
        data[:n, 12:16] = scene.colors[:n].astype(np.float32) / 255
        self.splat_tex = gpu.types.GPUTexture((SPLATS_PER_ROW * 4, rows), format='RGBA32F', data=_buffer(data))
        self.positions = np.ascontiguousarray(scene.positions[:n], dtype=np.float32)

    def set_brush(self, brush, mode='sploot', color_sampling=True, occlusion=False):
        """The brush (a dict as the viewer's BrushSettings) and what the strokes take from the Gaussian render."""
        self._setup()
        self.brush = brush
        self.mode = mode
        self.color_sampling = bool(color_sampling)
        self.occlusion = bool(occlusion)
        shown = brushes.merge(brush, {'shape': 'splat', 'rules': [], 'tip': {}}) if mode == 'splat' else brush
        self.shown = shown
        self.tips = brushes.Tips(shown, self.color_sampling and mode != 'splat')
        self.meta_tex = None
        self.order_key = None

    def set_effects(self, effects):
        self._setup()
        self.use_lut = not fx.is_identity(effects)
        self.lut_tex = None
        if self.use_lut:
            lut = fx.bake_lut(effects)
            self.lut_tex = gpu.types.GPUTexture((fx.LUT_SIZE,) * 3, format='RGBA8', data=_buffer(lut))
            self.lut_tex.filter_mode(True)
            self.lut_tex.extend_mode('EXTEND')

    # Each splat's brush, by the rules: fixed until the brush or the splats change.
    def _pick(self):
        if self.meta_tex is not None or not self.count:
            return
        n = self.count
        style, slot, self.shares = brushes.pick_brushes(self.tips, self.scene.colors[:n], self.scene.elongation[:n], self.scene.rank[:n])
        self.keep = style != brushes.STYLE_NONE
        rows = (n + ORDER_WIDTH - 1) // ORDER_WIDTH
        meta = np.zeros(rows * ORDER_WIDTH, dtype=np.float32)
        meta[:n] = (style.astype(np.float32) + slot.astype(np.float32) * 16) / 255
        self.meta_tex = gpu.types.GPUTexture((ORDER_WIDTH, rows), format='R8', data=_buffer(meta))

    # Back to front, for the camera: the furthest first.
    def _sort(self, frame):
        key = (self.scene_version, frame.view[2].tobytes(), frame.ortho)
        if key == self.order_key:
            return
        self.order_key = key
        row = frame.view[2]
        z = self.positions @ row[:3].astype(np.float32) + np.float32(row[3])
        order = np.argsort(z, kind='stable')
        keep = self.keep[order]
        if not frame.ortho:
            keep &= z[order] < 0
        order = order[keep]
        self.order_count = len(order)
        rows = max(1, (len(order) + ORDER_WIDTH - 1) // ORDER_WIDTH)
        data = np.zeros(rows * ORDER_WIDTH, dtype=np.float32)
        data[:len(order)] = order
        self.order_tex = gpu.types.GPUTexture((ORDER_WIDTH, rows), format='R32F', data=_buffer(data))

    def _put(self, name, values):
        o, size = self.offsets[name]
        a = np.asarray(values, dtype=np.float32).ravel()
        self.params[o:o + size] = 0
        self.params[o:o + len(a)] = a[:size]

    def _fill_params(self, frame):
        b = self.shown
        s = frame.px_scale
        w, h = frame.width, frame.height
        proj = frame.proj
        self._put('view', frame.view.T)
        self._put('proj', proj.T)
        self._put('viewport', (w, h, proj[0][0] * w / 2, proj[1][1] * h / 2))
        sample = self.color_sampling and self.mode != 'splat' and (self.tips.sample or self.occlusion)
        self._put('frame', (float(frame.ortho), frame.near, float(sample), float(sample and self.occlusion)))
        min_w = b['minWidth'] * s
        self._put('limits', (min_w, max(b['maxWidth'], b['minWidth']) * s, b['minAspect'], b['maxLength'] * s))
        sizes = sorted(max(x, 0.1) * s for x in (b.get('brushSizes') or [])[:8])
        self._put('limits2', (max(b['pencilWidth'], 0.3) * s, min(max(b.get('thinning') or 0, 0), 1), 0.0, len(sizes)))
        self._put('sizes', sizes)
        boil = frame.boil
        if boil and self.mode != 'splat':
            turn, move, size = boil.get('turnBy') == 'screen', boil.get('moveBy', 'screen') == 'screen', boil.get('sizeBy') == 'screen'
            amount = lambda v, top=1.0: min(max(v or 0, 0), top)
            self._put('boil', (0 if turn else amount(boil.get('turn'), 90) * math.pi / 180, 0 if move else amount(boil.get('move'), 2),
                               0 if size else amount(boil.get('size'), 0.95), amount(boil.get('curve'), 2)))
            self._put('boilPx', (amount(boil.get('turnPx'), 200) * s if turn else 0, amount(boil.get('movePx'), 200) * s if move else 0,
                                 amount(boil.get('sizePx'), 200) * s if size else 0, 0))
            self._put('boilColour', (amount(boil.get('hue'), 180) * math.pi / 180, amount(boil.get('saturation')),
                                     amount(boil.get('brightness')), float(int(boil.get('step', 0)) % (1 << 24))))
        else:
            for name in ('boil', 'boilPx', 'boilColour'):
                self._put(name, ())
        layout = brushes.LAYOUT
        lf, rf, pf = layout['long']['families'], layout['round']['families'], layout['pencil']['families']
        self._put('sets', (*lf['oil'], *lf['sweep'], *lf['dry'], *rf['dab'],
                           *rf['splatter'], layout['long']['layers'], layout['round']['layers'],
                           *pf['line'], *pf['scratch']))
        self._put('gauss', (self.tips.v['tip'][0][0], self.tips.v['tip'][0][1], OCCLUDE_BLUR, 0))
        self._put('detail', self.tips.detail)
        for name in brushes.SLOT_FIELDS:
            self._put(name, self.tips.v[name])
        return sample

    def _target(self, name, w, h, formats):
        t = self.targets.get(name)
        if t is None or t['size'] != (w, h):
            textures = [gpu.types.GPUTexture((w, h), format=f) for f in formats]
            for tex in textures:
                tex.filter_mode(True)
                tex.extend_mode('EXTEND')
            t = {'size': (w, h), 'textures': textures, 'fb': gpu.types.GPUFrameBuffer(color_slots=tuple(textures))}
            self.targets[name] = t
        return t

    def draw(self, frame, output=None):
        """
        Paints the picture into the framebuffer bound now (the viewport's), or
        with output='read' into a float buffer of its own, returned as an array
        (height, width, 4), bottom row first.
        """
        self._setup()
        w, h = frame.width, frame.height
        layer = self._target('layer', w, h, ['RGBA16F'])
        sample = False
        gauss = None
        gpu.state.depth_test_set('NONE')
        gpu.state.depth_mask_set(False)
        if self.count and self.tips is not None:
            self._pick()
            self._sort(frame)
            sample = self._fill_params(frame)
            want_gauss = sample or frame.underpaint > 0
            if want_gauss and self.order_count:
                gw = max(1, round(w / frame.px_scale * OCCLUDE_SCALE))
                gh = max(1, round(h / frame.px_scale * OCCLUDE_SCALE))
                gauss = self._target('gauss', gw, gh, ['RGBA16F', 'RGBA16F'])
                # The same frame at this buffer's size: its focal lengths and brush limits in its pixels.
                full = self.params.copy()
                px = frame.px_scale * gw / w
                b = self.shown
                self._put('viewport', (gw, gh, frame.proj[0][0] * gw / 2, frame.proj[1][1] * gh / 2))
                self._put('limits', (b['minWidth'] * px, max(b['maxWidth'], b['minWidth']) * px, b['minAspect'], b['maxLength'] * px))
                self.gauss_ubo.update(_buffer(self.params))
                self.params[:] = full
                with gauss['fb'].bind():
                    gauss['fb'].clear(color=(0.0, 0.0, 0.0, 0.0))
                    gpu.state.blend_set('ALPHA_PREMULT')
                    sh = self.gauss_shader
                    sh.bind()
                    sh.uniform_block('P', self.gauss_ubo)
                    sh.uniform_sampler('uOrder', self.order_tex)
                    sh.uniform_sampler('uSplats', self.splat_tex)
                    self.gauss_quad.draw_instanced(sh, instance_count=self.order_count)
            self.ubo.update(_buffer(self.params))

        with layer['fb'].bind():
            layer['fb'].clear(color=(0.0, 0.0, 0.0, 0.0))
            if self.count and self.tips is not None and self.order_count:
                gpu.state.blend_set('ALPHA_PREMULT')
                sh = self.stroke_shader
                sh.bind()
                sh.uniform_block('P', self.ubo)
                sh.uniform_sampler('uOrder', self.order_tex)
                sh.uniform_sampler('uSplats', self.splat_tex)
                sh.uniform_sampler('uMeta', self.meta_tex)
                sh.uniform_sampler('uDepth', gauss['textures'][0] if gauss and sample else self.blank_tex)
                sh.uniform_sampler('uGauss', gauss['textures'][1] if gauss and sample else self.blank_tex)
                sh.uniform_sampler('uNoise', self.noise_tex)
                sh.uniform_sampler('uLong', self.long_tex)
                sh.uniform_sampler('uRound', self.round_tex)
                sh.uniform_sampler('uPencil', self.pencil_tex)
                sh.uniform_sampler('uMasks', self.masks_tex)
                sh.uniform_sampler('uCharcoal', self.charcoal_tex)
                sh.uniform_sampler('uGrain', self.grain_tex)
                self.quad.draw_instanced(sh, instance_count=self.order_count)

        gpu.state.blend_set('NONE')
        under = frame.underpaint if gauss is not None and self.mode != 'splat' else 0.0

        def present():
            sh = self.present_shader
            sh.bind()
            sh.uniform_sampler('uLayer', layer['textures'][0])
            sh.uniform_sampler('uUnder', gauss['textures'][1] if under > 0 else self.blank_tex)
            sh.uniform_sampler('uLut', self.lut_tex if self.use_lut and self.mode != 'splat' else self.blank_lut)
            sh.uniform_float('uPaper', (*frame.paper, frame.grain))
            sh.uniform_float('uOut', (w, h, float(frame.linear), float(frame.transparent)))
            sh.uniform_float('uMix', (under, float(self.use_lut and self.mode != 'splat'), frame.px_scale, 0.0))
            self.screen_quad.draw(sh)

        if output != 'read':
            present()
            return None
        out = self._target('out', w, h, ['RGBA32F'])
        with out['fb'].bind():
            present()
            buf = out['fb'].read_color(0, 0, w, h, 4, 0, 'FLOAT')
        buf.dimensions = w * h * 4
        return np.array(buf, dtype=np.float32).reshape(h, w, 4)

    def free(self):
        self.targets.clear()
        self.splat_tex = self.meta_tex = self.order_tex = self.lut_tex = None
