"""
Bakes the Ghibli Cloud blend's cloud card for soar's clouds (public/clouds/card.png).

Renders the blend's card face-on, orthographic, twice with Blender's Eevee: as it is (for its alpha), and with its
material's colour swapped for the normal it shades with, in the card's own frame (x right, y away from the camera,
z up). Then make_cloud_card.py packs them: rgb the normal (0.5 + n/2), a the alpha.

  python3 bake_cloud_card.py -- 'Ghibli Cloud - 1.0.blend' final 2048 16
  python3 bake_cloud_card.py -- 'Ghibli Cloud - 1.0.blend' normal 2048 8
  python3 make_cloud_card.py 2048 ../public/clouds/card.png

(Blender as a Python module: pip install bpy.)
"""
import bpy, sys, mathutils
import numpy as np
path = sys.argv[sys.argv.index('--')+1]; mode = sys.argv[sys.argv.index('--')+2]
bpy.ops.wm.open_mainfile(filepath=path)
sc = bpy.context.scene
R = int(sys.argv[sys.argv.index("--")+3]) if len(sys.argv) > sys.argv.index("--")+3 else 1024
sc.render.resolution_x = sc.render.resolution_y = R; sc.render.film_transparent = True
sc.view_settings.view_transform = 'Standard'; sc.view_settings.look = 'None'
cam = bpy.data.objects['Camera']; inst = bpy.data.objects['Cloud (Collection Instance).001']
M = inst.matrix_world
centre = M @ mathutils.Vector((0, -1, 0)); normal = (M.to_3x3() @ mathutils.Vector((0, -1, 0))).normalized()
cam.data.type = 'ORTHO'; cam.data.ortho_scale = 2.0
cam.location = centre + normal * 10; cam.rotation_euler = (-normal).to_track_quat('-Z', 'Y').to_euler()
nt = bpy.data.materials['Cloud Material'].node_tree; N = nt.nodes
ms = N['Mix Shader']; tgt = [i for i in ms.inputs if i.identifier == 'Shader_001'][0]
if mode == 'normal':
    fac = [i for i in ms.inputs if i.identifier == 'Fac'][0]
    for l in list(fac.links): nt.links.remove(l)
    fac.default_value = 1.0
    for l in list(tgt.links): nt.links.remove(l)
    # The normal Blender shades with, into the card's own frame (the inverse of the instance's rotation), 0.5 + n/2.
    vt = nt.nodes.new('ShaderNodeVectorTransform'); vt.vector_type = 'NORMAL'; vt.convert_from = 'WORLD'; vt.convert_to = 'OBJECT'
    nt.links.new(N['Normal Map'].outputs[0], vt.inputs[0])
    vm = nt.nodes.new('ShaderNodeVectorMath'); vm.operation = 'MULTIPLY_ADD'
    nt.links.new(vt.outputs[0], vm.inputs[0]); vm.inputs[1].default_value = (0.5, 0.5, 0.5); vm.inputs[2].default_value = (0.5, 0.5, 0.5)
    nt.links.new(vm.outputs[0], tgt)
sc.eevee.taa_render_samples = int(sys.argv[sys.argv.index("--")+4]) if len(sys.argv) > sys.argv.index("--")+4 else 64
sc.render.image_settings.file_format = 'OPEN_EXR'
sc.render.filepath = f'./bake_{mode}_{R}.exr'
bpy.ops.render.render(write_still=True)
img = bpy.data.images.load(sc.render.filepath); px = np.array(img.pixels[:], dtype=np.float32).reshape(R, R, 4)
np.save(f'./bake_{mode}_{R}.npy', px)
print('BAKE', mode, px[..., :3].mean(axis=(0, 1)).round(3), 'alpha mean', px[..., 3].mean().round(3))
