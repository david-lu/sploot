"""Bake public/characters/mech.glb from the "Mechanized Sentinel" (a Meshy model: one fused, unrigged sculpt of 2.2 million
triangles), after scripts/retopo.py has remeshed it to clean quads and baked its colour onto them.

usage: STRIP=0.045 blender -b --factory-startup --python scripts/retopo.py -- path/to/sentinel.fbx mech-low.blend 18000 2048 400000
       blender -b --factory-startup --python scripts/bake-mech.py -- mech-low.blend public/characters/mech.glb

The game needs it to walk, turn on the spot, aim its arms and lose them, so this:

  - stands it 4.5 m tall on the ground in the game's axes (+z ahead, +y up, +x its left);
  - cuts it with planes into rigid pieces, closes each cut, and puts a drum or a ball in the joints that would
    otherwise show a gap when they bend;
  - marks the lamp in its head with a bar of light, and the mouth of each launcher with a bare point;
  - keeps only the colour texture. The added pieces are painted from flat swatches along the top of the sheet
    (retopo.py's STRIP leaves that free), in colours measured from the mech's own.

Every piece is an object with its origin at its joint, parented the way it hangs, for mechView.ts to pose by name:

    pelvis > thighL > linkL > shinL > footL              (and R)
    hull > armL > gunL > muzzleL                         (and R)
    hull > visor

Its legs are a walker's: the thigh runs forward and down from the hip to a knee in front, a short link runs level
back from there to a second knee behind, and the shin comes down from that. The link stays level as the thigh
swings, which is what mechView.ts solves for.

The cut planes and joints below were read off the model at the game's size. BOXES in mech.ts has the arms and the
head where this puts them, lifted by its RISE: the game stands the mech taller than it's modelled here.
"""
import bpy, bmesh, sys, math
import numpy as np
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
source, out = args[0], args[1]
HEIGHT = 4.5

# --- Where it's cut (m): heights, and distances out from its middle.
WAIST, KNEE_TOP, KNEE_BOTTOM, ANKLE_CUT = 2.52, 1.85, 1.27, 0.5
HIP_IN, LEG_OUT = 0.52, 1.27          # between the pelvis and a thigh, and between a thigh and the launcher hanging beside it
SHOULDER, ARM_TOP, ELBOW_CUT = 0.88, 3.97, 3.22
LINK_FRONT, LINK_BACK = 0.2, -0.08    # the level link between the two knees, ahead (+) and behind
JOINT = {
    'hip': Vector((0.9, 2.25, 0.0)), 'knee': Vector((1.0, 1.62, 0.39)), 'back': Vector((1.02, 1.57, -0.29)), 'ankle': Vector((1.15, 0.46, -0.10)),
    'shoulder': Vector((1.08, 3.69, -0.3)), 'elbow': Vector((1.45, 3.1, -0.35)),
}
# A loose shell smaller than this (m2) and thinner than this (m) is a slice a cut left on the wrong side, and is dropped.
SCRAP_AREA, SCRAP_THIN = 0.4, 0.16
# The middle of a launcher's four barrels at their mouths, and the lamp in its head.
MUZZLE, LAMP = Vector((1.62, 2.73, 1.55)), (0.0, 3.45)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.append(filepath=source + '/Object/low', directory=source + '/Object/', filename='low')
model = bpy.data.objects['low']
image = next(n.image for n in model.data.materials[0].node_tree.nodes if n.type == 'TEX_IMAGE')
src = bmesh.new(); src.from_mesh(model.data)
co = np.array([v.co[:] for v in src.verts]); lo, hi = co.min(0), co.max(0)
S = HEIGHT / (hi[2] - lo[2])
for v in src.verts:
    # The model faces -y and stands along z.
    v.co = Vector(((v.co.x - (lo[0] + hi[0]) / 2) * S, (v.co.z - lo[2]) * S, -(v.co.y - (lo[1] + hi[1]) / 2) * S))
uv = src.loops.layers.uv.active
bpy.data.objects.remove(model)

# --- The texture, with a swatch of each paint in the strip left free along its top.
W = image.size[0]
px = np.array(image.pixels[:], dtype=np.float32).reshape(W, W, 4)
used = px[..., :3][px[..., :3].max(-1) > 0.004]
PAINTS = {'dark': np.percentile(used, 35, axis=0) * 0.7, 'steel': np.percentile(used, 80, axis=0), 'black': np.array([0.01, 0.01, 0.01])}
BLOCK = int(W * 0.03)
SWATCH = {}
for i, (name, colour) in enumerate(PAINTS.items()):
    x, y = BLOCK // 2 + i * 2 * BLOCK, W - BLOCK - BLOCK // 4
    assert px[y:y + BLOCK, x:x + BLOCK, :3].max() < 0.004, 'bake-mech: no free strip along the top of the texture (run retopo.py with STRIP=0.045)'
    px[y - 2:y + BLOCK + 2, x - 2:x + BLOCK + 2, :3] = colour
    px[y - 2:y + BLOCK + 2, x - 2:x + BLOCK + 2, 3] = 1
    SWATCH[name] = ((x + BLOCK / 2) / W, (y + BLOCK / 2) / W)
image.pixels[:] = px.ravel()
image.pack()
print('BAKE paints', {k: [round(float(c), 3) for c in v] for k, v in PAINTS.items()})

materials = {}
for name in ('body', 'visor'):
    m = materials[name] = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    bsdf.inputs['Roughness'].default_value = 0.85
    if name == 'body':
        tex = m.node_tree.nodes.new('ShaderNodeTexImage'); tex.image = image
        m.node_tree.links.new(tex.outputs['Color'], bsdf.inputs['Base Color'])
    else:
        bsdf.inputs['Base Color'].default_value = (1, 0.35, 0.05, 1)

X, Y, Z = Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))
# Half-spaces, as (the way out, a point on the plane): what's kept is behind each.
below, above = lambda y: (Y, (0, y, 0)), lambda y: (-Y, (0, y, 0))
behind, ahead = lambda z: (Z, (0, 0, z)), lambda z: (-Z, (0, 0, z))
def inside(s, x): return (s * X, (s * x, 0, 0))      # nearer the middle than x, on side s
def outside(s, x): return (-s * X, (s * x, 0, 0))

class Part:
    """One rigid piece. Shapes are given in the game's space and stored about the piece's own origin."""
    def __init__(self, name, origin, parent=None, material='body'):
        self.name, self.origin, self.parent, self.material = name, Vector(origin), parent, material
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')
        self.added = self.bm.faces.layers.int.new('added')
        parts.append(self)

    def take(self, tmp, paint=None, smooth=None):
        """Move a shape in. With a paint it's all that swatch; without, it keeps the texture it came with."""
        if paint: bmesh.ops.recalc_face_normals(tmp, faces=tmp.faces[:])
        layer = None if paint else tmp.loops.layers.uv.active
        made = {}
        for v in tmp.verts:
            p = v.co - self.origin
            made[v] = self.bm.verts.new((p.x, -p.z, p.y))
        for f in tmp.faces:
            try: face = self.bm.faces.new([made[v] for v in f.verts])
            except ValueError: continue
            face.smooth = f.smooth if smooth is None else smooth
            face[self.added] = 1 if paint else 0
            for a, b in zip(face.loops, f.loops): a[self.uv].uv = SWATCH[paint] if paint else b[layer].uv
        tmp.free()

    def cut(self, *planes):
        """The part of the model behind every plane, each cut closed over. Call it again to add another region."""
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

    def loft(self, rings, paint, smooth=False):
        tmp = bmesh.new()
        rows = [[tmp.verts.new(p) for p in ring] for ring in rings]
        n = len(rows[0])
        for a, b in zip(rows, rows[1:]):
            for i in range(n): tmp.faces.new([a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]])
        tmp.faces.new(rows[0][::-1]); tmp.faces.new(rows[-1])
        self.take(tmp, paint, smooth=smooth)

    def box(self, centre, size, paint):
        c, h = Vector(centre), Vector(size) / 2
        ring = lambda z: [(c.x - h.x, c.y - h.y, z), (c.x + h.x, c.y - h.y, z), (c.x + h.x, c.y + h.y, z), (c.x - h.x, c.y + h.y, z)]
        self.loft([ring(c.z - h.z), ring(c.z + h.z)], paint)

    def rod(self, a, b, radius, paint, sides=14):
        a, b = Vector(a), Vector(b)
        axis = (b - a).normalized()
        u = axis.cross(Vector((0, 1, 0)) if abs(axis.y) < 0.9 else Vector((1, 0, 0))).normalized()
        v = axis.cross(u)
        ring = lambda p: [tuple(p + radius * (math.cos(t) * u + math.sin(t) * v)) for t in (2 * math.pi * i / sides for i in range(sides))]
        self.loft([ring(a), ring(b)], paint, smooth=True)

    def ball(self, centre, radius, paint):
        tmp = bmesh.new(); bmesh.ops.create_icosphere(tmp, subdivisions=2, radius=radius)
        for v in tmp.verts: v.co += Vector(centre)
        for f in tmp.faces: f.smooth = True
        self.take(tmp, paint)

    def build(self):
        mesh = bpy.data.meshes.new(self.name)
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts[:], dist=1e-5)
        # Scraps a cut left hanging in the air: the end of a cable that belonged to the piece next door, or a thin
        # slice off the bottom of its armour (the rim of a knee's disc, below the plane the shin is cut at). Left
        # in, a slice stays behind when its own piece moves and floats beside the joint. A scrap is a loose shell
        # of the model that's tiny, or small and no thicker than a slice. (Its antennae are neither. What's added here stays.)
        seen, scraps = set(), []
        for f in self.bm.faces:
            if f in seen: continue
            stack, shell = [f], []; seen.add(f)
            while stack:
                g = stack.pop(); shell.append(g)
                for e in g.edges:
                    for h in e.link_faces:
                        if h not in seen: seen.add(h); stack.append(h)
            if any(g[self.added] for g in shell): continue
            area = sum(g.calc_area() for g in shell)
            co = np.array([v.co[:] for g in shell for v in g.verts])
            if area < 0.02 or (area < SCRAP_AREA and (co.max(0) - co.min(0)).min() < SCRAP_THIN):
                scraps += shell; print('BAKE scrap off', self.name, 'area', round(area, 3), 'size', (co.max(0) - co.min(0)).round(2))
        if scraps: bmesh.ops.delete(self.bm, geom=scraps, context='FACES')
        self.bm.to_mesh(mesh); self.bm.free()
        mesh.materials.append(materials[self.material])
        self.object = o = bpy.data.objects.new(self.name, mesh)
        bpy.context.scene.collection.objects.link(o)
        at = self.origin - (self.parent.origin if self.parent else Vector((0, 0, 0)))
        o.location = (at.x, -at.z, at.y)
        if self.parent: o.parent = self.parent.object

parts = []
side = lambda v, s: Vector((s * v.x, v.y, v.z))

# --- The body, cut up.
pelvis = Part('pelvis', (0, JOINT['hip'].y, JOINT['hip'].z))
pelvis.cut(below(WAIST), inside(1, HIP_IN), inside(-1, HIP_IN))
pelvis.rod((-JOINT['hip'].x, JOINT['hip'].y, 0), (JOINT['hip'].x, JOINT['hip'].y, 0), 0.24, 'dark')
hull = Part('hull', (0, WAIST, 0))
hull.cut(above(WAIST), inside(1, SHOULDER), inside(-1, SHOULDER))
hull.rod((0, WAIST - 0.3, 0), (0, WAIST + 0.12, 0), 0.42, 'dark', sides=18)
for name, s in (('L', 1), ('R', -1)):
    hip, knee, back, ankle, shoulder, elbow = (side(JOINT[k], s) for k in ('hip', 'knee', 'back', 'ankle', 'shoulder', 'elbow'))
    # (The top corner of each shoulder belongs to the hull: the box up there is part of its back.)
    hull.cut(above(ARM_TOP), outside(s, SHOULDER))
    thigh = Part('thigh' + name, hip, pelvis)
    thigh.cut(below(WAIST), above(KNEE_TOP), outside(s, HIP_IN), inside(s, LEG_OUT))
    thigh.cut(below(KNEE_TOP), above(KNEE_BOTTOM), outside(s, HIP_IN), ahead(LINK_FRONT))
    link = Part('link' + name, knee, thigh)
    link.cut(below(KNEE_TOP), above(KNEE_BOTTOM), outside(s, HIP_IN), behind(LINK_FRONT), ahead(LINK_BACK))
    shin = Part('shin' + name, back, link)
    shin.cut(below(KNEE_TOP), above(KNEE_BOTTOM), outside(s, HIP_IN), behind(LINK_BACK))
    shin.cut(below(KNEE_BOTTOM), above(ANKLE_CUT), outside(s, 0.2))
    foot = Part('foot' + name, ankle, shin)
    foot.cut(below(ANKLE_CUT), outside(s, 0.0))
    arm = Part('arm' + name, shoulder, hull)
    arm.cut(below(ARM_TOP), above(ELBOW_CUT), outside(s, SHOULDER))
    arm.ball(shoulder - s * X * 0.12, 0.3, 'dark')
    gun = Part('gun' + name, elbow, arm)
    gun.cut(below(ELBOW_CUT), above(WAIST), outside(s, SHOULDER))
    gun.cut(below(WAIST), above(2.1), outside(s, LEG_OUT))
    gun.ball(elbow, 0.24, 'dark')

# Its eye: a bar of light over the lamp the model was painted with, on the face of the head.
front = max(v.co.z for v in src.verts if abs(v.co.x - LAMP[0]) < 0.14 and abs(v.co.y - LAMP[1]) < 0.12)
visor = Part('visor', (0, WAIST, 0), hull, material='visor')
visor.box((LAMP[0], LAMP[1], front + 0.01), (0.3, 0.13, 0.06), 'black')
print('BAKE lamp at', [LAMP[0], LAMP[1], round(front, 3)])

for part in parts: part.build()

def marker(name, at, parent):
    """A bare point that rides on a piece."""
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    at = Vector(at) - parent.origin
    o.location = (at.x, -at.z, at.y)
    o.parent = parent.object
by_name = {part.name: part for part in parts}
for name, s in (('L', 1), ('R', -1)): marker('muzzle' + name, side(MUZZLE, s), by_name['gun' + name])
bpy.ops.export_scene.gltf(filepath=out, export_format='GLB', export_yup=True, export_apply=False, export_animations=False,
                          export_image_format='WEBP', export_image_quality=85, export_tangents=False, export_cameras=False, export_lights=False)
tris = {o.name: sum(len(p.vertices) - 2 for p in o.data.polygons) for o in bpy.data.objects if o.type == 'MESH'}
print('BAKE wrote', out, tris, 'total', sum(tris.values()))
for o in bpy.data.objects:
    if o.type != 'MESH': continue
    co = np.array([(o.matrix_world @ v.co)[:] for v in o.data.vertices])
    print('BAKE', o.name, 'spans (x left, -y ahead, z up)', co.min(0).round(2), co.max(0).round(2))
