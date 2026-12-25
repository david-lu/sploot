"""Rebuild the sky whale from its sculpt: public/characters/whale.bin (the skinned mesh) and whale.webp (its colours).

usage: blender -b --factory-startup --python scripts/bake-whale.py -- whale.fbx public/characters [debug.blend]

The sculpt is one fused, closed mesh of 272,540 triangles, 1.9 units long, head toward -y, caught mid-stroke: the
head lifted, the tail curled up 55 degrees. This
  - lays it out straight along its own centreline, which is the rest pose whale.ts swims from, and scales it to the
    game's whale (x left, y up, z ahead, the nose at z = 46.9 and the flukes' tips at -54.3);
  - thins it to TRIANGLES, unwraps it afresh and bakes the sculpt's colour onto that, PX square;
  - paints that sheet: flat dabs in place of the photographic grain, and a narrower range of tones;
  - skins it to the joints in JOINTS, two to a vertex, which is all skinFloor.ts blends;
  - orders the triangles along a space-filling curve, so the short runs skinFloor.ts bounds are compact.
whaleGeometry.ts documents the file's layout and reads the joints from it. Written against Blender 5.3. The sculpt is
not in the repository: see the README.
"""
import bpy, sys, os, time, bmesh, struct, json, numpy as np
args = sys.argv[sys.argv.index('--') + 1:]
src, out = args[0], args[1]
TRIANGLES, PX = 32000, 2048
STROKE = 8                  # texels: the reach of a dab of paint
TONE = (0.05, 0.90, 0.6)    # black and white come to these, in sRGB; values follow this gamma, hues stay
EYE = (11.6, 3.0, 23.7)     # the left one, in the game's units; animalPaint.ts and materials.wgsl spare it too
NOSE, TAIL = 46.9, -54.3
t0 = time.time()
def log(*a): print('WHALE', round(time.time() - t0, 1), *a, flush=True)
smoothstep = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(np.clip((x - a) / (b - a), 0, 1))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=src)
high = next(o for o in bpy.data.objects if o.type == 'MESH')
high.name = 'high'
bpy.context.view_layer.objects.active = high
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
co = np.empty(len(high.data.vertices) * 3); high.data.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
log('imported', len(high.data.polygons), 'triangles')

# --- Straighten it. The centreline is the middle of each cross-section, weighted by its width so the dorsal fin
# counts for nothing, and taken inside the body's half-width so the flippers don't either.
BODY = 0.3
cuts = np.linspace(co[:, 1].min(), co[:, 1].max(), 97)
ys, zs = [], []
for a, b in zip(cuts, cuts[1:]):
    s = co[(co[:, 1] >= a) & (co[:, 1] < b)]
    if (a + b) / 2 < 0.5: s = s[np.abs(s[:, 0]) < BODY]
    rows = np.linspace(s[:, 2].min(), s[:, 2].max() + 1e-9, 25)
    width = np.zeros(24)
    np.maximum.at(width, np.clip(np.digitize(s[:, 2], rows) - 1, 0, 23), np.abs(s[:, 0]))
    ys.append((a + b) / 2); zs.append(((rows[:-1] + rows[1:]) / 2 * width).sum() / width.sum())
ys, zs = np.array(ys), np.array(zs)
# Smooth it, carried on past both ends along the slope it leaves with.
step, pad, sigma = ys[1] - ys[0], 24, 0.07
def carried(v, times=1):
    for _ in range(times):
        v = np.concatenate([v[0] + (v[4] - v[0]) / 4 * np.arange(-pad, 0), v, v[-1] + (v[-1] - v[-5]) / 4 * np.arange(1, pad + 1)])
    return v
kernel = np.exp(-0.5 * (np.arange(-pad, pad + 1) * step / sigma) ** 2)
ys, zs = carried(ys), np.convolve(carried(zs, 2), kernel / kernel.sum(), mode='valid')
fine = np.linspace(ys[0], ys[-1], 4001)
line = np.stack([fine, np.interp(fine, ys, zs)], axis=1)
seg = line[1:] - line[:-1]
length = np.linalg.norm(seg, axis=1)
along = np.concatenate([[0], np.cumsum(length)])
tangent = seg / length[:, None]
# Each vertex keeps its distance along the centreline and its height off it.
flat = np.empty_like(co); flat[:, 0] = co[:, 0]
for i in range(0, len(co), 5000):
    p = co[i:i + 5000, 1:]
    k = ((p[:, None, :] - line[None, ::8, :]) ** 2).sum(2).argmin(1) * 8
    best = np.full(len(p), np.inf); s = np.zeros(len(p)); n = np.zeros(len(p))
    for j in range(-8, 8):
        e = np.clip(k + j, 0, len(seg) - 1)
        d = p - line[e]
        t = np.clip((d * tangent[e]).sum(1) / length[e], 0, 1)
        off = d - tangent[e] * (t * length[e])[:, None]
        dist = (off ** 2).sum(1)
        closer = dist < best
        best[closer] = dist[closer]; s[closer] = (along[e] + t * length[e])[closer]
        n[closer] = (off[:, 1] * tangent[e, 0] - off[:, 0] * tangent[e, 1])[closer]
    flat[i:i + 5000, 1] = s; flat[i:i + 5000, 2] = n
bend = np.degrees(np.arctan2(tangent[:, 1], tangent[:, 0]))
log('straightened: the centreline turned from', round(bend[pad * 40], 1), 'degrees at the nose to', round(bend[-pad * 40], 1), 'at the flukes')
# The game's size and place, still in Blender's axes here (x left, -y ahead, z up).
scale = (NOSE - TAIL) / (flat[:, 1].max() - flat[:, 1].min())
flat[:, 1] = -NOSE + (flat[:, 1] - flat[:, 1].min()) * scale
flat[:, 0] *= scale; flat[:, 2] *= scale
flat[:, 0] -= (flat[:, 0].max() + flat[:, 0].min()) / 2
high.data.vertices.foreach_set('co', flat.ravel()); high.data.update()
log('scaled by', round(scale, 3), 'bounds', flat.min(0).round(2), flat.max(0).round(2))

# --- A lighter copy.
low = high.copy(); low.data = high.data.copy(); low.name = 'low'
bpy.context.scene.collection.objects.link(low)
bpy.ops.object.select_all(action='DESELECT'); low.select_set(True); bpy.context.view_layer.objects.active = low
low.data.materials.clear()
for l in list(low.data.uv_layers): low.data.uv_layers.remove(l)
m = low.modifiers.new('d', 'DECIMATE'); m.ratio = TRIANGLES / len(low.data.polygons)
bpy.ops.object.modifier_apply(modifier='d')
bm = bmesh.new(); bm.from_mesh(low.data)
bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-4)
bmesh.ops.triangulate(bm, faces=bm.faces)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
opened = sum(1 for e in bm.edges if not e.is_manifold)
longest = max(e.calc_length() for e in bm.edges); shortest = min(e.calc_length() for e in bm.edges)
bm.to_mesh(low.data); bm.free(); low.data.update()
log('thinned to', len(low.data.polygons), 'triangles,', len(low.data.vertices), 'vertices; edges from', round(shortest, 4), 'to', round(longest, 2), '; open or shared by more than two faces:', opened)
assert not opened, 'the thinned mesh is not closed'
bpy.ops.object.shade_smooth()

# --- The joints whale.ts moves: parent, then where it is at rest. Read off the straightened body.
me = low.data
SHOULDER, ELBOW = (13.0, -3.0, 14.2), (21.5, -12.4, 9.8)
JOINTS = [(-1, 0, 0, 0), (0, 0, 0, 0), (1, 0, 0, -12), (2, 0, 0, -24), (3, 0, 0, -36)]   # the root, then four down the spine
for side in (-1, 1):                                                                       # each shoulder and the blade beyond it
    JOINTS += [(0, side * SHOULDER[0], SHOULDER[1], SHOULDER[2]), (len(JOINTS), side * ELBOW[0], ELBOW[1], ELBOW[2])]
JOINTS += [(4, 0, 0, -44), (4, 0, 0, -44)]                                                 # the tips of the flukes, left then right

P = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', P); P = P.reshape(-1, 3)
N = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('normal', N); N = N.reshape(-1, 3)
# The game's axes (x left, y up, z ahead) are Blender's (x, z, -y).
P = np.stack([P[:, 0], P[:, 2], -P[:, 1]], axis=1); N = np.stack([N[:, 0], N[:, 2], -N[:, 1]], axis=1)
tri = np.empty(len(me.polygons) * 3, dtype=np.int64); me.polygons.foreach_get('vertices', tri); tri = tri.reshape(-1, 3)
# A flipper is what lies beyond its shoulder along the arm, within the blade's girth of that line, and is joined to
# the tip. (The arm sweeps back, so the flank behind it is beyond the shoulder too, but a long way off the line.)
GIRTH = 7.0
neighbours = [[] for _ in P]
for e in me.edges: neighbours[e.vertices[0]].append(e.vertices[1]); neighbours[e.vertices[1]].append(e.vertices[0])
arm = np.array(ELBOW) - np.array(SHOULDER); reach = np.linalg.norm(arm); arm /= reach
flippers = []
for side, joint in ((-1, 5), (1, 7)):
    from_shoulder = P - np.array(SHOULDER) * (side, 1, 1)
    d = from_shoulder @ (arm * (side, 1, 1))
    off = np.sqrt(np.maximum((from_shoulder ** 2).sum(1) - d ** 2, 0))
    chest = (P[:, 2] > -10) & (P[:, 0] * side > 0)
    tip = np.argmax(np.where(chest, P[:, 0] * side, -np.inf))
    seen = np.zeros(len(P), bool); seen[tip] = True; stack = [tip]
    while stack:
        for v in neighbours[stack.pop()]:
            if not seen[v] and d[v] > 0 and off[v] < GIRTH: seen[v] = True; stack.append(v)
    log('flipper', joint, 'has', int(seen.sum()), 'vertices, out to', round(d[seen].max(), 1), 'along the arm and', round(off[seen & (d > 8)].max(), 1), 'off it; its tip', P[tip].round(1))
    flippers.append((joint, seen, d, off))
FLUKES = -40.0   # where the tail stock spreads into them

# --- New UVs: the upper surface and the lower, so the seam is the outline seen from above (round the flanks and the
# rims of the flippers and flukes). Which side a face is on is the way its normal leans once smoothed over its
# neighbours, which keeps the tubercles, pleats and dorsal fin from making islands of their own.
bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
pairs = np.array([[f.index for f in e.link_faces] for e in bm.edges])
lean = np.array([f.normal[:] for f in bm.faces])
for _ in range(40):
    spread = lean.copy()
    np.add.at(spread, pairs[:, 0], lean[pairs[:, 1]]); np.add.at(spread, pairs[:, 1], lean[pairs[:, 0]])
    lean = spread / np.linalg.norm(spread, axis=1, keepdims=True)
upper = lean[:, 2] > 0
while True:
    # Anything cut off from the main sheet on its side joins the other.
    group = np.full(len(upper), -1); sizes = []
    for f in range(len(upper)):
        if group[f] >= 0: continue
        group[f] = len(sizes); stack = [f]; n = 0
        while stack:
            g = bm.faces[stack.pop()]; n += 1
            for e in g.edges:
                for h in e.link_faces:
                    if group[h.index] < 0 and upper[h.index] == upper[f]: group[h.index] = len(sizes); stack.append(h.index)
        sizes.append((n, bool(upper[f])))
    keep = {max((n, i) for i, (n, side) in enumerate(sizes) if side == which)[1] for which in (True, False)}
    if len(sizes) == 2: break
    stray = ~np.isin(group, list(keep)); upper[stray] = ~upper[stray]
# The flippers and the flukes come away as sheets of their own, which pack closer.
part = np.zeros(len(tri), int)
for k, (joint, seen, d, off) in enumerate(flippers): part[(seen[tri] & (d[tri] > 2)).all(1)] = k + 1
part[(P[tri][:, :, 2] < FLUKES).all(1)] = 3
sheet = part * 2 + upper
for e in bm.edges: e.seam = bool(sheet[e.link_faces[0].index] != sheet[e.link_faces[1].index])
seams = sum(1 for e in bm.edges if e.seam)
bm.to_mesh(me); bm.free()
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.unwrap(method='MINIMUM_STRETCH', margin=0.01)
bpy.ops.uv.pack_islands(rotate=True, margin=0.01)
bpy.ops.object.mode_set(mode='OBJECT')
uv = np.empty(len(me.loops) * 2); me.uv_layers.active.data.foreach_get('uv', uv); uv = uv.reshape(-1, 3, 2)
corner = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('vertex_index', corner)
at = np.empty(len(me.vertices) * 3); me.vertices.foreach_get('co', at); at = at.reshape(-1, 3)[corner].reshape(-1, 3, 3)
drawn = np.abs(np.cross(uv[:, 1] - uv[:, 0], uv[:, 2] - uv[:, 0])) / 2
skin = np.linalg.norm(np.cross(at[:, 1] - at[:, 0], at[:, 2] - at[:, 0]), axis=1) / 2
density = np.sqrt(drawn / skin) * PX
log('unwrapped in', len(set(sheet.tolist())), 'sheets along', seams, 'edges; they fill', round(drawn.sum(), 3), 'of the image at', np.percentile(density, [2, 50, 98]).round(1), 'texels a unit (2nd, 50th and 98th percentile of the faces)')
img = bpy.data.images.new('diffuse', PX, PX, alpha=False)
mat = bpy.data.materials.new('whale'); mat.use_nodes = True
nt = mat.node_tree; tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = img
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
bsdf.inputs['Roughness'].default_value = 0.85
nt.nodes.active = tex
low.data.materials.append(mat)
# The source's material: colour only, so nothing but base colour is baked. The archive's PNG is the same sheet as
# the JPEG inside the FBX, uncompressed.
for hm in high.data.materials:
    hb = next(n for n in hm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    colour = hb.inputs['Base Color'].links[0].from_node
    if os.path.exists(src[:-4] + '.png'): colour.image = bpy.data.images.load(src[:-4] + '.png')
    for l in list(hb.inputs['Metallic'].links): hm.node_tree.links.remove(l)
    hb.inputs['Metallic'].default_value = 0
    for l in list(hb.inputs['Normal'].links): hm.node_tree.links.remove(l)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = 1
sc.render.bake.use_selected_to_active = True
sc.render.bake.cage_extrusion = 0.5
sc.render.bake.max_ray_distance = 0.0
sc.render.bake.margin = STROKE + 2
sc.render.bake.use_pass_direct = False; sc.render.bake.use_pass_indirect = False; sc.render.bake.use_pass_color = True
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True); low.select_set(True); bpy.context.view_layer.objects.active = low
bpy.ops.object.bake(type='DIFFUSE')
log('baked')

# --- Paint it. The sculpt's sheet is close to a photograph, near black with white markings. Each texel takes the
# mean of whichever quarter of its surroundings varies least (Kuwahara's filter), which lays the detail down as flat
# dabs with their edges kept, and the tones are drawn in from both ends. The eyes are left as they were baked.
px = np.empty(PX * PX * 4, dtype=np.float32); img.pixels.foreach_get(px); px = px.reshape(PX, PX, 4)[:, :, :3]
k = STROKE + 1
def quarter(v):   # the mean over the k by k texels that start at each one
    c = np.cumsum(np.cumsum(np.pad(v, ((1, k - 1), (1, k - 1), (0, 0)), mode='edge'), 0), 1)
    return (c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]) / (k * k)
mean = quarter(px); spread = (quarter(px * px) - mean * mean).sum(2, keepdims=True)
dabs = least = None
for dy in (STROKE, 0):
    for dx in (STROKE, 0):
        m, v = np.roll(mean, (dy, dx), (0, 1)), np.roll(spread, (dy, dx), (0, 1))
        if dabs is None: dabs, least = m, v
        else: dabs = np.where(v < least, m, dabs); least = np.minimum(v, least)
rows, cols = np.mgrid[0:PX, 0:PX]
for side in (-1, 1):
    eye = np.linalg.norm(P - np.array(EYE) * (side, 1, 1), axis=1).argmin()
    u, v = next(uv.reshape(-1, 2)[l] for l in range(len(corner)) if corner[l] == eye) * PX
    near = 1 - smoothstep(np.hypot(cols + 0.5 - u, rows + 0.5 - v), 1.2 * density.mean(), 2.4 * density.mean())
    dabs = dabs + (px - dabs) * near[:, :, None]
value = np.maximum(dabs @ np.array([0.2126, 0.7152, 0.0722]), 1e-4)[:, :, None]
dabs = TONE[0] + dabs * (TONE[1] - TONE[0]) * value ** (TONE[2] - 1)
img.pixels.foreach_set(np.concatenate([np.clip(dabs, 0, 1), np.ones((PX, PX, 1))], axis=2).astype(np.float32).ravel())
img.file_format = 'WEBP'
img.save(filepath=out + '/whale.webp', quality=90)
log('painted')

# --- Skin it.
# The spine, as whaleGeometry.ts had it: joint 0 ahead of z = 6, then one joint every 12 units back to the fourth.
spine = np.clip((6 - P[:, 2]) / 12, 0, 4)
a = np.floor(spine).astype(int); b = np.ceil(spine).astype(int); w = spine - a
for joint, seen, d, off in flippers:
    # The trunk hands over to the shoulder across the root, the shoulder to the blade around the elbow.
    root = smoothstep(d, 0, 5) * (1 - smoothstep(off, 5.5, GIRTH))
    outer = smoothstep(d, reach - 5, reach + 7)
    inner = seen & (outer <= 0)
    a[inner] = np.round(spine[inner]).astype(int); b[inner] = joint; w[inner] = root[inner]
    blade = seen & (outer > 0)
    a[blade] = joint; b[blade] = joint + 1; w[blade] = outer[blade]
# The outer half of each fluke flexes about its own joint.
span = np.abs(P[:, 0]).max(where=P[:, 2] < -40, initial=0)
for side, joint in ((-1, 9), (1, 10)):
    flex = smoothstep(P[:, 0] * side / span, 0.3, 1) * smoothstep(-P[:, 2], 43, 48)
    tips = (flex > 0) & (a == 4)
    b[tips] = joint; w[tips] = flex[tips]
log('flukes span', round(span, 1))
same = a == b
w[same] = 0

# One vertex for each corner that shares a position and a UV, the triangles in order along a Morton curve.
uv = np.empty(len(me.loops) * 2); me.uv_layers.active.data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
loop_vertex = np.empty(len(me.loops), dtype=np.int64); me.loops.foreach_get('vertex_index', loop_vertex)
loop_start = np.empty(len(me.polygons), dtype=np.int64); me.polygons.foreach_get('loop_start', loop_start)
centre = P[tri].mean(1)
cell = ((centre - P.min(0)) / (P.max(0) - P.min(0)).max() * 1023).astype(np.int64)
def spread(v):
    v = (v | (v << 16)) & 0x030000FF; v = (v | (v << 8)) & 0x0300F00F
    v = (v | (v << 4)) & 0x030C30C3; return (v | (v << 2)) & 0x09249249
order = np.argsort(spread(cell[:, 0]) | (spread(cell[:, 1]) << 1) | (spread(cell[:, 2]) << 2), kind='stable')
corners, index, key = [], [], {}
for f in order:
    for c in range(3):
        l = loop_start[f] + c
        k = (int(loop_vertex[l]), round(uv[l, 0] * 65535), round(uv[l, 1] * 65535))
        if k not in key: key[k] = len(corners); corners.append(k)
        index.append(key[k])
corners = np.array(corners); V = corners[:, 0]
assert len(corners) < 65536
lo, hi = P.min(0), P.max(0)
position = np.round((P[V] - lo) / (hi - lo) * 65535).astype('<u2')
normal = np.round(N[V] / np.linalg.norm(N[V], axis=1, keepdims=True) * 127).astype('i1')
texture = corners[:, 1:].astype('<u2')
skin = np.stack([a[V], b[V], np.round(w[V] * 255)], axis=1).astype('u1')
with open(out + '/whale.bin', 'wb') as f:
    f.write(struct.pack('<3I', len(corners), len(index), len(JOINTS)))
    f.write(np.array(JOINTS, dtype='<f4').tobytes())
    f.write(np.concatenate([lo, hi]).astype('<f4').tobytes())
    f.write(position.tobytes()); f.write(texture.tobytes()); f.write(np.array(index, dtype='<u2').tobytes())
    f.write(normal.tobytes()); f.write(skin.tobytes())
log('wrote', len(corners), 'vertices (', len(P), 'before the UV seams ),', len(index) // 3, 'triangles')
if len(args) > 2:
    # To look at: each vertex coloured by how far it follows a shoulder (red), a blade (green) or a fluke's tip (blue).
    shade = np.zeros((len(P), 4)); shade[:, 3] = 1
    for c, joints in enumerate(((5, 7), (6, 8), (9, 10))):
        shade[:, c] = np.where(np.isin(b, joints), w, 0) + np.where(np.isin(a, joints), 1 - w, 0)
    me.color_attributes.new('skin', 'FLOAT_COLOR', 'POINT').data.foreach_set('color', shade.ravel())
    json.dump({'joints': JOINTS}, open(args[2].replace('.blend', '.json'), 'w'))
    bpy.ops.wm.save_as_mainfile(filepath=args[2])
