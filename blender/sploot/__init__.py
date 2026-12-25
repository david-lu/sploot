"""
Sploot for Blender: Gaussian splats painted as brush strokes.

Import a .ply, .splat or .spz (File > Import > Gaussian Splat), or turn
meshes into splats (Object > Convert > Mesh to Splats), and pick Sploot as
the render engine: the viewport in Rendered mode and final renders paint
each splat as a stroke, with the viewer's brushes and looks.
"""
import bpy
from bpy.app.handlers import persistent

from . import engine, settings, splats, ui


@persistent
def _on_depsgraph_update(scene, depsgraph):
    # Splats edited (or moved by modifiers): read them again.
    for update in depsgraph.updates:
        if update.is_updated_geometry and isinstance(update.id, (bpy.types.PointCloud, bpy.types.Mesh)):
            splats.invalidate(update.id)
        elif update.is_updated_geometry and isinstance(update.id, bpy.types.Object) and update.id.data is not None:
            if isinstance(update.id.data, (bpy.types.PointCloud, bpy.types.Mesh)):
                splats.invalidate(update.id.data)


@persistent
def _on_load(*_):
    splats.invalidate()


def register():
    bpy.utils.register_class(settings.SplootSettings)
    bpy.types.Scene.sploot = bpy.props.PointerProperty(type=settings.SplootSettings)
    engine.register()
    ui.register()
    bpy.app.handlers.depsgraph_update_post.append(_on_depsgraph_update)
    bpy.app.handlers.load_post.append(_on_load)


def unregister():
    bpy.app.handlers.load_post.remove(_on_load)
    bpy.app.handlers.depsgraph_update_post.remove(_on_depsgraph_update)
    ui.unregister()
    engine.unregister()
    del bpy.types.Scene.sploot
    bpy.utils.unregister_class(settings.SplootSettings)
    splats.invalidate()
