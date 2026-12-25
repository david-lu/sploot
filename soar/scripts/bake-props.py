"""Write public/characters/gunner-props.glb: the rifle (bake-rifle.py) and the rocket launcher, each fitted to the right hand.

usage: blender -b --factory-startup --python scripts/bake-props.py -- old-props.glb rifle.glb public/characters/gunner-props.glb

`old-props.glb` is the file this one replaced, for Quaternius's Rocket Launcher and the way a prop is turned in the hand:
    git show 0b2c4e5:soar/public/characters/gunner-props.glb > old-props.glb
"""
import bpy, sys
from mathutils import Vector, Quaternion
args = sys.argv[sys.argv.index('--') + 1:]
GRIP = Vector((0, -0.065, -0.145))     # the middle of the rifle's pistol grip, in its own frame (file axes: top +y, barrel +z)
PALM = Vector((-0.035, 0.06, -0.005))  # where the right fist closes, in hand_r's frame (y to the knuckles, -x the palm, z the thumb)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=args[0])
smg = bpy.data.objects['ScifiSMG']; launcher = bpy.data.objects['RocketLauncher']
turn = smg.rotation_quaternion.copy()
print('PROPS old smg loc', [round(v, 3) for v in smg.location], 'rot', [round(v, 3) for v in turn], 'launcher loc', [round(v, 3) for v in launcher.location])
bpy.data.objects.remove(smg)
before = set(bpy.data.objects)
bpy.ops.import_scene.gltf(filepath=args[1])
rifle = next(o for o in bpy.data.objects if o not in before and o.type == 'MESH'); rifle.name = 'Rifle'; rifle.data.name = 'Rifle'
# File axes (x, y, z) are Blender's (x, -z, y).
to_bl = lambda v: Vector((v.x, -v.z, v.y))
rifle.rotation_mode = 'QUATERNION'; rifle.rotation_quaternion = turn
rifle.location = to_bl(PALM) - turn @ to_bl(GRIP)
print('PROPS rifle loc', [round(v, 3) for v in rifle.location])
# The launcher was seated in the robot's larger hand: bring it in by as much as the palm has moved.
launcher.location += to_bl(PALM - PALM / 0.72)
for o in (rifle, launcher):
    print('PROPS', o.name, 'colour attrs', [(a.name, a.domain, a.data_type) for a in o.data.color_attributes], 'polys', len(o.data.polygons))
bpy.ops.object.select_all(action='DESELECT'); rifle.select_set(True); launcher.select_set(True)
bpy.ops.export_scene.gltf(filepath=args[2], export_format='GLB', use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_active_vertex_color_when_no_material=True, export_texcoords=False, export_normals=True)
