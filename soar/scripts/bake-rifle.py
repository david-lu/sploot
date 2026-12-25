"""Simplify the rifle the soldiers carry, for scripts/bake-props.py.

usage: blender -b --factory-startup --python scripts/bake-rifle.py -- rifle.fbx rifle.glb

Welds it, drops the loose scraps, thins it to about 1,900 triangles, and replaces its texture with six flat
tones stored at the vertices (creased where the tone or the surface turns). It comes out centred, barrel along
+z and top along +y, `LENGTH` long. soldierProps.ts builds the shotgun, the marksman's rifle and the grenade
launcher on this one: its measurements there (FRONT, BORE, TOP) are this model's.
"""
import bpy, sys, bmesh, numpy as np, math
from mathutils import Vector, Matrix
args = sys.argv[sys.argv.index('--') + 1:]
TRIS = 1900
LENGTH = 0.80     # muzzle to butt, in the soldier file's units (a little over a metre on a 2.26 m soldier)
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=args[0])
o = next(o for o in bpy.data.objects if o.type == 'MESH'); o.name = 'Rifle'
bpy.context.view_layer.objects.active = o; o.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
img = next(n.image for n in o.data.materials[0].node_tree.nodes if n.type == 'TEX_IMAGE' and n.image and n.outputs['Color'].links and n.outputs['Color'].links[0].to_socket.name == 'Base Color')
W, H = img.size; px = np.array(img.pixels[:], dtype=np.float32).reshape(H, W, 4)[:, :, :3]
px = np.where(px <= 0.04045, px / 12.92, ((px + 0.055) / 1.055) ** 2.4)   # the image is sRGB, vertex colours are linear
print('RIFLE texture', img.name, W, H, img.colorspace_settings.name)
def colour(uv):
    x = min(W - 1, max(0, int(uv[0] % 1 * W))); y = min(H - 1, max(0, int(uv[1] % 1 * H))); return px[y, x]
bm = bmesh.new(); bm.from_mesh(o.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
# Screws and other specks: shells too small to see at arm's length.
seen = set(); specks = []
for f in bm.faces:
    if f in seen: continue
    stack = [f]; shell = []; seen.add(f)
    while stack:
        g = stack.pop(); shell.append(g)
        for e in g.edges:
            for h in e.link_faces:
                if h not in seen: seen.add(h); stack.append(h)
    if sum(g.calc_area() for g in shell) < 6e-4: specks += shell
bmesh.ops.delete(bm, geom=specks, context='FACES')
print('RIFLE specks removed', len(specks), 'faces')
# Half the triangles: the shape reads the same from a few metres.
bm.to_mesh(o.data); bm.free()
d = o.modifiers.new('d', 'DECIMATE'); d.ratio = TRIS / len(o.data.polygons); d.delimit = {'UV'}
bpy.ops.object.modifier_apply(modifier='d')
bm = bmesh.new(); bm.from_mesh(o.data)
bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
uv = bm.loops.layers.uv.active
S = [(1/3, 1/3, 1/3), (0.6, 0.2, 0.2), (0.2, 0.6, 0.2), (0.2, 0.2, 0.6)]
def paint(f):
    ls = f.loops; cols = []
    for i in range(1, len(ls) - 1):
        a, b, c = ls[0][uv].uv, ls[i][uv].uv, ls[i + 1][uv].uv
        cols += [colour(a * w[0] + b * w[1] + c * w[2]) for w in S]
    return np.median(np.array(cols), axis=0)
faces = list(bm.faces); tones = np.array([paint(f) for f in faces])
# The paint in a handful of flat tones, as the game's props are: k-means on the faces' own colours.
K = 6; rng = np.random.default_rng(1); centres = tones[rng.choice(len(tones), K, replace=False)]
area = np.array([f.calc_area() for f in faces])
for _ in range(40):
    pick = np.argmin(((tones[:, None] - centres[None]) ** 2).sum(-1), axis=1)
    for i in range(K):
        if (pick == i).any(): centres[i] = np.average(tones[pick == i], axis=0, weights=area[pick == i] + 1e-9)
print('RIFLE palette', centres.round(3).tolist(), 'share', [round(float(area[pick == i].sum() / area.sum()), 2) for i in range(K)])
tag = bm.faces.layers.int.new('tone'); col = bm.loops.layers.float_color.new('Color'); uv = bm.loops.layers.uv.active
bm.faces.ensure_lookup_table()
for f, i in zip(bm.faces, pick): f[tag] = int(i)
# Flat panels become one face each, kept apart where the paint changes.
for e in bm.edges:
    fs = e.link_faces
    e.seam = len(fs) != 2 or fs[0][tag] != fs[1][tag]
bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(5), verts=bm.verts, edges=bm.edges, delimit={'SEAM'})
for f in bm.faces:
    for l in f.loops: l[col] = (*centres[f[tag]], 1)
r = bmesh.ops.triangulate(bm, faces=bm.faces)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
# Barrel along -y (the file's +z once exported), top up, the middle of its box at the origin, at its carried size.
co = np.array([v.co[:] for v in bm.verts]); lo, hi = co.min(0), co.max(0)
k = LENGTH / (hi[0] - lo[0]); mid = (lo + hi) / 2
for v in bm.verts:
    p = (Vector(v.co) - Vector(mid)) * k; v.co = (-p.y, p.x, p.z)
# Rounded where it is round, creased where two faces meet at more than 35 degrees or the paint changes.
for f in bm.faces: f.smooth = True
for e in bm.edges:
    fs = e.link_faces
    e.smooth = len(fs) == 2 and fs[0][tag] == fs[1][tag] and fs[0].normal.angle(fs[1].normal, 0) < math.radians(35)
bm.to_mesh(o.data); bm.free()
o.data.materials.clear()
m = bpy.data.materials.new('prop'); m.use_nodes = True; o.data.materials.append(m)
o.data.color_attributes.active_color = o.data.color_attributes['Color']; o.data.color_attributes.render_color_index = 0
for l in list(o.data.uv_layers): o.data.uv_layers.remove(l)
co = np.array([v.co[:] for v in o.data.vertices])
print('RIFLE tris', len(o.data.polygons), 'verts', len(co), 'bounds', co.min(0).round(3), co.max(0).round(3))
# Its profile from muzzle (y=-0.4) to butt: for the grip, the bore and the fore-end.
for y in np.arange(-0.39, 0.40, 0.03):
    sl = co[np.abs(co[:, 1] - y) < 0.016]
    if len(sl): print(f'RIFLE z-along {-y:+.2f}  up[{sl[:,2].min():+.3f},{sl[:,2].max():+.3f}]  wide[{sl[:,0].min():+.3f},{sl[:,0].max():+.3f}]')
bpy.ops.wm.save_as_mainfile(filepath=args[1].replace('.glb', '.blend'))
bpy.ops.export_scene.gltf(filepath=args[1], export_format='GLB', use_selection=True, export_yup=True, export_vertex_color='ACTIVE', export_all_vertex_colors=False, export_active_vertex_color_when_no_material=True, export_materials='EXPORT', export_texcoords=False, export_normals=True)
