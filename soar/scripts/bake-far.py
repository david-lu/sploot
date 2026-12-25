"""Write public/characters/gunner-far.glb: the two light figures drawn for soldiers without an animated rig.

usage: blender -b --factory-startup --python scripts/bake-far.py -- farpose.json soldier-low-diffuse.png public/characters/gunner-far.glb

`farpose.json` is the game's own idle pose of a rifleman and of a launcher soldier, from scripts/dump-far-pose.mjs,
so a soldier doesn't move when it swaps one for the other. Each is thinned to about 1,250 triangles, prop
included, with the texture's colours averaged onto its vertices.
"""
import bpy, sys, json, bmesh, numpy as np
args = sys.argv[sys.argv.index('--') + 1:]
SCALE = 1.7 * 1.33 / 1.85      # figureSize.ts: the far figures are kept at the 1.85 m the props were made for
BODY, PROP = 1050, 200         # triangles
PROP_PAINT = 1.8               # charcoal.ts: held props are brightened by ROOFTOP_PAINT, the soldier's own colours are not
bpy.ops.wm.read_factory_settings(use_empty=True)
data = json.load(open(args[0]))
img = bpy.data.images.load(args[1]); W, H = img.size
px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)[:, :, :3]
lin = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
import os
if not os.environ.get('RAW'): px = lin(px)
def build(name, part, colours):
    pos = np.array(part['pos']).reshape(-1, 3) / SCALE
    me = bpy.data.meshes.new(name)
    # The game's axes (x left, y up, z ahead) are Blender's (x, -z, y).
    me.from_pydata([(p[0], -p[2], p[1]) for p in pos], [], np.array(part['index']).reshape(-1, 3).tolist())
    att = me.color_attributes.new('Color', 'FLOAT_COLOR', 'POINT')
    att.data.foreach_set('color', np.concatenate([colours, np.ones((len(colours), 1))], axis=1).ravel())
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o)
    return o
def simplify(o, tris):
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o
    bm = bmesh.new(); bm.from_mesh(o.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4); bm.to_mesh(o.data); bm.free()
    d = o.modifiers.new('d', 'DECIMATE'); d.ratio = tris / len(o.data.polygons)
    bpy.ops.object.modifier_apply(modifier='d')
made = []
for kind, name in (('rifle', 'RifleIdle'), ('rocket', 'RocketLauncherIdle')):
    part = data[kind]
    uv = np.array(part['body']['uv']).reshape(-1, 2)
    # Each vertex takes the paint of the faces round it, by area: the corners themselves sit in the creases, which are darker.
    tri = np.array(part['body']['index']).reshape(-1, 3); P = np.array(part['body']['pos']).reshape(-1, 3)
    area = np.linalg.norm(np.cross(P[tri[:, 1]] - P[tri[:, 0]], P[tri[:, 2]] - P[tri[:, 0]]), axis=1) / 2 + 1e-12
    face = np.zeros((len(tri), 3))
    marks = [(1/3, 1/3, 1/3), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6), (0.45, 0.45, 0.1), (0.45, 0.1, 0.45), (0.1, 0.45, 0.45)]
    for w in marks:
        q = uv[tri[:, 0]] * w[0] + uv[tri[:, 1]] * w[1] + uv[tri[:, 2]] * w[2]
        face += px[np.clip(((1 - q[:, 1] % 1) * H).astype(int), 0, H - 1), np.clip((q[:, 0] % 1 * W).astype(int), 0, W - 1)]   # the file's v runs down the image
    face /= len(marks)
    acc = np.zeros((len(uv), 3)); total = np.zeros(len(uv))
    for k in range(3):
        np.add.at(acc, tri[:, k], face * area[:, None]); np.add.at(total, tri[:, k], area)
    acc = acc / total[:, None] * 9
    body = build(name, part['body'], acc / 9); simplify(body, BODY)
    prop = build(name + 'Prop', part['prop'], np.clip(np.array(part['prop']['col']).reshape(-1, 3) * PROP_PAINT, 0, 1)); simplify(prop, PROP)
    bpy.ops.object.select_all(action='DESELECT'); body.select_set(True); prop.select_set(True); bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    bpy.ops.object.shade_smooth()
    body.data.name = name
    co = np.array([v.co[:] for v in body.data.vertices])
    print('FAR', name, 'tris', len(body.data.polygons), 'verts', len(co), 'bounds (x left, -y ahead, z up)', co.min(0).round(3), co.max(0).round(3), 'muzzle in the game', [round(v, 3) for v in part['tip']])
    made.append(body)
bpy.ops.object.select_all(action='DESELECT')
for o in made:
    o.select_set(True); m = bpy.data.materials.new('far'); m.use_nodes = True; o.data.materials.append(m)
    o.data.color_attributes.active_color = o.data.color_attributes['Color']
bpy.ops.export_scene.gltf(filepath=args[2], export_format='GLB', use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_active_vertex_color_when_no_material=True, export_texcoords=False, export_normals=True)
