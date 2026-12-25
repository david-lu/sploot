"""
The Sploot render engine: the scene's splat objects painted as brush strokes,
in a viewport in Rendered mode and in final renders.
"""
import bpy
import numpy as np

from . import painter, settings, splats


def _px_scale(scene, picture_height):
    """Brush pixels to picture pixels: a 1080-high picture is painted as the viewer paints its window."""
    return max(picture_height, 1) / 1080 * scene.sploot.stroke_scale


class Session:
    """One painter and what it was last given, so only what changed is sent again."""

    def __init__(self):
        self.painter = painter.Painter()
        self.scene_key = None
        self.brush_key = None

    def sync(self, depsgraph):
        scene = depsgraph.scene
        key, parts = splats.gather(depsgraph)
        if key != self.scene_key:
            self.scene_key = key
            self.painter.set_scene(splats.Scene(parts) if parts else None)
        brush_key = settings.key(scene)
        if brush_key != self.brush_key:
            self.brush_key = brush_key
            brush, effects = settings.build(scene)
            s = scene.sploot
            self.painter.set_brush(brush, s.mode, s.color_sampling, s.occlusion)
            self.painter.set_effects(effects)

    def frame(self, scene, view, proj, width, height, picture_height, ortho, near):
        f = painter.Frame(view, proj, width, height, _px_scale(scene, picture_height), ortho, near)
        s = scene.sploot
        f.paper = tuple(s.paper)
        f.grain = s.grain
        f.underpaint = s.underpaint
        f.boil = settings.boil(scene)
        return f


class SplootRenderEngine(bpy.types.RenderEngine):
    bl_idname = 'SPLOOT'
    bl_label = "Sploot"
    bl_use_preview = False
    # Solid and Material Preview stay Blender's own; Rendered is ours.
    bl_use_eevee_viewport = True
    bl_use_gpu_context = True

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.session = None

    def __del__(self):
        session = getattr(self, 'session', None)
        if session is not None:
            session.painter.free()

    def _session(self):
        if getattr(self, 'session', None) is None:
            self.session = Session()
        return self.session

    # Final renders.
    def render(self, depsgraph):
        scene = depsgraph.scene
        width, height = self.resolution_x, self.resolution_y
        camera = self.camera_override or scene.camera
        result = self.begin_result(0, 0, width, height)
        try:
            if camera is None:
                self.report({'ERROR'}, "Sploot: the scene has no camera")
                return
            if bpy.app.background:
                import gpu
                try:
                    gpu.init()
                except SystemError:
                    pass
            session = self._session()
            session.sync(depsgraph)
            cam = camera.evaluated_get(depsgraph)
            render = scene.render
            view = np.array(self.camera_model_matrix(cam).normalized().inverted())
            proj = np.array(cam.calc_matrix_camera(depsgraph, x=width, y=height,
                                                   scale_x=render.pixel_aspect_x, scale_y=render.pixel_aspect_y))
            frame = session.frame(scene, view, proj, width, height, height, cam.data.type == 'ORTHO', cam.data.clip_start)
            frame.linear = True
            frame.transparent = render.film_transparent
            self.update_stats("Sploot", "Painting %d splats" % session.painter.count)
            pixels = session.painter.draw(frame, output='read')
            result.layers[0].passes['Combined'].rect.foreach_set(pixels.ravel())
        finally:
            self.end_result(result)

    # The viewport in Rendered mode.
    def view_update(self, context, depsgraph):
        self.tag_redraw()

    def view_draw(self, context, depsgraph):
        import gpu

        scene = depsgraph.scene
        region = context.region
        rv3d = context.region_data
        space = context.space_data
        width, height = region.width, region.height
        if width < 1 or height < 1:
            return
        session = self._session()
        session.sync(depsgraph)
        proj = np.array(rv3d.window_matrix)
        near = space.clip_start
        picture_height = height
        if rv3d.view_perspective == 'CAMERA' and scene.camera is not None:
            # Strokes sized against the camera's frame, as the render's will be.
            near = scene.camera.data.clip_start
            zoom = (2 ** 0.5 + rv3d.view_camera_zoom / 50) ** 2 / 4
            aspect = (scene.render.resolution_x * scene.render.pixel_aspect_x) / max(scene.render.resolution_y * scene.render.pixel_aspect_y, 1e-6)
            picture_height = max(width, height) * zoom / max(aspect, 1.0)
        frame = session.frame(scene, np.array(rv3d.view_matrix), proj, width, height, picture_height, not rv3d.is_perspective, near)
        # Blender applies the scene's view transform to what an engine draws here, as it does to a render.
        frame.linear = True
        session.painter.draw(frame)
        gpu.state.blend_set('NONE')


def _panels():
    """Blender's own panels that make sense for any engine (output, camera, colour management...)."""
    skip = {'VIEWLAYER_PT_filter', 'VIEWLAYER_PT_layer_passes', 'RENDER_PT_freestyle', 'RENDER_PT_simplify'}
    out = []
    for panel in bpy.types.Panel.__subclasses__():
        compat = getattr(panel, 'COMPAT_ENGINES', None)
        if compat is not None and 'BLENDER_RENDER' in compat and panel.__name__ not in skip:
            out.append(panel)
    return out


def register():
    bpy.utils.register_class(SplootRenderEngine)
    for panel in _panels():
        panel.COMPAT_ENGINES.add('SPLOOT')


def unregister():
    for panel in _panels():
        panel.COMPAT_ENGINES.discard('SPLOOT')
    bpy.utils.unregister_class(SplootRenderEngine)
