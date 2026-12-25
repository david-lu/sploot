"""Bake public/characters/mech.glb from Mint's Bipedal Mech Robot (CC0, https://mint.gg/free-3d-models/bipedal-mech-robot).

usage: blender -b --python scripts/bake-mech.py -- path/to/bipedal-mech-robot.glb public/characters/mech.glb

Mint's model is one fused, unrigged mesh. The game needs it to walk, aim and come apart, so this:

  - stands it 4.5 m tall on the ground in the game's axes (+z ahead, +y up, +x its left), and takes away the
    scrap of floor that came with it;
  - cuts it with planes at the waist, shoulders, elbows, hips, knees and ankles into rigid pieces, closes each
    cut, and puts a drum or a ball in each joint so nothing shows through when it bends;
  - adds what it's armed with: a rail cannon to carry in both hands, a six-tube missile rack over its left
    shoulder, and the core in a socket on its chest behind a pair of armour doors;
  - keeps only the colour texture, at 1024 px. The new pieces are painted from flat swatches put where the
    floor's part of the texture was, in colours measured from the mech's own.

Every piece is an object with its origin at its joint, parented the way it hangs, for mechView.ts to pose by name:

    pelvis > thighL > shinL > footL                      (and R)
    hull > armL > forearmL                               (and R)
    hull > cannon > barrel,  hull > pod,  hull > plates, core, visor

and four bare points for the arms to be solved to: handL/R in each fist, gripL/R on the cannon.

The cut planes and joints below were read off the model, in its own units before scaling (see `M`).
BOXES in mech.ts has the weapons and the rest where this puts them.
"""
import bpy, bmesh, sys, math
import numpy as np
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
source, out = args[0], args[1]
HEIGHT = 4.5
# The model's own frame: it faces -y, stands from z -0.949 to 0.863, and its middle is a little off-centre.
X0, YC, Z0, Z1 = -0.03, 0.15, -0.949, 0.863
S = HEIGHT / (Z1 - Z0)
def M(x=0.0, y=0.0, z=0.0):
    """A point of the model, in metres in the game's axes."""
    return Vector(((x - X0) * S, (z - Z0) * S, -(y - YC) * S))
across, up, ahead = lambda x: x * S, lambda z: (z - Z0) * S, lambda y: -(y - YC) * S

WAIST, SHOULDER, HIP_IN, ELBOW, KNEE, ANKLE = up(0.265), across(0.395), across(0.15), up(0.30), up(-0.165), up(-0.83)
# Between a hanging forearm and the leg beside it: a plane through these two points, seen from the front.
GAP = ((across(0.465), up(0.2)), (across(0.585), up(-0.14)))
JOINT = {
    'hip': Vector((across(0.33), up(0.2), ahead(0.28))), 'knee': Vector((across(0.345), up(-0.25), ahead(0.04))),
    'ankle': Vector((across(0.39), up(-0.82), ahead(0.08))), 'shoulder': Vector((across(0.5), up(0.62), ahead(0.25))),
    'elbow': Vector((across(0.64), up(0.31), ahead(0.3))),
}
CANNON_AT, POD_AT, CORE_AT = Vector((-0.1, 2.72, 1.05)), Vector((1.0, 4.82, -0.5)), Vector((0, 3.3, 0.86))
# The middle of a fist, as it hangs.
HAND = Vector((across(0.765), up(-0.1), ahead(0.04)))

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=source)
model = next(o for o in bpy.data.objects if o.type == 'MESH')
image = next(n.image for n in model.data.materials[0].node_tree.nodes if n.type == 'TEX_IMAGE' and n.outputs['Color'].links and n.outputs['Color'].links[0].to_socket.name == 'Base Color')
src = bmesh.new(); src.from_mesh(model.data)
for v in src.verts:
    p = model.matrix_world @ v.co
    v.co = M(p.x, p.y, p.z)
uv = src.loops.layers.uv.active
# The floor: a flat scrap under and beside its left foot.
floor = [f for f in src.faces if all(v.co.y < up(-0.897) for v in f.verts) and (f.calc_center_median().x > across(0.63) or f.calc_center_median().z > ahead(-0.29))]
bmesh.ops.delete(src, geom=floor, context='FACES')
bpy.data.objects.remove(model)

# --- The texture: halved, with a swatch of each paint where the floor's island was.
image.scale(1024, 1024)
px = np.array(image.pixels[:], dtype=np.float32).reshape(1024, 1024, 4)
rgb = px[..., :3]
green = rgb[(rgb[..., 1] > rgb[..., 0] + 0.03) & (rgb[..., 1] > rgb[..., 2] + 0.03)]
grey = rgb[(abs(rgb[..., 1] - rgb[..., 0]) < 0.03) & (rgb.sum(-1) > 0.5) & (rgb.sum(-1) < 1.5)]
plate, steel = np.median(green, 0), np.median(grey, 0)
PAINTS = {'plate': plate, 'light': np.minimum(1, plate * 1.3 + 0.03), 'steel': steel, 'dark': steel * 0.5, 'mark': np.array([0.62, 0.3, 0.1]), 'black': np.array([0.04, 0.04, 0.04])}
BLOCK = 28
white = (rgb.min(-1) > 0.82)
spots = []
for j in range(0, 1024 - BLOCK, BLOCK // 2):
    for i in range(0, 1024 - BLOCK, BLOCK // 2):
        if white[j:j + BLOCK, i:i + BLOCK].all() and all(abs(i - a) >= BLOCK or abs(j - b) >= BLOCK for a, b in spots): spots.append((i, j))
if len(spots) < len(PAINTS): raise SystemExit(f'bake-mech: only {len(spots)} places for {len(PAINTS)} swatches')
SWATCH = {}
for (name, colour), (i, j) in zip(PAINTS.items(), spots):
    px[j:j + BLOCK, i:i + BLOCK, :3] = colour
    SWATCH[name] = ((i + BLOCK / 2) / 1024, (j + BLOCK / 2) / 1024)
image.pixels[:] = px.ravel()
image.pack()
print('BAKE paints', {k: [round(float(c), 2) for c in v] for k, v in PAINTS.items()}, 'at', SWATCH)

materials = {}
for name in ('body', 'core', 'visor'):
    m = materials[name] = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = 0.85
    if name == 'body':
        tex = m.node_tree.nodes.new('ShaderNodeTexImage'); tex.image = image
        m.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = (1, 0.35, 0.05, 1)

class Part:
    """One rigid piece. Shapes are given in the game's space and stored about the piece's own origin."""
    def __init__(self, name, origin, parent=None, material='body'):
        self.name, self.origin, self.parent, self.material = name, Vector(origin), parent, material
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        parts.append(self)

    def take(self, tmp, paint=None, smooth=None, bevel=0.0):
        """Move a shape in. With a paint it's all that swatch; without, it keeps the texture it came with."""
        if bevel: bmesh.ops.bevel(tmp, geom=tmp.edges[:], offset=bevel, offset_type='OFFSET', segments=1, profile=0.5, affect='EDGES', clamp_overlap=True)
        if paint: bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces[:])
        layer = None if paint else tmp.loops.layers.uv.active
        made = {}
        for v in tmp.verts:
            p = v.co - self.origin
            made[v] = self.bm.verts.new((p.x, -p.z, p.y))
        for f in tmp.faces:
            try: face = self.bm.faces.new([made[v] for v in f.verts])
            except ValueError: continue
            face.smooth = f.smooth if smooth is None else smooth and len(f.verts) == 4
            for a, b in zip(face.loops, f.loops): a[self.uv].uv = SWATCH[paint] if paint else b[layer].uv
        tmp.free()

    def cut(self, *planes):
        """The part of the model on the near side of every plane (normal, point), each cut closed over."""
        tmp = src.copy()
        layer = tmp.loops.layers.uv.active
        for normal, point in planes:
            r = bmesh.ops.bisect_plane(tmp, geom=tmp.verts[:] + tmp.edges[:] + tmp.faces[:], dist=1e-5, plane_co=Vector(point), plane_no=Vector(normal).normalized(), clear_outer=True)
            edges = [e for e in r['geom_cut'] if isinstance(e, bmesh.types.BMEdge)]
            if not edges: continue
            filled = bmesh.ops.triangle_fill(tmp, use_beauty=True, use_dissolve=False, edges=edges, normal=Vector(normal).normalized())
            for f in filled['geom']:
                if isinstance(f, bmesh.types.BMFace):
                    f.smooth = False
                    for loop in f.loops: loop[layer].uv = SWATCH['dark']
        self.take(tmp)

    def loft(self, rings, paint, **how):
        tmp = bmesh.new()
        rows = [[tmp.verts.new(p) for p in ring] for ring in rings]
        n = len(rows[0])
        for a, b in zip(rows, rows[1:]):
            for i in range(n): tmp.faces.new([a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]])
        tmp.faces.new(rows[0][::-1]); tmp.faces.new(rows[-1])
        self.take(tmp, paint, **{'smooth': False, 'bevel': 0.03, **how})

    def box(self, centre, size, paint, **how):
        c, h = Vector(centre), Vector(size) / 2
        ring = lambda z: [(c.x - h.x, c.y - h.y, z), (c.x + h.x, c.y - h.y, z), (c.x + h.x, c.y + h.y, z), (c.x - h.x, c.y + h.y, z)]
        self.loft([ring(c.z - h.z), ring(c.z + h.z)], paint, **how)

    def rod(self, a, b, radius, paint, end=None, sides=14):
        a, b = Vector(a), Vector(b)
        axis = (b - a).normalized()
        u = axis.cross(Vector((0, 1, 0)) if abs(axis.y) < 0.9 else Vector((1, 0, 0))).normalized()
        v = axis.cross(u)
        ring = lambda p, r: [tuple(p + r * (math.cos(t) * u + math.sin(t) * v)) for t in (2 * math.pi * i / sides for i in range(sides))]
        self.loft([ring(a, radius), ring(b, radius if end is None else end)], paint, smooth=True, bevel=0)

    def ball(self, centre, radius, paint):
        tmp = bmesh.new(); bmesh.ops.create_icosphere(tmp, subdivisions=2, radius=radius)
        for v in tmp.verts: v.co += Vector(centre)
        for f in tmp.faces: f.smooth = True
        self.take(tmp, paint, smooth=None)

    def build(self):
        mesh = bpy.data.meshes.new(self.name)
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts[:], dist=1e-5)
        self.bm.to_mesh(mesh); self.bm.free()
        mesh.materials.append(materials[self.material])
        self.object = o = bpy.data.objects.new(self.name, mesh)
        bpy.context.scene.collection.objects.link(o)
        at = self.origin - (self.parent.origin if self.parent else Vector((0, 0, 0)))
        o.location = (at.x, -at.z, at.y)
        if self.parent: o.parent = self.parent.object

parts = []
X, Y = Vector((1, 0, 0)), Vector((0, 1, 0))
side = lambda v, s: Vector((s * v.x, v.y, v.z))
(gx0, gy0), (gx1, gy1) = GAP
def gap(s, outward):
    """The plane between arm and leg on one side, facing out or in."""
    n = Vector((s * (gy0 - gy1), gx1 - gx0, 0)) * (1 if outward else -1)
    return (n, (s * gx0, gy0, 0))

# --- The body, cut up.
pelvis = Part('pelvis', (0, JOINT['hip'].y, JOINT['hip'].z))
pelvis.cut((Y, (0, WAIST, 0)), (X, (HIP_IN, 0, 0)), (-X, (-HIP_IN, 0, 0)))
pelvis.rod((-JOINT['hip'].x, JOINT['hip'].y, JOINT['hip'].z), (JOINT['hip'].x, JOINT['hip'].y, JOINT['hip'].z), 0.22, 'dark')
hull = Part('hull', (0, WAIST, 0))
hull.cut((-Y, (0, WAIST, 0)), (X, (SHOULDER, 0, 0)), (-X, (-SHOULDER, 0, 0)))
hull.rod((0, WAIST - 0.12, -0.3), (0, WAIST + 0.1, -0.3), 0.6, 'dark', sides=18)
for name, s in (('L', 1), ('R', -1)):
    outw = s * X
    hip, knee, ankle, shoulder, elbow = (side(JOINT[k], s) for k in ('hip', 'knee', 'ankle', 'shoulder', 'elbow'))
    thigh = Part('thigh' + name, hip, pelvis)
    thigh.cut((Y, (0, WAIST, 0)), (-Y, (0, KNEE, 0)), (-outw, (s * HIP_IN, 0, 0)), gap(s, True))
    thigh.rod(hip - outw * 0.42, hip + outw * 0.3, 0.36, 'dark')
    shin = Part('shin' + name, knee, thigh)
    shin.cut((Y, (0, KNEE, 0)), (-Y, (0, ANKLE, 0)), (-outw, (0, 0, 0)), gap(s, True))
    shin.rod(knee - outw * 0.36, knee + outw * 0.36, 0.3, 'dark')
    foot = Part('foot' + name, ankle, shin)
    foot.cut((Y, (0, ANKLE, 0)), (-outw, (0, 0, 0)))
    foot.rod(ankle - outw * 0.3, ankle + outw * 0.3, 0.2, 'dark')
    arm = Part('arm' + name, shoulder, hull)
    arm.cut((-Y, (0, ELBOW, 0)), (-outw, (s * SHOULDER, 0, 0)))
    arm.ball(shoulder - outw * 0.2, 0.3, 'dark')
    forearm = Part('forearm' + name, elbow, arm)
    forearm.cut((Y, (0, ELBOW, 0)), gap(s, False))
    forearm.ball(elbow, 0.26, 'dark')

# --- The core, in a socket low on the chest, and the doors over it.
c = CORE_AT
hull.rod(c + Vector((0, 0, -0.3)), c + Vector((0, 0, 0.05)), 0.36, 'dark', sides=18)
hull.rod(c + Vector((0, 0, 0.0)), c + Vector((0, 0, 0.08)), 0.42, 'steel', end=0.37, sides=18)
core = Part('core', c, hull, material='core')
core.ball(c, 0.26, 'black')
plates = Part('plates', c, hull)
for s in (1, -1):
    plates.loft([[(c.x + s * x, c.y - h, c.z + z), (c.x + s * x, c.y + h, c.z + z), (c.x + s * x, c.y + h * 0.8, c.z + z + d), (c.x + s * x, c.y - h * 0.8, c.z + z + d)]
                 for x, h, z, d in ((0.03, 0.34, 0.1, 0.17), (0.3, 0.34, 0.08, 0.15), (0.46, 0.22, -0.02, 0.1))], 'plate', bevel=0.03)
    plates.box(c + Vector((s * 0.22, 0, 0.26)), (0.06, 0.4, 0.04), 'mark', bevel=0.01)
plates.box(c + Vector((0, 0, 0.23)), (0.08, 0.74, 0.1), 'light', bevel=0.02)
# Its eye: a bar of light over the visor the model was painted with.
visor = Part('visor', (0, WAIST, 0), hull, material='visor')
visor.box(M(X0, -0.215, 0.565), (0.6, 0.075, 0.1), 'black', bevel=0)

# --- The rail cannon, carried in both hands in front of its hips: a grip out to the right at the back for
# the right hand, a handle out to the left further forward for the left, and two rails ahead of the receiver.
# It tips about `t` (BOXES.cannon.pivot in mech.ts), beside the right hand.
t = CANNON_AT
cannon = Part('cannon', t, hull)
cannon.box(t + Vector((0, 0, 0.45)), (0.64, 0.58, 1.8), 'plate', bevel=0.06)
cannon.box(t + Vector((0, 0, 1.05)), (0.68, 0.62, 0.14), 'mark', bevel=0.01)
cannon.box(t + Vector((0, 0.34, 0.5)), (0.3, 0.12, 1.2), 'light')
cannon.box(t + Vector((0, 0, -0.5)), (0.44, 0.42, 0.2), 'dark')
cannon.rod(t + Vector((-0.27, -0.4, 0.45)), t + Vector((0.27, -0.4, 0.45)), 0.3, 'dark', sides=14)
cannon.rod(t + Vector((-0.3, -0.4, 0.45)), t + Vector((0.3, -0.4, 0.45)), 0.2, 'steel', sides=14)
for y in (-0.16, 0.16): cannon.rod(t + Vector((0.36, y, 0.75)), t + Vector((0.36, y, 1.3)), 0.11, 'dark', sides=10)
GRIPS = {'R': Vector((-0.62, -0.04, -0.02)), 'L': Vector((0.62, 0.1, 0.22))}
cannon.box(t + Vector((-0.46, -0.04, -0.02)), (0.5, 0.2, 0.24), 'dark', bevel=0.03)
cannon.box(t + Vector((0.46, 0.1, 0.22)), (0.5, 0.2, 0.24), 'dark', bevel=0.03)
barrel = Part('barrel', t, cannon)
for y in (-0.2, 0.2):
    barrel.box(t + Vector((0, y, 2.25)), (0.22, 0.16, 1.9), 'steel', bevel=0.025)
    barrel.box(t + Vector((0, y * 1.5, 2.1)), (0.32, 0.06, 1.4), 'light', bevel=0.012)
for z in (1.6, 2.1, 2.6): barrel.box(t + Vector((0, 0, z)), (0.34, 0.66, 0.11), 'dark', bevel=0.02)
barrel.box(t + Vector((0, 0, 3.1)), (0.4, 0.74, 0.3), 'plate', bevel=0.05)
barrel.box(t + Vector((0, 0, 3.24)), (0.12, 0.26, 0.06), 'black', bevel=0)

# --- The missile rack over the left: six tubes in a box.
p = POD_AT
hull.loft([[(x, y, z0), (x, y, z1), (x, y1, z1 + 0.05), (x, y1, z0 - 0.05)] for x, y, y1, z0, z1 in ((0.25, 4.2, 4.2, p.z - 0.5, p.z + 0.5), (0.5, 4.2, 4.6, p.z - 0.34, p.z + 0.34), (0.64, 4.36, 4.5, p.z - 0.3, p.z + 0.3))], 'dark', bevel=0.04)
pod = Part('pod', p, hull)
pod.box(p, (1.0, 0.88, 1.36), 'plate', bevel=0.06)
pod.box(p + Vector((0, 0, -0.72)), (0.82, 0.72, 0.16), 'dark')
pod.box(p + Vector((0, 0.45, -0.1)), (0.72, 0.05, 0.84), 'light', bevel=0.01)
pod.box(p + Vector((0.51, 0, 0.3)), (0.03, 0.52, 0.12), 'mark', bevel=0)
pod.box(p + Vector((0, 0, 0.67)), (0.9, 0.78, 0.05), 'black', bevel=0)
for x in (-0.29, 0, 0.29):
    for y in (-0.2, 0.2):
        pod.rod(p + Vector((x, y, 0.62)), p + Vector((x, y, 0.73)), 0.13, 'steel', sides=10)
        pod.rod(p + Vector((x, y, 0.69)), p + Vector((x, y, 0.74)), 0.1, 'black', sides=10)

for part in parts: part.build()

def marker(name, at, parent):
    """A bare point that rides on a piece: where a hand is, or where one goes."""
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    at = Vector(at) - parent.origin
    o.location = (at.x, -at.z, at.y)
    o.parent = parent.object
by_name = {part.name: part for part in parts}
for name, s in (('L', 1), ('R', -1)):
    marker('hand' + name, side(HAND, s), by_name['forearm' + name])
    marker('grip' + name, t + GRIPS[name], cannon)
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=False, export_animations=False,
                          export_image_format='WEBP', export_image_quality=85, export_tangents=False, export_cameras=False, export_lights=False)
print('BAKE wrote', out, {o.name: len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH'})
