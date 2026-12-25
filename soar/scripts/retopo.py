"""Clean up a sculpted model: one dense fused mesh in, a light all-quad mesh with the same colours out.

usage: blender -b --factory-startup --python scripts/retopo.py -- model.fbx out.blend <quads> <texture px> [triangles to thin it to first]

For the generated models the soldier and the mech come from (over a million triangles each, in long slivers):
  - thins it enough to remesh, then rebuilds the surface as about <quads> even quads that follow its edges
    (Blender's QuadriFlow; the mesh is scaled up for it, as it refuses edges under a tenth of a millimetre);
  - closes the pinholes the remesh leaves and pulls the new surface back onto the old;
  - unwraps it afresh and bakes the old model's colour onto it, <texture px> square. STRIP=0.045 in the
    environment leaves that share of the sheet free along the top, for bake-mech.py's swatches.
It saves the result as object `low` with its `diffuse` image packed, and the image beside it as a PNG.
Written against Blender 5.3. The model files are not in the repository: see the README.
"""
import bpy, sys, time, bmesh, os
args = sys.argv[sys.argv.index('--') + 1:]
src, out, quads, px = args[0], args[1], int(args[2]), int(args[3])
pre = int(args[4]) if len(args) > 4 else 300000
t0 = time.time()
def log(*a): print('RETOPO', round(time.time() - t0, 1), *a, flush=True)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
high = next(o for o in bpy.data.objects if o.type == 'MESH')
high.name = 'high'
bpy.context.view_layer.objects.active = high
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
log('imported', len(high.data.polygons))
# A lighter copy to remesh from: QuadriFlow only needs the shape.
low = high.copy(); low.data = high.data.copy(); low.name = 'low'
bpy.context.scene.collection.objects.link(low)
bpy.ops.object.select_all(action='DESELECT'); low.select_set(True); bpy.context.view_layer.objects.active = low
m = low.modifiers.new('d', 'DECIMATE'); m.ratio = pre / len(low.data.polygons)
bpy.ops.object.modifier_apply(modifier='d')
log('pre-decimated', len(low.data.polygons))
low.data.materials.clear()
for l in list(low.data.uv_layers): low.data.uv_layers.remove(l)
# QuadriFlow refuses a mesh with any edge under 1e-4 units, which a model 2 units tall is full of: work 100 times up.
BIG = 100.0
low.scale = (BIG,) * 3; bpy.ops.object.transform_apply(scale=True)
r = bpy.ops.object.quadriflow_remesh(mode='FACES', target_faces=quads, use_mesh_symmetry=False, use_preserve_sharp=True, use_preserve_boundary=False, smooth_normals=False, seed=0)
log('quadriflow', r, 'verts', len(low.data.vertices), 'faces', len(low.data.polygons), 'quads', sum(1 for p in low.data.polygons if p.loop_total == 4))
low.scale = (1 / BIG,) * 3; bpy.ops.object.transform_apply(scale=True)
assert 'FINISHED' in r, 'QuadriFlow refused the mesh'
# QuadriFlow leaves the odd pinhole: close each, as quads where it can, and drop two-edge vertices.
bm = bmesh.new(); bm.from_mesh(low.data)
before = sum(1 for e in bm.edges if e.is_boundary)
filled = bmesh.ops.holes_fill(bm, edges=[e for e in bm.edges if e.is_boundary], sides=0)['faces']
big = [f for f in filled if len(f.verts) > 4]
if big:
    tris = bmesh.ops.triangulate(bm, faces=big)['faces']
    bmesh.ops.join_triangles(bm, faces=tris, angle_face_threshold=3.2, angle_shape_threshold=3.2)
bmesh.ops.dissolve_verts(bm, verts=[v for v in bm.verts if len(v.link_edges) == 2 and not v.is_boundary])
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(low.data); bm.free(); low.data.update()
log('closed', before, 'open edges in', len(filled), 'holes')
# Pull the new surface back onto the original, which QuadriFlow rounds off.
sw = low.modifiers.new('s', 'SHRINKWRAP'); sw.target = high; sw.wrap_method = 'NEAREST_SURFACEPOINT'
bpy.ops.object.modifier_apply(modifier='s')
bm = bmesh.new(); bm.from_mesh(low.data)
log('non-manifold', sum(1 for e in bm.edges if not e.is_manifold), 'poles(>5)', sum(1 for v in bm.verts if len(v.link_edges) > 5))
bm.free()
bpy.ops.object.shade_smooth()
# New UVs.
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.004, area_weight=0.0)
bpy.ops.object.mode_set(mode='OBJECT')
# Room along the top of the sheet for flat swatches (bake-mech.py paints its own pieces from them).
STRIP = float(os.environ.get('STRIP', 0))
if STRIP:
    for l in low.data.uv_layers.active.data: l.uv.y *= 1 - STRIP
log('unwrapped')
# Bake the original's colour onto them.
img = bpy.data.images.new('diffuse', px, px, alpha=False)
mat = bpy.data.materials.new('body'); mat.use_nodes = True
nt = mat.node_tree; tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = img
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
bsdf.inputs['Roughness'].default_value = 0.85; bsdf.inputs['Metallic'].default_value = 0
nt.nodes.active = tex
low.data.materials.append(mat)
# The source's material: colour only, so nothing but base colour is baked.
for hm in high.data.materials:
    hb = next(n for n in hm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    for name in ('Metallic',):
        for l in list(hb.inputs[name].links): hm.node_tree.links.remove(l)
        hb.inputs[name].default_value = 0
    for l in list(hb.inputs['Normal'].links): hm.node_tree.links.remove(l)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = 1
sc.render.bake.use_selected_to_active = True
sc.render.bake.cage_extrusion = float(args[5]) if len(args) > 5 else 0.012
sc.render.bake.max_ray_distance = 0.0
sc.render.bake.margin = 6
sc.render.bake.use_pass_direct = False; sc.render.bake.use_pass_indirect = False; sc.render.bake.use_pass_color = True
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True); low.select_set(True); bpy.context.view_layer.objects.active = low
bpy.ops.object.bake(type='DIFFUSE')
log('baked')
img.filepath_raw = out.replace('.blend', '-diffuse.png'); img.file_format = 'PNG'; img.save()
img.pack()
bpy.data.objects.remove(high)
bpy.ops.wm.save_as_mainfile(filepath=out)
log('saved', out)
