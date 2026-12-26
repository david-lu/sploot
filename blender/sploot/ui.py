"""
Operators (import splat files, set a scene up, turn meshes into splats) and
the Sploot panels in the Render and Object Data properties.
"""
import os

import bpy
import numpy as np
from bpy.props import BoolProperty, CollectionProperty, EnumProperty, FloatProperty, IntProperty, StringProperty
from bpy_extras.io_utils import ImportHelper
from mathutils import Vector

from . import convert, loaders, settings, splats


def setup_scene(context):
    """Paint the scene with Sploot, its colours shown as they are, in the 3D viewports on screen (without the floor grid)."""
    scene = context.scene
    scene.render.engine = 'SPLOOT'
    screen = context.screen
    for area in (screen.areas if screen else ()):
        if area.type == 'VIEW_3D':
            space = area.spaces.active
            space.shading.type = 'RENDERED'
            # The painting has no depth, so the floor grid would draw across all of it.
            space.overlay.show_floor = False
            space.overlay.show_axis_x = False
            space.overlay.show_axis_y = False
    # The strokes' colours are display colours: a filmic view transform would shift them.
    try:
        scene.view_settings.view_transform = 'Standard'
        scene.view_settings.look = 'None'
    except TypeError:
        pass


def core(objects):
    """
    Where most of the objects' splats are, leaving out the floaters a capture
    scatters far away: (centre, radius) in world space, or None.
    """
    points = []
    rng = np.random.default_rng(0)
    for ob in objects:
        attribute = ob.data.attributes.get('position')
        n = len(attribute.data) if attribute else 0
        if not n:
            continue
        co = np.empty(n * 3, dtype=np.float32)
        attribute.data.foreach_get('vector', co)
        co = co.reshape(-1, 3)
        if n > 200000:
            co = co[rng.choice(n, 200000, replace=False)]
        m = np.array(ob.matrix_world)
        points.append(co @ m[:3, :3].T + m[:3, 3])
    if not points:
        return None
    co = np.concatenate(points)
    lo, mid, hi = np.percentile(co, [10, 50, 90], axis=0)
    return Vector(mid.tolist()), max(float(np.linalg.norm(hi - lo)) / 2, 1e-3)


# Looking at the splats from the front (-Y) and a little above.
VIEW_DIRECTION = Vector((0.3, -1.5, 0.9)).normalized()


def frame(context, objects, add_camera):
    """Point the 3D viewports on screen at the splats; add a camera there if asked and the scene has none."""
    context.view_layer.update()
    found = core(objects)
    if found is None:
        return
    centre, radius = found
    rotation = (-VIEW_DIRECTION).to_track_quat('-Z', 'Y')
    distance = radius * 1.1
    scene = context.scene
    added = False
    if add_camera and scene.camera is None:
        cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
        cam.data.lens = 35
        cam.location = centre + VIEW_DIRECTION * distance
        cam.rotation_euler = rotation.to_euler()
        cam.data.clip_end = max(cam.data.clip_end, radius * 50)
        scene.collection.objects.link(cam)
        scene.camera = cam
        added = True
    screen = context.screen
    for area in (screen.areas if screen else ()):
        if area.type == 'VIEW_3D':
            r3d = area.spaces.active.region_3d
            r3d.view_location = centre
            r3d.view_rotation = rotation
            r3d.view_distance = distance * 1.6
            # A camera just made: look through it, at what F12 will render.
            r3d.view_perspective = 'CAMERA' if added else 'PERSP'


class SPLOOT_OT_import(bpy.types.Operator, ImportHelper):
    """Import Gaussian splats (.ply, .splat or .spz) as an object Sploot paints"""
    bl_idname = 'import_scene.sploot'
    bl_label = "Import Gaussian Splat"
    bl_options = {'REGISTER', 'UNDO'}

    filename_ext = '.ply'
    filter_glob: StringProperty(default='*.ply;*.splat;*.spz', options={'HIDDEN'})
    files: CollectionProperty(type=bpy.types.OperatorFileListElement, options={'HIDDEN', 'SKIP_SAVE'})
    directory: StringProperty(subtype='DIR_PATH', options={'HIDDEN', 'SKIP_SAVE'})

    up: EnumProperty(name="Up", description="The file's up axis, turned to Blender's Z", items=[
        ('NEG_Y', "-Y (3DGS captures)", "Y points down, as most Gaussian splatting captures are stored"),
        ('Y', "+Y", "Y points up"),
        ('Z', "+Z", "Z points up, as in Blender"),
    ], default='NEG_Y')
    max_splats: IntProperty(name="Max Splats", description="Keep at most this many, picked at random (0: all of them)",
                            min=0, default=0, soft_max=5000000)
    setup: BoolProperty(name="Set Up Scene", description="Switch the scene to the Sploot render engine and the Standard view "
                        "transform, and the 3D viewports to Rendered", default=True)
    frame: BoolProperty(name="Frame and Add Camera", description="Point the viewport at the splats (not at stray splats far "
                        "away), and add a camera there if the scene has none, so F12 renders straight away", default=True)

    def invoke(self, context, event):
        # A file dropped on the viewport arrives with its path set: show the options, not the file browser.
        return self.invoke_popup(context)

    def execute(self, context):
        names = [f.name for f in self.files if f.name] or [os.path.basename(self.filepath)]
        folder = self.directory or os.path.dirname(self.filepath)
        made = []
        for name in names:
            path = os.path.join(folder, name)
            try:
                data = loaders.load(path)
            except (OSError, ValueError) as e:
                self.report({'ERROR'}, "%s: %s" % (name, e))
                continue
            if self.max_splats and data.count > self.max_splats:
                keep = np.sort(np.random.default_rng(0).choice(data.count, self.max_splats, replace=False))
                data = data.take(keep)
            ob = splats.create_object(context, os.path.splitext(name)[0], data, self.up)
            made.append((ob, data.count))
        if not made:
            return {'CANCELLED'}
        for ob in context.selected_objects:
            ob.select_set(False)
        for ob, _ in made:
            ob.select_set(True)
        context.view_layer.objects.active = made[-1][0]
        if self.setup:
            setup_scene(context)
        if self.frame:
            frame(context, [ob for ob, _ in made], add_camera=True)
        self.report({'INFO'}, "Imported %s" % ", ".join("%s (%d splats)" % (ob.name, n) for ob, n in made))
        return {'FINISHED'}


class SPLOOT_OT_setup(bpy.types.Operator):
    """Switch the scene to the Sploot render engine and the Standard view transform, and the 3D viewports to Rendered"""
    bl_idname = 'sploot.setup_scene'
    bl_label = "Set Up Scene for Sploot"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        setup_scene(context)
        return {'FINISHED'}


class SPLOOT_OT_frame(bpy.types.Operator):
    """Point the viewport at the selected splats, or all of them, leaving out stray splats far away"""
    bl_idname = 'view3d.sploot_frame'
    bl_label = "Frame Splats"

    @classmethod
    def poll(cls, context):
        return any(splats.is_splats(ob) for ob in context.scene.objects)

    def execute(self, context):
        chosen = [ob for ob in context.selected_objects if splats.is_splats(ob)]
        frame(context, chosen or [ob for ob in context.scene.objects if splats.is_splats(ob) and ob.visible_get()],
              add_camera=False)
        return {'FINISHED'}


class SPLOOT_OT_camera_from_view(bpy.types.Operator):
    """Add a camera where the viewport is looking from, and make it the scene's camera, so F12 renders this view"""
    bl_idname = 'view3d.sploot_camera_from_view'
    bl_label = "Add Camera from View"
    bl_options = {'REGISTER', 'UNDO'}

    @classmethod
    def poll(cls, context):
        return context.space_data is not None and context.space_data.type == 'VIEW_3D'

    def execute(self, context):
        r3d = context.space_data.region_3d
        cam = bpy.data.objects.new("Camera", bpy.data.cameras.new("Camera"))
        cam.data.lens = context.space_data.lens
        cam.matrix_world = r3d.view_matrix.inverted()
        context.scene.collection.objects.link(cam)
        context.scene.camera = cam
        return {'FINISHED'}


class SPLOOT_FH_import(bpy.types.FileHandler):
    bl_idname = 'SPLOOT_FH_import'
    bl_label = "Gaussian Splat"
    bl_import_operator = 'import_scene.sploot'
    bl_file_extensions = '.ply;.splat;.spz'

    @classmethod
    def poll_drop(cls, context):
        return context.area is not None and context.area.type in {'VIEW_3D', 'OUTLINER'}


class SPLOOT_OT_from_mesh(bpy.types.Operator):
    """Scatter splats over the selected meshes, so Sploot can paint them"""
    bl_idname = 'object.sploot_from_mesh'
    bl_label = "Mesh to Splats"
    bl_options = {'REGISTER', 'UNDO'}

    density: FloatProperty(name="Density", description="Splats per square unit of surface", min=0.01, default=400, soft_max=20000)
    max_splats: IntProperty(name="Max Splats", description="At most this many per object", min=1, default=300000, soft_max=5000000)
    size: FloatProperty(name="Size", description="Each splat's size against the spacing between them", min=0.05, max=10, default=1)
    stretch: FloatProperty(name="Stretch", description="How much longer than wide splats get, at random, so strokes have a direction",
                           min=0, max=10, default=1.5)
    thickness: FloatProperty(name="Thickness", description="Each splat's depth against its width", min=0.001, max=1, default=0.08)
    shade: FloatProperty(name="Shading", description="How much faces turned away from the light are darkened (the first sun in the "
                         "scene, or a light from above)", min=0, max=1, default=0.6, subtype='FACTOR')
    hide: BoolProperty(name="Hide Meshes", description="Hide the meshes the splats were made from", default=True)
    seed: IntProperty(name="Seed", min=0, default=0)

    @classmethod
    def poll(cls, context):
        return any(ob.type == 'MESH' and not splats.is_splats(ob) for ob in context.selected_objects)

    def invoke(self, context, event):
        return context.window_manager.invoke_props_dialog(self)

    def execute(self, context):
        depsgraph = context.evaluated_depsgraph_get()
        light = Vector((0.35, -0.45, 0.82))
        for ob in context.scene.objects:
            if ob.type == 'LIGHT' and ob.data.type == 'SUN' and not ob.hide_render:
                light = ob.matrix_world.to_3x3() @ Vector((0.0, 0.0, 1.0))
                break
        made = []
        for ob in [o for o in context.selected_objects if o.type == 'MESH' and not splats.is_splats(o)]:
            ob_eval = ob.evaluated_get(depsgraph)
            mesh = ob_eval.to_mesh()
            try:
                mesh.calc_loop_triangles()
                area = sum(t.area for t in mesh.loop_triangles) if len(mesh.loop_triangles) < 200000 else None
                world = np.array(ob.matrix_world.to_3x3())
                if area is None:
                    count = self.max_splats
                else:
                    scale = abs(float(np.linalg.det(world))) ** (2 / 3)
                    count = int(min(self.max_splats, max(1, area * scale * self.density)))
                normal_matrix = np.linalg.inv(world).T if abs(np.linalg.det(world)) > 1e-12 else world
                data = convert.from_mesh(mesh, [slot.material for slot in ob_eval.material_slots], count, self.size, self.thickness,
                                         self.stretch, self.shade, tuple(light), normal_matrix, self.seed + len(made))
            finally:
                ob_eval.to_mesh_clear()
            if not data.count:
                continue
            new = splats.create_object(context, ob.name + " Splats", data, 'Z')
            new.matrix_world = ob.matrix_world
            if self.hide:
                ob.hide_set(True)
                ob.hide_render = True
            made.append(new)
        if not made:
            self.report({'WARNING'}, "No faces to scatter splats over")
            return {'CANCELLED'}
        for ob in context.selected_objects:
            ob.select_set(False)
        for ob in made:
            ob.select_set(True)
        context.view_layer.objects.active = made[-1]
        return {'FINISHED'}


class SPLOOT_OT_new_look(bpy.types.Operator):
    """Make a text of the current style's brush settings to edit as the custom look"""
    bl_idname = 'sploot.new_look'
    bl_label = "New Look from Style"
    bl_options = {'REGISTER', 'UNDO'}

    def execute(self, context):
        import json

        from . import brush as brushes
        scene = context.scene
        text = bpy.data.texts.new("Sploot Look.json")
        text.write(json.dumps(brushes.preset(scene.sploot.style), indent=1))
        scene.sploot.look = text
        return {'FINISHED'}


class _RenderPanel:
    bl_space_type = 'PROPERTIES'
    bl_region_type = 'WINDOW'
    bl_context = 'render'
    COMPAT_ENGINES = {'SPLOOT'}

    @classmethod
    def poll(cls, context):
        return context.engine in cls.COMPAT_ENGINES


class SPLOOT_PT_style(_RenderPanel, bpy.types.Panel):
    bl_label = "Sploot"

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.use_property_decorate = False
        scene = context.scene
        s = scene.sploot
        if scene.view_settings.view_transform != 'Standard':
            box = layout.box()
            box.label(text="The %s view transform shifts the paint's colours" % scene.view_settings.view_transform, icon='ERROR')
            box.operator('sploot.setup_scene', text="Use Standard")
        if not any(splats.is_splats(ob) for ob in scene.objects):
            box = layout.box()
            box.label(text="No splats in the scene yet", icon='INFO')
            row = box.row()
            row.operator('import_scene.sploot', text="Import Splats", icon='IMPORT')
            row.operator('object.sploot_from_mesh', text="Mesh to Splats", icon='MESH_DATA')
        layout.prop(s, 'style')
        layout.prop(s, 'mode', expand=True)
        layout.prop(s, 'effects')
        layout.prop(s, 'paper')
        layout.prop(s, 'grain')


class SPLOOT_PT_strokes(_RenderPanel, bpy.types.Panel):
    bl_label = "Strokes"
    bl_parent_id = 'SPLOOT_PT_style'

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.use_property_decorate = False
        s = context.scene.sploot
        col = layout.column()
        col.prop(s, 'stroke_scale')
        col.prop(s, 'width')
        col.prop(s, 'length')
        col.prop(s, 'color_jitter')
        row = layout.row(heading="Thinning")
        row.prop(s, 'use_thinning', text="")
        sub = row.row()
        # Off is greyed out, not hidden.
        sub.active = s.use_thinning
        sub.prop(s, 'thinning', text="")


class SPLOOT_PT_sampling(_RenderPanel, bpy.types.Panel):
    bl_label = "From Gaussians"
    bl_parent_id = 'SPLOOT_PT_style'
    bl_options = {'DEFAULT_CLOSED'}

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.use_property_decorate = False
        s = context.scene.sploot
        layout.prop(s, 'color_sampling')
        row = layout.row()
        row.active = s.color_sampling
        row.prop(s, 'occlusion')
        layout.prop(s, 'underpaint')


class SPLOOT_PT_animation(_RenderPanel, bpy.types.Panel):
    bl_label = "Animate Strokes"
    bl_parent_id = 'SPLOOT_PT_style'
    bl_options = {'DEFAULT_CLOSED'}

    def draw_header(self, context):
        self.layout.prop(context.scene.sploot, 'animate', text="")

    def draw(self, context):
        layout = self.layout
        layout.use_property_split = True
        layout.use_property_decorate = False
        s = context.scene.sploot
        layout.active = s.animate
        layout.prop(s, 'animate_fps')
        col = layout.column(align=True)
        col.prop(s, 'animate_turn')
        col.prop(s, 'animate_move')
        col.prop(s, 'animate_size')
        col.prop(s, 'animate_curve')
        col = layout.column(align=True)
        col.prop(s, 'animate_hue')
        col.prop(s, 'animate_saturation')
        col.prop(s, 'animate_brightness')


class SPLOOT_PT_look(_RenderPanel, bpy.types.Panel):
    bl_label = "Custom Look"
    bl_parent_id = 'SPLOOT_PT_style'
    bl_options = {'DEFAULT_CLOSED'}

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        layout.template_ID(scene.sploot, 'look', new='sploot.new_look', open='text.open')
        error = settings.look_error(scene)
        if error:
            layout.label(text=error, icon='ERROR')
        else:
            layout.label(text="Brush settings as JSON, laid over the style")


class SPLOOT_PT_sidebar(bpy.types.Panel):
    """The 3D viewport's Sploot tab: getting splats in, painting them, and the main look settings."""
    bl_label = "Sploot"
    bl_space_type = 'VIEW_3D'
    bl_region_type = 'UI'
    bl_category = "Sploot"

    def draw(self, context):
        layout = self.layout
        scene = context.scene
        s = scene.sploot
        has_splats = any(splats.is_splats(ob) for ob in scene.objects)
        col = layout.column(align=True)
        col.operator('import_scene.sploot', text="Import Splats", icon='IMPORT')
        col.operator('object.sploot_from_mesh', text="Mesh to Splats", icon='MESH_DATA')
        if not has_splats:
            layout.label(text="Or drop a .ply, .splat or .spz here", icon='INFO')
        painting = scene.render.engine == 'SPLOOT' and context.space_data.shading.type == 'RENDERED'
        if not painting:
            row = layout.row()
            row.scale_y = 1.4
            row.enabled = has_splats
            row.operator('sploot.setup_scene', text="Paint with Sploot", icon='BRUSH_DATA')
        col = layout.column()
        col.use_property_split = True
        col.use_property_decorate = False
        # Off until there is a painting to change: greyed out, not hidden.
        col.active = painting
        col.prop(s, 'style')
        col.row().prop(s, 'mode', expand=True)
        col.prop(s, 'effects')
        col.prop(s, 'stroke_scale')
        col.prop(s, 'paper')
        row = layout.row(align=True)
        row.operator('view3d.sploot_frame', icon='ZOOM_SELECTED')
        if scene.camera is None:
            box = layout.box()
            box.label(text="No camera: F12 has nothing to render", icon='ERROR')
            box.operator('view3d.sploot_camera_from_view', icon='CAMERA_DATA')
        else:
            row.operator('view3d.view_camera', text="Camera View", icon='CAMERA_DATA')


class SPLOOT_PT_object(bpy.types.Panel):
    bl_label = "Sploot"
    bl_space_type = 'PROPERTIES'
    bl_region_type = 'WINDOW'
    bl_context = 'data'

    @classmethod
    def poll(cls, context):
        return context.object is not None and splats.is_splats(context.object)

    def draw(self, context):
        layout = self.layout
        data = context.object.data
        layout.label(text="%d splats" % len(data.attributes['position'].data), icon='POINTCLOUD_DATA')
        if context.scene.render.engine != 'SPLOOT':
            layout.operator('sploot.setup_scene', text="Paint with Sploot", icon='BRUSH_DATA')


def _menu_import(self, context):
    self.layout.operator(SPLOOT_OT_import.bl_idname, text="Gaussian Splat (.ply/.splat/.spz)")


def _menu_object(self, context):
    self.layout.operator(SPLOOT_OT_from_mesh.bl_idname, icon='BRUSH_DATA')


def _menu_view(self, context):
    if any(splats.is_splats(ob) for ob in context.scene.objects):
        self.layout.operator(SPLOOT_OT_frame.bl_idname)


CLASSES = (
    SPLOOT_OT_import, SPLOOT_OT_setup, SPLOOT_OT_frame, SPLOOT_OT_camera_from_view, SPLOOT_FH_import,
    SPLOOT_OT_from_mesh, SPLOOT_OT_new_look,
    SPLOOT_PT_style, SPLOOT_PT_sidebar, SPLOOT_PT_strokes, SPLOOT_PT_sampling, SPLOOT_PT_animation, SPLOOT_PT_look, SPLOOT_PT_object,
)


def register():
    for cls in CLASSES:
        bpy.utils.register_class(cls)
    bpy.types.TOPBAR_MT_file_import.append(_menu_import)
    bpy.types.VIEW3D_MT_object_convert.append(_menu_object)
    bpy.types.VIEW3D_MT_view.append(_menu_view)


def unregister():
    bpy.types.VIEW3D_MT_view.remove(_menu_view)
    bpy.types.VIEW3D_MT_object_convert.remove(_menu_object)
    bpy.types.TOPBAR_MT_file_import.remove(_menu_import)
    for cls in reversed(CLASSES):
        bpy.utils.unregister_class(cls)
