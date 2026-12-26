"""Bake public/characters/spider.glb from the "Iron Legion Mech" (a Meshy model: one fused, unrigged sculpt of 1.45
million triangles): a six-legged tank with a turret.

usage: blender -b --factory-startup --python scripts/bake-spider.py -- path/to/iron-legion.fbx public/characters/spider.glb

The game needs it to walk on its own legs over floors and walls, turn its turret and raise its gun, so this:

  - stands it 3.1 m to the top of its turret in the game's axes (+z ahead, +y up, +x its left), over the middle
    of its six hips;
  - takes the sculpt apart at its joints BEFORE remeshing: the hull, the turret, the gun's mantlet, and one leg
    as a femur, a tibia and a foot. Each piece is closed over where it was cut and thinned on its own, to a
    budget of its own, into the flat panels and straight edges it's made of (`straighten`): a rigid part with
    crisp edges, a few big faces to a panel, and no open or shared-by-three edges;
  - keeps ONE leg. The sculpt's six differ by a few centimetres and are otherwise the same leg, so the best of
    them (the front left) is cut once and the file hangs the same three meshes on all six hips;
  - turns the barrel on a lathe from the sculpt's own radii: ten sides, a ring wherever the radius changes;
  - unwraps the pieces onto one sheet and paints it: the sculpt's colour (near black, with a white line down
    every edge) gives only how light each part is, and the sheet is painted afresh in a dark gunmetal, in brush
    strokes laid in space that stop at the edge of each armour plate, with the plates' standing edges caught
    lighter and their creases darker. What a cut closed over is painted from a flat swatch along the top of
    the sheet;
  - turns a clean ball for each joint of the leg, and adds the lamp on its turret, a drum in the gun's trunnion
    and a point at the gun's mouth.

Every piece is an object with its origin at its joint, parented the way it hangs, for spiderView.ts to pose by name:

    hull > turret > gun > muzzle
    hull > turret > lamp
    hull > hipLF > femurLF > tibiaLF > footLF > toeLF            (and RF, LM, RM, LR, RR)

A hip turns about the hull's upright (yaw: the leg's own plane swings round), the femur and the tibia tip in that
plane, and the foot turns at the ankle to lie on whatever it stands on. In a leg's own frame +z is out along it,
+y is up and the joints tip about x. The joints are the balls the sculpt has there: a cut passes beside or
through a ball's middle, so a ball stays whole or its halves turn about the one centre.

Every length below is in the sculpt's own units as it imports (it is 1.9 across), read off it. SCALE makes
them metres. FEET in src/spider.ts are where this stands its feet, and its hips, lengths and boxes are from here.
"""
import bpy, bmesh, sys, math, os, time
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

args = sys.argv[sys.argv.index('--') + 1:]
source, out = args[0], args[1]
t0 = time.time()
def log(*a): print('BAKE', round(time.time() - t0, 1), *a, flush=True)

SCALE = 2.6
# --- Where it's cut, in the sculpt's units: x to its left, h up from the ground, z ahead (from the middle of its bounds).
TURRET = 0.815                      # the hull's deck: the turret is what's above it
GUN = 0.02                          # the turret's face: the gun is what's ahead of it
BARREL = 0.16                       # where the mantlet ends and the plain barrel begins
RING = (0.0, -0.285)                # the middle of the turret ring (x, z)
TRUNNION = (0.93, 0.085)            # where the gun tips (h, z)
MIDDLE = -0.16                      # the middle of its hips (z): the model's own origin
LAMP = (0.02, 1.14, -0.085)         # the mouth of the hooded sensor on top of the turret (x, h, z)
# The six legs as the sculpt has them: the way each points (degrees round from ahead, + to its left), where its
# line crosses the middle (z), and how far out along it and how high its hip ball is.
LEGS = {'LF': (47.3, -0.139, 0.411, 0.439), 'RF': (-54.1, -0.019, 0.350, 0.427), 'LM': (88.7, -0.162, 0.435, 0.425),
        'RM': (-89.9, -0.171, 0.406, 0.432), 'LR': (125.4, -0.268, 0.380, 0.439), 'RR': (-138.5, -0.167, 0.434, 0.438)}
# Where the game hangs them: the same either side. (x, z) of a left hip, its height, and the way the leg rests.
HIPS = {'F': ((0.293, 0.163), 50.7), 'M': ((0.420, -0.161), 89.3), 'R': ((0.299, -0.490), 132.0)}
HIP_H = 0.433
# The one leg that's kept, in its own plane (r out along it, h up): its hip, knee and ankle balls, and its toe.
KEPT = 'LF'
HIP, KNEE, ANKLE, TOE = (0.411, 0.439), (0.664, 0.603), (0.882, 0.173), (0.921, 0.012)
BALL = 0.036                        # a hip ball's radius: a leg starts this far inside its middle
# The balls themselves: which piece each turns with, its middle, and its radius.
BALLS = {'femur': (HIP, 0.041), 'tibia': (KNEE, 0.036), 'foot': (ANKLE, 0.034)}
KNEE_CUT = 0.630                    # the femur ends and the tibia (with the knee's ball) begins at this r
LEG_WIDE = 0.13                     # half a leg's breadth, and room
ROOF = (0.155, 0.75)                # a leg is under a plane this far over its hip ball's middle, rising this steeply outward
# How many triangles each piece is thinned to, and how nearly in one plane (degrees) two faces are to be one panel.
TRIANGLES = {'hull': 1500, 'turret': 900, 'mantlet': 70, 'femur': 110, 'tibia': 260, 'foot': 80}
PLANE = 4
# Faces this near one plane (degrees) are one plate of armour, to be painted as one.
PLATE = 12
# A vertex this far off the sculpt (its units) is a spike the thinning left, not surface.
SPIKE = 0.012
# Two faces that meet at more than this many degrees meet in a crisp edge.
CREASE = 28
TEXTURE = 2048                      # what's baked and painted; the sheet in the file is half this
STRIP = 0.045
# Nothing finer than this is kept (in the sculpt's units).
FINE = 2e-5

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.fbx(filepath=source)
high = next(o for o in bpy.data.objects if o.type == 'MESH')
high.name = 'high'
bpy.context.view_layer.objects.active = high
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
log('imported', len(high.data.polygons), 'faces')

def activate(o):
    bpy.ops.object.select_all(action='DESELECT'); o.select_set(True); bpy.context.view_layer.objects.active = o

# A lighter copy to cut up and thin from: that only needs the shape.
work = high.copy(); work.data = high.data.copy(); work.name = 'work'
bpy.context.scene.collection.objects.link(work)
activate(work)
m = work.modifiers.new('d', 'DECIMATE'); m.ratio = 500000 / len(work.data.polygons)
bpy.ops.object.modifier_apply(modifier='d')
m = work.modifiers.new('t', 'TRIANGULATE'); bpy.ops.object.modifier_apply(modifier='t')
log('thinned to', len(work.data.polygons))

def arrays(mesh):
    co = np.empty(len(mesh.vertices) * 3, dtype=np.float32); mesh.vertices.foreach_get('co', co)
    tri = np.empty(len(mesh.polygons) * 3, dtype=np.int32); mesh.polygons.foreach_get('vertices', tri)
    return co.reshape(-1, 3).astype(np.float64), tri.reshape(-1, 3)

# The sculpt faces -y and stands along z. Into x left, h up, z ahead, about the middle of its bounds.
raw, _ = arrays(work.data)
lo, hi = raw.min(0), raw.max(0)
def framed(p): return np.stack([p[:, 0] - (lo[0] + hi[0]) / 2, p[:, 2] - lo[2], -(p[:, 1] - (lo[1] + hi[1]) / 2)], 1)
work.data.vertices.foreach_set('co', framed(raw).astype(np.float32).ravel()); work.data.update()

def leg_frame(name):
    az, oz, r, h = LEGS[name]
    a = math.radians(az)
    return np.array([math.sin(a), math.cos(a)]), np.array([math.cos(a), -math.sin(a)]), np.array([0.0, oz]), r, h
def in_leg(points, name, room=0.0):
    """Along a leg (r), across it (t), and whether a point is the leg's: past where its hip ball starts, no wider than a leg, under its roof."""
    u, t, o, hip, _ = leg_frame(name)
    rel = points[:, [0, 2]] - o
    r, across = rel @ u, rel @ t
    start = hip - BALL
    return r, across, (r >= start - room) & (np.abs(across) < LEG_WIDE + room) & (points[:, 1] < HIP[1] + ROOF[0] - BALL * ROOF[1] + ROOF[1] * (r - start) + room)
tibia_way = np.array(ANKLE) - np.array(KNEE); tibia_way /= np.linalg.norm(tibia_way)

# Score the sculpt along every plane a piece ends at, so each piece's edge is a clean line of the plane's own and
# not the ragged edge of whichever triangles fell either side. (Only the faces near a plane's own piece are scored.)
bm = bmesh.new(); bm.from_mesh(work.data)
def score(point, normal, near):
    bm.faces.ensure_lookup_table()
    centre = np.array([f.calc_center_median()[:] for f in bm.faces])
    faces = [bm.faces[i] for i in np.nonzero(near(centre))[0]]
    geom = set(faces)
    for f in faces: geom.update(f.edges); geom.update(f.verts)
    bmesh.ops.bisect_plane(bm, geom=list(geom), dist=FINE, plane_co=Vector(point), plane_no=Vector(normal).normalized())
everywhere = lambda c: np.ones(len(c), bool)
score((0, TURRET, 0), (0, 1, 0), everywhere)
score((0, 0, GUN), (0, 0, 1), lambda c: c[:, 1] > TURRET - 0.03)
score((0, 0, BARREL), (0, 0, 1), lambda c: c[:, 1] > TURRET - 0.03)
for name in LEGS:
    u, t, o, hip, _ = leg_frame(name)
    start = hip - BALL
    near = lambda c, name=name: in_leg(c, name, 0.04)[2]
    at = lambda r, across=0.0, h=0.0: (o[0] + u[0] * r + t[0] * across, h, o[1] + u[1] * r + t[1] * across)
    score(at(start), (u[0], 0, u[1]), near)
    score(at(start, LEG_WIDE), (t[0], 0, t[1]), near)
    score(at(start, -LEG_WIDE), (t[0], 0, t[1]), near)
    score(at(start, 0, HIP[1] + ROOF[0] - BALL * ROOF[1]), (-ROOF[1] * u[0], 1, -ROOF[1] * u[1]), near)
    if name == KEPT:
        score(at(KNEE_CUT), (u[0], 0, u[1]), near)
        score(at(ANKLE[0], 0, ANKLE[1]), (tibia_way[0] * u[0], tibia_way[1], tibia_way[0] * u[1]), lambda c, near=near: near(c) & (c[:, 1] < 0.4))
bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=FINE)
bm.to_mesh(work.data); bm.free(); work.data.update()
P, tris = arrays(work.data)
C = P[tris].mean(1)                 # each triangle's middle
log('scored', len(tris), 'triangles; bounds', P.min(0).round(3), P.max(0).round(3))

legs = {name: in_leg(C, name) for name in LEGS}
any_leg = np.zeros(len(C), bool)
for r, across, inside in legs.values(): any_leg |= inside
r, across, kept = legs[KEPT]
past_ankle = (np.stack([r, C[:, 1]], 1) - np.array(ANKLE)) @ tibia_way >= 0
# The balls in the kept leg's joints are turned afresh (below), so the sculpt's own are left out of its pieces.
u, t, o, _, _ = leg_frame(KEPT)
def leg_point(j): return np.array([o[0] + u[0] * j[0], j[1], o[1] + u[1] * j[0]])
ball = np.zeros(len(C), bool)
for centre, radius in BALLS.values(): ball |= np.linalg.norm(C - leg_point(centre), axis=1) < radius * 1.03
kept &= ~ball
REGION = {
    'hull': (C[:, 1] < TURRET) & ~any_leg,
    'turret': (C[:, 1] >= TURRET) & (C[:, 2] < GUN),
    'mantlet': (C[:, 1] >= TURRET) & (C[:, 2] >= GUN) & (C[:, 2] < BARREL),
    'femur': kept & (r < KNEE_CUT),
    'tibia': kept & (r >= KNEE_CUT) & ~past_ankle,
    'foot': kept & (r >= KNEE_CUT) & past_ankle,
}

def piece(name, mask):
    """The sculpt's triangles in a region as an object of their own: scraps dropped, the cuts closed over."""
    used = np.unique(tris[mask]); remap = np.full(len(P), -1); remap[used] = np.arange(len(used))
    mesh = bpy.data.meshes.new(name + '-src')
    mesh.from_pydata(P[used].tolist(), [], remap[tris[mask]].tolist())
    bm = bmesh.new(); bm.from_mesh(mesh)
    # Loose shells: the big ones are the piece. A scrap is a sliver of the piece next door that a cut left on this side.
    seen, shells = set(), []
    for f in bm.faces:
        if f in seen: continue
        stack, shell = [f], []; seen.add(f)
        while stack:
            g = stack.pop(); shell.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h not in seen: seen.add(h); stack.append(h)
        shells.append(shell)
    area = [sum(f.calc_area() for f in s) for s in shells]
    scraps = [f for s, a in zip(shells, area) if a < 0.02 * max(area) for f in s]
    if scraps: bmesh.ops.delete(bm, geom=scraps, context='FACES')
    loose = [v for v in bm.verts if not v.link_faces]
    if loose: bmesh.ops.delete(bm, geom=loose, context='VERTS')
    edges = [e for e in bm.edges if e.is_boundary]
    bmesh.ops.holes_fill(bm, edges=edges, sides=0)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 3])
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=FINE)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=FINE)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    left = sum(1 for e in bm.edges if not e.is_manifold)
    shortest = min(e.calc_length() for e in bm.edges)
    bm.to_mesh(mesh); bm.free()
    o = bpy.data.objects.new(name + '-src', mesh); bpy.context.scene.collection.objects.link(o)
    log('cut', name, len(mesh.polygons), 'triangles,', len(shells), 'shells,', len(scraps), 'scrap faces,', len(edges), 'open edges closed,', left, 'left unsound; shortest edge', f'{shortest:.1e}')
    return o

def straighten(name, src, triangles):
    """A piece as its own flat panels and straight edges: thinned by what each vertex costs the shape (so a flat
    panel goes down to a few big faces and a crease stays where it is), panels in one plane merged into one face,
    then faces of four sides wherever two triangles lie flat together."""
    low = src.copy(); low.data = src.data.copy(); low.name = name
    bpy.context.scene.collection.objects.link(low)
    activate(low)
    m = low.modifiers.new('d', 'DECIMATE'); m.ratio = min(1, triangles / max(1, len(low.data.polygons)))
    bpy.ops.object.modifier_apply(modifier='d')
    bm = bmesh.new(); bm.from_mesh(low.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-4)
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges[:], dist=1e-4)
    bmesh.ops.dissolve_limit(bm, angle_limit=math.radians(PLANE), verts=bm.verts[:], edges=bm.edges[:], delimit={'NORMAL'})
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method='BEAUTY', ngon_method='BEAUTY')
    bmesh.ops.join_triangles(bm, faces=[f for f in bm.faces if len(f.verts) == 3], angle_face_threshold=math.radians(PLANE), angle_shape_threshold=math.radians(50))
    # What thinning leaves that isn't surface: edges with no face, faces of no area, a fin of faces standing on
    # an edge that already has its two. Then any hole that leaves is closed.
    for _ in range(4):
        fins = set()
        for e in bm.edges:
            if len(e.link_faces) > 2: fins.update(sorted(e.link_faces, key=lambda f: f.calc_area())[:-2])
        flat = [f for f in bm.faces if f.calc_area() < 1e-9]
        if fins or flat: bmesh.ops.delete(bm, geom=list(fins | set(flat)), context='FACES')
        wires = [e for e in bm.edges if not e.link_faces]
        if wires: bmesh.ops.delete(bm, geom=wires, context='EDGES')
        loose = [v for v in bm.verts if not v.link_edges]
        if loose: bmesh.ops.delete(bm, geom=loose, context='VERTS')
        gaps = [e for e in bm.edges if e.is_boundary]
        if gaps:
            made = bmesh.ops.holes_fill(bm, edges=gaps, sides=0)['faces']
            bmesh.ops.triangulate(bm, faces=[f for f in made if len(f.verts) > 4])
        if not (fins or flat or wires or gaps): break
    # Thinning can also leave a vertex standing off the surface on a spike. Each is folded back into its nearest neighbour.
    near = BVHTree.FromObject(src, bpy.context.evaluated_depsgraph_get())
    spikes = 0
    for _ in range(6):
        off = [v for v in bm.verts if (near.find_nearest(v.co)[3] or 0) > SPIKE]
        if not off: break
        spikes += len(off)
        for v in off:
            if not v.is_valid or not v.link_edges: continue
            other = min(v.link_edges, key=lambda e: e.calc_length()).other_vert(v)
            bmesh.ops.pointmerge(bm, verts=[v, other], merge_co=other.co)
    if spikes:
        flat = [f for f in bm.faces if f.calc_area() < 1e-9]
        if flat: bmesh.ops.delete(bm, geom=flat, context='FACES')
        log('folded', spikes, 'spikes off the', name)
    if name in BALLS:
        # Its ball: turned afresh, a little proud of where the sculpt's was.
        centre, radius = BALLS[name]
        made = bmesh.ops.create_uvsphere(bm, u_segments=8, v_segments=5, radius=radius * 1.05)['verts']
        for v in made: v.co += Vector(leg_point(centre))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(low.data); bm.free(); low.data.update()
    log('straightened', name, len(low.data.polygons), 'faces')
    return low

lows = {}
for name, mask in REGION.items():
    src = piece(name, mask)
    lows[name] = straighten(name, src, TRIANGLES[name])
    bpy.data.objects.remove(src)

# --- The barrel, on a lathe: the sculpt's own radius at each station along it, a ring wherever that changes.
ahead = (C[:, 1] >= TURRET) & (C[:, 2] >= BARREL)
bv = np.unique(tris[ahead]); bp = P[bv]
axis = np.array([(bp[:, 0].min() + bp[:, 0].max()) / 2, (bp[:, 1].min() + bp[:, 1].max()) / 2])
mouth = bp[:, 2].max()
stations = np.arange(BARREL, mouth, 0.006)
radius = np.array([np.hypot(*(bp[np.abs(bp[:, 2] - z) < 0.006][:, :2] - axis).T).max() if (np.abs(bp[:, 2] - z) < 0.006).any() else np.nan for z in stations])
keep = ~np.isnan(radius); stations, radius = stations[keep], radius[keep]
def simplify(z, r, tol):
    """Douglas-Peucker: the fewest stations that keep the profile within `tol`."""
    if len(z) < 3: return list(range(len(z)))
    d = np.abs((r - r[0]) - (r[-1] - r[0]) * (z - z[0]) / (z[-1] - z[0]))
    i = int(d.argmax())
    if d[i] < tol: return [0, len(z) - 1]
    left, right = simplify(z[:i + 1], r[:i + 1], tol), simplify(z[i:], r[i:], tol)
    return left + [i + k for k in right[1:]]
ringed = simplify(stations, radius, 0.006)
SIDES = 10
bm = bmesh.new()
def ring(z, r): return [bm.verts.new((axis[0] + r * math.cos(2 * math.pi * k / SIDES), axis[1] + r * math.sin(2 * math.pi * k / SIDES), z)) for k in range(SIDES)]
profile = [(stations[i], radius[i]) for i in ringed]
# (Closed at the mantlet, and at the mouth a bore: in to half the radius, and back down the barrel.)
profile = profile + [(mouth, radius[ringed[-1]]), (mouth, radius[ringed[-1]] * 0.55), (mouth - 0.05, radius[ringed[-1]] * 0.5)]
rows = [ring(z, r) for z, r in profile]
for a, b in zip(rows, rows[1:]):
    for k in range(SIDES): bm.faces.new([a[k], a[(k + 1) % SIDES], b[(k + 1) % SIDES], b[k]])
def fan(row, flip):
    """An end closed with quads: a strip of them across the ring."""
    for k in range(SIDES // 2 - 1):
        quad = [row[k], row[k + 1], row[SIDES - 2 - k], row[SIDES - 1 - k]]
        bm.faces.new(quad[::-1] if flip else quad)
fan(rows[0], True); fan(rows[-1], False)
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
mesh = bpy.data.meshes.new('barrel'); bm.to_mesh(mesh); bm.free()
lows['barrel'] = bpy.data.objects.new('barrel', mesh); bpy.context.scene.collection.objects.link(lows['barrel'])
BORE = len(profile) - 2             # rows from here on are the bore: painted, not baked
log('barrel', len(profile), 'rings of', SIDES, 'axis', axis.round(3), 'mouth', round(float(mouth), 3), 'radius', radius.min().round(3), radius.max().round(3))

# --- One sheet for all of it. Each face remembers its piece, whether a cut made it (so it's painted, not baked),
# and which plate it's part of: the faces that run on from it with no more than PLATE degrees between them.
surface = BVHTree.FromPolygons(P.tolist(), tris.tolist())
PIECES = list(lows)
plates = 0
for name, o in lows.items():
    mesh = o.data
    part = mesh.attributes.new('part', 'INT', 'FACE'); inner = mesh.attributes.new('inner', 'INT', 'FACE')
    plate = mesh.attributes.new('plate', 'INT', 'FACE')
    bm = bmesh.new(); bm.from_mesh(mesh); bm.faces.ensure_lookup_table()
    mine = {}
    for f in bm.faces:
        if f.index in mine: continue
        stack = [f]; mine[f.index] = plates
        while stack:
            g = stack.pop()
            for e in g.edges:
                if len(e.link_faces) != 2 or e.calc_face_angle(math.pi) > math.radians(PLATE): continue
                for h in e.link_faces:
                    if h.index not in mine: mine[h.index] = plates; stack.append(h)
        plates += 1
    bm.free()
    for i, k in mine.items(): plate.data[i].value = k
    for f in mesh.polygons:
        part.data[f.index].value = PIECES.index(name)
        # (Inside the sculpt, where nothing of its surface is near: the face closes a cut.)
        hit = surface.find_nearest(f.center)
        deep = hit[0] is None or hit[3] > 0.012
        if name == 'barrel': deep = min(v for v in f.vertices) >= BORE * SIDES or all(abs(mesh.vertices[v].co.z - BARREL) < 1e-6 for v in f.vertices)
        inner.data[f.index].value = 1 if deep else 0
activate(lows['hull'])
for o in lows.values(): o.select_set(True)
bpy.ops.object.join()
low = lows['hull']; low.name = 'low'
bpy.ops.object.mode_set(mode='EDIT'); bpy.ops.mesh.select_all(action='SELECT')
bpy.ops.uv.smart_project(angle_limit=1.15, island_margin=0.004, area_weight=0.0)
bpy.ops.object.mode_set(mode='OBJECT')
for l in low.data.uv_layers.active.data: l.uv.y *= 1 - STRIP
log('unwrapped', len(low.data.polygons), 'faces in', plates, 'plates')

# The sculpt's vertices into the same frame, to bake from.
hc = np.empty(len(high.data.vertices) * 3, dtype=np.float32); high.data.vertices.foreach_get('co', hc)
high.data.vertices.foreach_set('co', framed(hc.reshape(-1, 3).astype(np.float64)).astype(np.float32).ravel()); high.data.update()
img = bpy.data.images.new('diffuse', TEXTURE, TEXTURE, alpha=False)
mat = bpy.data.materials.new('body'); mat.use_nodes = True
nt = mat.node_tree; tex = nt.nodes.new('ShaderNodeTexImage'); tex.image = img
bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
nt.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
bsdf.inputs['Roughness'].default_value = 0.85; bsdf.inputs['Metallic'].default_value = 0
nt.nodes.active = tex
low.data.materials.clear(); low.data.materials.append(mat)
for hm in high.data.materials:
    hb = next(n for n in hm.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    for l in list(hb.inputs['Metallic'].links): hm.node_tree.links.remove(l)
    hb.inputs['Metallic'].default_value = 0
    for l in list(hb.inputs['Normal'].links): hm.node_tree.links.remove(l)
sc = bpy.context.scene
sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = 1
sc.render.bake.use_selected_to_active = True
sc.render.bake.cage_extrusion = 0.014; sc.render.bake.max_ray_distance = 0.0; sc.render.bake.margin = 6
sc.render.bake.use_pass_direct = False; sc.render.bake.use_pass_indirect = False; sc.render.bake.use_pass_color = True
bpy.ops.object.select_all(action='DESELECT'); high.select_set(True); low.select_set(True); bpy.context.view_layer.objects.active = low
bpy.ops.object.bake(type='DIFFUSE')
log('baked')
bpy.data.objects.remove(high); bpy.data.objects.remove(work)

# --- Paint. The sculpt's own colour is all but black, with a thin white line drawn down every edge of every
# panel and a mottle of small highlights: drawn in the game that's a tank outlined in creases. What's kept of it
# is only how light or dark each part is. The lines and the mottle are taken out, and the sheet is painted
# afresh, the way a painter would block the thing in: light where it's open, dark where it's shut in, laid on
# in strokes that run along each face and stop at the edge of its plate. Every point of the surface belongs to the stroke nearest it
# IN SPACE (not on the sheet, which is cut into hundreds of islands a stroke would stop dead at), a stroke is
# one tone, and the tones are a few related ones from a blue-black to a warm grey.
W = TEXTURE
def capture(what, socket, scale, add, named=None, setup=None, samples=1):
    """Something about the surface under every texel of the sheet, baked as a colour: `socket` of `what`, times `scale`, plus `add`."""
    im = bpy.data.images.new(what + socket, W, W, alpha=False, float_buffer=True); im.colorspace_settings.name = 'Non-Color'
    m = bpy.data.materials.new(what + socket); m.use_nodes = True; t = m.node_tree
    for n in list(t.nodes): t.nodes.remove(n)
    src_n, fit, glow, end, into = t.nodes.new(what), t.nodes.new('ShaderNodeVectorMath'), t.nodes.new('ShaderNodeEmission'), t.nodes.new('ShaderNodeOutputMaterial'), t.nodes.new('ShaderNodeTexImage')
    if named: src_n.attribute_name = named
    if setup: setup(src_n, t)
    fit.operation = 'MULTIPLY_ADD'; fit.inputs[1].default_value = (scale,) * 3; fit.inputs[2].default_value = (add,) * 3
    t.links.new(src_n.outputs[socket], fit.inputs[0]); t.links.new(fit.outputs['Vector'], glow.inputs['Color']); t.links.new(glow.outputs[0], end.inputs['Surface'])
    into.image = im; t.nodes.active = into
    low.data.materials.clear(); low.data.materials.append(m)
    sc.render.bake.use_selected_to_active = False; sc.render.bake.margin = 0
    activate(low)
    sc.cycles.samples = samples
    bpy.ops.object.bake(type='EMIT')
    sc.cycles.samples = 1
    buf = np.empty(W * W * 4, dtype=np.float32); im.pixels.foreach_get(buf)
    bpy.data.images.remove(im); bpy.data.materials.remove(m)
    return buf.reshape(W, W, 4)[..., :3]

REACH = 0.3                          # the model fits well inside 1 / REACH either way of its middle
where = capture('ShaderNodeTexCoord', 'Object', REACH, 0.5)
facing = capture('ShaderNodeTexCoord', 'Normal', 0.5, 0.5)
piece = capture('ShaderNodeAttribute', 'Fac', 0.1, 0.05, 'part')
plate = capture('ShaderNodeAttribute', 'Fac', 1, 0.25, 'plate')
# How near an edge between two plates a place is: the low model's own normal there, rounded off over EDGE as a
# bevelled edge would be, against its flat normal.
EDGE = 0.012
def rounded(node, tree):
    node.inputs['Radius'].default_value = EDGE; node.samples = 16
bevelled = capture('ShaderNodeBevel', 'Normal', 0.5, 0.5, setup=rounded, samples=16)
flat_n = capture('ShaderNodeNewGeometry', 'True Normal', 0.5, 0.5)
# How shut in each part of it is: under the hull, between the plates, down in the joints. And within a few
# centimetres, what's left in shadow is the inside of a crease. Both from the pieces as built, whose faces are
# flat: the sculpt's own surface is rough with a fine noise that would shut every place in a little, unevenly.
SHUT_IN, SEAM = 0.3, 0.03            # how far off (sculpt units) something still shuts a place in
def shut_in(within):
    def setup(node, tree):
        node.inputs['Distance'].default_value = within; node.samples = 16; node.only_local = True
    return setup
openness = capture('ShaderNodeAmbientOcclusion', 'AO', 1, 0, setup=shut_in(SHUT_IN), samples=32)[..., 0]
creased = capture('ShaderNodeAmbientOcclusion', 'AO', 1, 0, setup=shut_in(SEAM), samples=32)[..., 0]
log('shaded')
low.data.materials.clear(); low.data.materials.append(mat)
covered = where.max(-1) > 1e-4
at = ((where[covered] - 0.5) / REACH).astype(np.float32)
face = facing[covered] * 2 - 1; face /= np.maximum(1e-6, np.linalg.norm(face, axis=1))[:, None]
px = np.array(img.pixels[:], dtype=np.float32).reshape(W, W, 4)
light = px[..., :3] @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
baked = light > 0.002
piece = np.floor(piece[covered][:, 0] * 10 + 1e-3).astype(np.int64)
plate = np.floor(plate[covered][:, 0]).astype(np.int64)
def unit(v): return v / np.maximum(1e-6, np.linalg.norm(v, axis=1))[:, None]
edge = np.clip((1 - (unit(bevelled[covered] * 2 - 1) * unit(flat_n[covered] * 2 - 1)).sum(1)) / 0.08, 0, 1)
creased = creased[covered]
log('plates painted', len(np.unique(plate)), '| texels on an edge', int((edge > 0.5).sum()), '| in a seam', int((creased < 0.6).sum()))
log('texels of each piece', {name: int((piece == i).sum()) for i, name in enumerate(PIECES)})

def spread(a, r, pick):
    """The least (or most) of what's within r texels, along the rows and then the columns."""
    for axis in (0, 1):
        out = a.copy()
        for k in range(1, r + 1): out = pick(pick(out, np.roll(a, k, axis)), np.roll(a, -k, axis))
        a = out
    return a
def without(a, r, bright):
    """A picture without whatever in it is brighter (or darker) than what's round it and narrower than r texels: a line, a speck."""
    first, then, far = (np.minimum, np.maximum, np.inf) if bright else (np.maximum, np.minimum, -np.inf)
    worn = spread(np.where(baked, a, far), r, first)
    back = spread(np.where(np.isfinite(worn), worn, -far), r, then)
    return np.where(np.isfinite(back), back, a)
# The white lines are a texel or two wide; the grooves beside them no wider.
LINE = 4
plain = without(without(light, LINE, True), LINE, False)
lo, hi = np.percentile(plain[covered], [4, 96])
value = np.clip((plain[covered] - lo) / (hi - lo), 0, 1)
log('painting', int(covered.sum()), 'texels; the sculpt is', round(float(lo), 3), 'to', round(float(hi), 3))

def chance(n, seed):
    """A number from 0 to 1 for each lattice point: always the same one for the same point."""
    x = (n[:, 0] * 73856093) ^ (n[:, 1] * 19349663) ^ (n[:, 2] * 83492791) ^ (seed * 2654435761)
    x = (x ^ (x >> 13)) * 1274126177
    x = x ^ (x >> 16)
    return ((x & 0xFFFFFF) / 16777216.0).astype(np.float32)
def cloud(p, size, seed):
    """Something that drifts between 0 and 1 over about `size` of the model."""
    q = p / size; c = np.floor(q).astype(np.int64); f = q - c; f = f * f * (3 - 2 * f)
    out = np.zeros(len(p), dtype=np.float32)
    for dx in (0, 1):
        for dy in (0, 1):
            for dz in (0, 1):
                w = (f[:, 0] if dx else 1 - f[:, 0]) * (f[:, 1] if dy else 1 - f[:, 1]) * (f[:, 2] if dz else 1 - f[:, 2])
                out += w * chance(c + np.array([dx, dy, dz]), seed)
    return out
def dabs(p, along, size, long, seed):
    """Which stroke each point is under, the strokes being about `size` across and `long` times that the way `along` runs there: for each point the number of its stroke, how many strokes there are, and the lattice point each began from."""
    q = p / size; c = np.floor(q).astype(np.int64)
    best = np.full(len(p), np.inf, dtype=np.float32); mine = np.zeros(len(p), dtype=np.int64)
    short = 1 - 1 / (long * long)
    far = int(np.ceil(long)) if long > 1 else 1
    for dx in range(-far, far + 1):
        for dy in range(-far, far + 1):
            for dz in range(-far, far + 1):
                n = c + np.array([dx, dy, dz])
                to = q - (n + np.stack([chance(n, seed + k) for k in (1, 2, 3)], 1))
                d = (to * to).sum(1) - short * (to * along).sum(1) ** 2
                nearer = d < best
                best[nearer] = d[nearer]
                mine[nearer] = (((n[:, 0] + 4096) << 26) | ((n[:, 1] + 4096) << 13) | (n[:, 2] + 4096))[nearer]
    names, which = np.unique(mine, return_inverse=True)
    cell = np.stack([(names >> 26) - 4096, ((names >> 13) & 8191) - 4096, (names & 8191) - 4096], 1)
    return which, len(names), cell
def laid(which, count, what):
    """Each dab's own share of something: the mean of it over the dab."""
    return np.bincount(which, weights=what, minlength=count) / np.maximum(1, np.bincount(which, minlength=count))

DARKER = 2.0
# What's to be painted: mostly how open a place is, then what the sculpt had there, and a little which way it
# faces (the top of a thing is lighter than its underside; not much, as the game lights it too).
shade = openness[covered]
dim, bright = np.percentile(shade, [3, 97])
shade = np.clip((shade - dim) / (bright - dim), 0, 1)
seen = 0.55 * shade + 0.14 * (0.5 + 0.5 * face[:, 2]) + 0.31 * value
dim, bright = np.percentile(seen, [2, 98])
# (Weighted to the dark end, as it's painted: the built pieces are mostly open, and a tank's plate is dark.)
seen = np.clip((seen - dim) / (bright - dim), 0, 1) ** DARKER
# A brush drags along a face: level round the sides of a thing, fore and aft over its top and its belly, and
# never quite straight.
round_it = np.stack([face[:, 1], -face[:, 0], np.zeros(len(face), dtype=np.float32)], 1)
fore = np.stack([np.zeros(len(face), dtype=np.float32), face[:, 2], -face[:, 1]], 1)
flat = np.clip((np.abs(face[:, 2]) - 0.6) / 0.25, 0, 1)[:, None]
along = round_it * (1 - flat) + fore * flat + np.stack([cloud(at, 0.09, 11 + k) - 0.5 for k in range(3)], 1) * 0.9
along -= (along * face).sum(1)[:, None] * face
along /= np.maximum(1e-6, np.linalg.norm(along, axis=1))[:, None]
# Broad strokes block the tone in, smaller ones break it up, and the smallest find the edges.
STROKES = ((0.10, 2.0, 5, 0.40, 0.035), (0.042, 2.6, 9, 0.42, 0.045), (0.018, 2.2, 13, 0.18, 0.030))
# How much a stroke's tone wanders off what it's painting, how much one plate's tone differs from the next, how
# much lighter a standing edge is painted and how much darker a seam.
STROKE_VARY, PLATE_VARY, EDGE_LIGHT, SEAM_DARK = 0.85, 0.045, 0.45, 0.22
tone = np.zeros(len(at), dtype=np.float64); nudge = np.zeros(len(at), dtype=np.float64); under = []
PLATES = int(plate.max()) + 1
for size, long, seed, share, vary in STROKES:
    which, count, cell = dabs(at, along, size, long, seed)
    # (A stroke stops at the edge of its plate: past it, it's another stroke.)
    names, which = np.unique(which * PLATES + plate, return_inverse=True)
    count = len(names); cell = cell[names // PLATES] + (names % PLATES)[:, None] * np.array([1013, 2029, 3049])
    vary *= STROKE_VARY
    tone += share * laid(which, count, seen)[which] + vary * (chance(cell, seed + 40)[which] * 2 - 1)
    nudge += share * (chance(cell, seed + 80)[which] * 2 - 1)
    under.append((which, count))
    log('strokes', count, 'about', round(size * SCALE * 100), 'by', round(size * long * SCALE * 100), 'cm')
# The hairs of the brush leave their own lines down a stroke.
hairs = at - (1 - 1 / 9) * (at * along).sum(1)[:, None] * along
tone += 0.05 * (cloud(hairs, 0.006, 31) - 0.5)
# Each piece is its own make of metal: the turret's plate a little lighter than the hull's, the gun and the
# claws darker.
MAKE = {'turret': 0.05, 'mantlet': -0.07, 'barrel': -0.07, 'femur': -0.02, 'foot': -0.10}
tone += np.array([MAKE.get(name, 0.0) for name in PIECES])[piece]
# Each plate a little lighter or darker than the next, as plates of armour are: what makes it read as built of
# them, and not cast in one lump.
tone += PLATE_VARY * (chance(np.stack([plate, plate * 7 + 3, plate * 13 + 5], 1), 97) * 2 - 1)
# A plate's edge catches the light where it stands out (a painter's lighter touch along it, broken where the
# brush skipped), and its seams and the insides of its creases are dark.
which, count = under[-1]
caught = laid(which, count, chance(np.floor(at / 0.03).astype(np.int64), 61))[which]
outside = np.clip((creased - 0.55) / 0.3, 0, 1)
tone += EDGE_LIGHT * edge * outside * np.clip((caught - 0.25) / 0.3, 0, 1) * (0.4 + 0.6 * (0.5 + 0.5 * face[:, 2]))
tone -= SEAM_DARK * np.clip((0.8 - creased) / 0.5, 0, 1)
tone = np.clip(tone, 0, 1)
# Its paints, from shadow to light: a near black, a gunmetal, a steel, a warm grey. Near neutral, so it stands
# off the cool lavender of a wall in shade that it's so often seen on. (As the game is to show them:
# spiderView.ts lays this on as it is.)
PALETTE = np.array([[0.040, 0.042, 0.051], [0.098, 0.103, 0.115], [0.185, 0.188, 0.194], [0.330, 0.318, 0.290]])
STOPS = np.array([0.0, 0.32, 0.66, 1.0])
def paint(t): return np.stack([np.interp(t, STOPS, PALETTE[:, k]) for k in range(3)], -1)
colour = paint(tone)
# Warmer in some parts and cooler in others, drifting over half a metre or so, and a little from stroke to stroke.
drift = cloud(at, 0.3, 21) + 0.2 * nudge
warm, cool = np.clip((drift - 0.58) / 0.2, 0, 1)[:, None], np.clip((0.42 - drift) / 0.2, 0, 1)[:, None]
RUST, VERDIGRIS = np.array([0.56, 0.36, 0.25]), np.array([0.22, 0.40, 0.43])
lit = (colour @ np.array([0.2126, 0.7152, 0.0722]))[:, None]
colour = colour * (1 - 0.15 * warm) + 0.15 * warm * RUST * (0.45 + 1.5 * lit)
colour = colour * (1 - 0.13 * cool) + 0.13 * cool * VERDIGRIS * (0.45 + 1.5 * lit)
# One band of ochre round the barrel, a little back from its mouth, as ragged at its edges as the strokes it's
# laid in.
BAND = (0.10, 0.20)                  # where along the barrel, from its mouth, as a share of its length
OCHRE = np.array([0.66, 0.43, 0.15])
barrel = piece == PIECES.index('barrel')
lie = at[barrel] - at[barrel].mean(0)
bore = np.linalg.svd(lie, full_matrices=False)[2][0]
run = lie @ bore
if abs(run.min() + (at[barrel].mean(0) - at.mean(0)) @ bore) > abs(run.max() + (at[barrel].mean(0) - at.mean(0)) @ bore): run = -run
back = (run.max() - run) / (run.max() - run.min())
banded = np.zeros(len(at)); banded[barrel] = (back > BAND[0]) & (back < BAND[1])
which, count = under[-1]
banded = (laid(which, count, banded)[which] > 0.5) & barrel
colour[banded] = OCHRE * (0.5 + 0.75 * tone[banded, None])
log('band', int(banded.sum()), 'texels of the barrel\'s', int(barrel.sum()))

# (SPIDER_DEBUG=path.npz keeps the maps this was painted from, to look at.)
if os.environ.get('SPIDER_DEBUG'):
    np.savez_compressed(os.environ['SPIDER_DEBUG'], covered=covered, creased=creased, edge=edge, plate=plate, tone=tone, seen=seen, openness=openness[covered], value=value)
# Onto a sheet half the size (dabs need no more), every texel off the model given the colour of what's nearest
# it there, so no seam darkens where the sheet is seen small.
full = np.zeros((W, W, 3)); full[covered] = np.clip(colour, 0, 1)
def halved(rgb, on):
    h = rgb.shape[0] // 2
    n = on.reshape(h, 2, h, 2).sum((1, 3)); c = (rgb * on[..., None]).reshape(h, 2, h, 2, 3).sum((1, 3))
    return c / np.maximum(n, 1)[..., None], n > 0
def filled(rgb, on):
    if on.all() or rgb.shape[0] < 2: return rgb
    less, some = halved(rgb, on)
    under = filled(less, some).repeat(2, 0).repeat(2, 1)
    return np.where(on[..., None], rgb, under)
sheet, on = halved(full, covered)
sheet = filled(sheet, on)
W = W // 2
px = np.ones((W, W, 4), dtype=np.float32); px[..., :3] = sheet
img = bpy.data.images.new('paint', W, W, alpha=False)
tex.image = img

# --- Swatches along the top of the sheet, in its own paints.
PAINTS = {'dark': paint(np.array([0.18]))[0], 'steel': paint(np.array([0.72]))[0], 'black': np.array([0.01, 0.01, 0.01])}
BLOCK = int(W * 0.03)
SWATCH = {}
for i, (name, colour) in enumerate(PAINTS.items()):
    x, y = BLOCK // 2 + i * 2 * BLOCK, W - BLOCK - BLOCK // 4
    px[y - 2:y + BLOCK + 2, x - 2:x + BLOCK + 2, :3] = colour
    px[y - 2:y + BLOCK + 2, x - 2:x + BLOCK + 2, 3] = 1
    SWATCH[name] = ((x + BLOCK / 2) / W, (y + BLOCK / 2) / W)
img.pixels[:] = px.ravel(); img.pack()
log('paints', {k: [round(float(c), 3) for c in v] for k, v in PAINTS.items()})

materials = {'body': mat}
lamp = materials['lamp'] = bpy.data.materials.new('lamp'); lamp.use_nodes = True
next(n for n in lamp.node_tree.nodes if n.type == 'BSDF_PRINCIPLED').inputs['Base Color'].default_value = (1, 0.35, 0.05, 1)

# --- Apart again, each piece about its own joint, at the game's size.
src = bmesh.new(); src.from_mesh(low.data)
part_of, inner_of, uv_of = src.faces.layers.int['part'], src.faces.layers.int['inner'], src.loops.layers.uv.active
bpy.data.objects.remove(low)
u, t, o, hip_r, hip_h = leg_frame(KEPT)

def whole(p): return Vector((p.x, p.y, p.z - MIDDLE)) * SCALE
def in_plane(p):
    """A point of the kept leg in a leg's own frame: across it, up, out along it."""
    rel = np.array([p.x, p.z]) - o
    return Vector((float(rel @ t), p.y, float(rel @ u))) * SCALE
def joint(j): return Vector((0, j[1], j[0])) * SCALE

class Part:
    """One rigid piece. `into` takes a point of the sculpt into the frame the piece is stored in; `origin` is its joint there."""
    def __init__(self, name, origin, into=whole):
        self.name, self.origin, self.into = name, Vector(origin), into
        self.bm = bmesh.new(); self.uv = self.bm.loops.layers.uv.new('UVMap')
    def take(self, piece):
        made = {}
        for f in src.faces:
            if PIECES[f[part_of]] != piece: continue
            for v in f.verts:
                if v not in made:
                    p = self.into(v.co) - self.origin
                    made[v] = self.bm.verts.new((p.x, -p.z, p.y))
            try: face = self.bm.faces.new([made[v] for v in f.verts])
            except ValueError: continue             # (two faces back to back on the same corners: one is enough)
            face.smooth = not f[inner_of]
            for a, b in zip(face.loops, f.loops): a[self.uv].uv = SWATCH['dark'] if f[inner_of] else b[uv_of].uv
        return self
    def add(self, tmp, paint, smooth=True):
        """A shape made here, in the piece's frame at the game's size, all one swatch."""
        bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces[:])
        made = {v: self.bm.verts.new(((v.co - self.origin).x, -(v.co - self.origin).z, (v.co - self.origin).y)) for v in tmp.verts}
        for f in tmp.faces:
            face = self.bm.faces.new([made[v] for v in f.verts]); face.smooth = smooth
            for l in face.loops: l[self.uv].uv = SWATCH[paint]
        tmp.free()
        return self
    def rod(self, a, b, radius, paint, sides=8):
        a, b = Vector(a), Vector(b); axis = (b - a).normalized()
        p = axis.cross(Vector((0, 1, 0)) if abs(axis.y) < 0.9 else Vector((1, 0, 0))).normalized(); q = axis.cross(p)
        tmp = bmesh.new()
        rows = [[tmp.verts.new(c + radius * (math.cos(2 * math.pi * k / sides) * p + math.sin(2 * math.pi * k / sides) * q)) for k in range(sides)] for c in (a, b)]
        for k in range(sides): tmp.faces.new([rows[0][k], rows[0][(k + 1) % sides], rows[1][(k + 1) % sides], rows[1][k]])
        for row, flip in ((rows[0], True), (rows[1], False)):
            # (Ends in quads: a strip across the ring.)
            for k in range(sides // 2 - 1):
                quad = [row[k], row[k + 1], row[sides - 2 - k], row[sides - 1 - k]]
                tmp.faces.new(quad[::-1] if flip else quad)
        return self.add(tmp, paint)
    def box(self, centre, size, paint):
        c, h = Vector(centre), Vector(size) / 2
        tmp = bmesh.new()
        v = [tmp.verts.new((c.x + sx * h.x, c.y + sy * h.y, c.z + sz * h.z)) for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
        for q in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)): tmp.faces.new([v[i] for i in q])
        return self.add(tmp, paint, smooth=False)
    def mesh(self, material='body'):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts[:], dist=1e-5)
        # Crisp where two panels meet at more than CREASE degrees, smooth round a ball or a barrel.
        for e in self.bm.edges:
            e.smooth = len(e.link_faces) == 2 and e.calc_face_angle(0) < math.radians(CREASE)
        mesh = bpy.data.meshes.new(self.name); self.bm.to_mesh(mesh); self.bm.free()
        mesh.materials.append(materials[material])
        return mesh

def put(name, data, at, parent=None, yaw=0.0):
    """An object at a place in its parent's frame (the game's axes), turned about its upright."""
    obj = bpy.data.objects.new(name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = (at.x, -at.z, at.y); obj.rotation_euler = (0, 0, yaw)
    if parent: obj.parent = parent
    return obj

S = SCALE
ring_at = Vector((RING[0], TURRET, RING[1] - MIDDLE)) * S
pivot = Vector((0, TRUNNION[0], TRUNNION[1] - MIDDLE)) * S
hull = put('hull', Part('hull', (0, 0, 0)).take('hull').mesh(), Vector((0, 0, 0)))
turret_part = Part('turret', ring_at).take('turret')
turret = put('turret', turret_part.mesh(), ring_at, hull)
gun_part = Part('gun', pivot).take('mantlet').take('barrel')
gun_part.rod(pivot - Vector((0.4, 0, 0)), pivot + Vector((0.4, 0, 0)), 0.15, 'dark', sides=10)
gun = put('gun', gun_part.mesh(), pivot - ring_at, turret)
put('muzzle', None, Vector((axis[0], axis[1], mouth - MIDDLE)) * S - pivot, gun)
# The lamp: a bar of light in the mouth of the hooded sensor on top of the turret.
lamp_at = whole(Vector(LAMP))
put('lamp', Part('lamp', ring_at).box(lamp_at, (0.34, 0.1, 0.04), 'black').mesh('lamp'), Vector((0, 0, 0)), turret)
log('lamp at', [round(c, 3) for c in lamp_at], 'ring', [round(c, 3) for c in ring_at], 'trunnion', [round(c, 3) for c in pivot])

femur = Part('femur', joint(HIP), in_plane).take('femur').mesh()
tibia = Part('tibia', joint(KNEE), in_plane).take('tibia').mesh()
foot = Part('foot', joint(ANKLE), in_plane).take('foot').mesh()
for row, ((x, z), rest) in HIPS.items():
    for side, s in (('L', 1), ('R', -1)):
        name = side + row
        hip = put('hip' + name, None, Vector((s * x, HIP_H, z - MIDDLE)) * S, hull, s * math.radians(rest))
        a = put('femur' + name, femur, Vector((0, 0, 0)), hip)
        b = put('tibia' + name, tibia, joint(KNEE) - joint(HIP), a)
        c = put('foot' + name, foot, joint(ANKLE) - joint(KNEE), b)
        put('toe' + name, None, joint(TOE) - joint(ANKLE), c)
src.free()

bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=False, export_animations=False,
                          export_image_format='WEBP', export_image_quality=85, export_tangents=False, export_cameras=False, export_lights=False)

# --- What was made, and whether it's sound.
drawn = unique = 0
for mesh in bpy.data.meshes:
    users = sum(1 for o in bpy.data.objects if o.data == mesh)
    if not users: continue
    bm = bmesh.new(); bm.from_mesh(mesh)
    tri = sum(len(f.verts) - 2 for f in bm.faces)
    quads = sum(1 for f in bm.faces if len(f.verts) == 4); ngons = sum(1 for f in bm.faces if len(f.verts) > 4)
    open_edges = sum(1 for e in bm.edges if e.is_boundary); bad = sum(1 for e in bm.edges if not e.is_manifold and not e.is_boundary)
    # (A sliver: a face more than eight times as long as it is wide.)
    slivers = 0
    for f in bm.faces:
        edges = sorted(e.calc_length() for e in f.edges)
        if edges[0] < 1e-9 or f.calc_area() / (edges[-1] ** 2) < 1 / 8 / (2 if len(f.verts) == 3 else 1): slivers += 1
    poles = sum(1 for v in bm.verts if len(v.link_edges) > 5)
    edge = np.mean([e.calc_length() for e in bm.edges]) if bm.edges else 0
    bm.free()
    drawn += tri * users; unique += tri
    log('piece', mesh.name, 'x', users, '| triangles', tri, '| faces', len(mesh.polygons), 'quads', quads, 'ngons', ngons, '| open edges', open_edges, 'non-manifold', bad, '| slivers', slivers, 'poles(>5)', poles, '| mean edge', round(float(edge), 3), 'm')
log('wrote', out, '| triangles stored', unique, 'drawn', drawn)
for o in bpy.data.objects:
    if o.type != 'MESH' or o.name[-2:] in ('RF', 'LM', 'RM', 'LR', 'RR'): continue
    co = np.array([(o.matrix_world @ v.co)[:] for v in o.data.vertices])
    log(o.name, 'spans (x left, -y ahead, z up)', co.min(0).round(2), co.max(0).round(2))
for name in ('hipLF', 'hipLM', 'hipLR', 'femurLF', 'tibiaLF', 'footLF', 'toeLF', 'turret', 'gun', 'muzzle'):
    log(name, 'at', [round(c, 3) for c in bpy.data.objects[name].matrix_world.translation], 'local', [round(c, 3) for c in bpy.data.objects[name].location])
if len(args) > 2: bpy.ops.wm.save_as_mainfile(filepath=args[2])
