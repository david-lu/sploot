"""Fit the soldier (retopo.py's output) to the skeleton gunnerMotion.ts animates, and write public/characters/gunner.glb.

usage: blender -b --factory-startup --python scripts/rig-soldier.py -- soldier-low.blend skeleton.glb public/characters/gunner.glb [debug.blend]

`skeleton.glb` is the file this one replaced, for its 65 joints and their names:
    git show 0b2c4e5:soar/public/characters/gunner.glb > skeleton.glb
The mesh is stood 1.793 units tall on its soles, as that one was, and each joint is moved to where the new body
bends (the table `J`, read off it). Rest orientations are kept, except that each limb is swung to lie along its
own bone, which is what the game's inverse kinematics assumes. Then it's bound with automatic weights and
cleaned: below the armpit an arm is its own island of the surface, nothing off it follows an arm bone, and what
a vertex loses that way goes to the bone of the body it mostly follows. From the collar up the weights are set
by hand (the helmet rigid on the head, the collar bones kept off the centre line). Four bones a vertex.
"""
import bpy, sys, numpy as np, mathutils, bmesh
from mathutils import Vector, Matrix
args = sys.argv[sys.argv.index('--') + 1:]
HEIGHT = 1.793
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=args[1])
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
for o in list(bpy.data.objects):
    if o.type == 'MESH': bpy.data.objects.remove(o)
for a in list(bpy.data.actions): bpy.data.actions.remove(a)
arm.animation_data_clear()
bpy.ops.wm.append(filepath=args[0] + '/Object/low', directory=args[0] + '/Object/', filename='low')
low = bpy.data.objects['low']; low.name = 'Soldier'; low.data.name = 'Soldier'
bpy.context.view_layer.objects.active = low; low.select_set(True)
c = np.array([v.co[:] for v in low.data.vertices])
s = HEIGHT / (c[:, 2].max() - c[:, 2].min())
low.scale = (s, s, s); low.location = (0, 0, -c[:, 2].min() * s)
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
co = np.array([v.co[:] for v in low.data.vertices])

# Where the joints are in the new figure (x is its left, -y its front, z up), read off its silhouette.
J = {
    'pelvis': (0, 0.061, 0.935), 'spine_01': (0, 0.02, 1.062), 'spine_02': (0, 0.008, 1.182), 'spine_03': (0, 0.012, 1.32),
    'neck_01': (0, 0.03, 1.50), 'Head': (0, 0.02, 1.59),
    'clavicle': (0.019, -0.06, 1.465), 'upperarm': (0.215, 0.05, 1.44), 'lowerarm': (0.29, 0.018, 1.165), 'hand': (0.312, -0.062, 0.93),
    'thigh': (0.10, 0.01, 0.95), 'calf': (0.135, 0.02, 0.60), 'foot': (0.17, 0.055, 0.12), 'ball': (0.19, -0.10, 0.02),
}
HAND = 0.72   # the new hands against the robot's
old = {b.name: b.matrix_local.copy() for b in arm.data.bones}
length = {b.name: b.length for b in arm.data.bones}
kids = {b.name: [c.name for c in b.children] for b in arm.data.bones}
def swing(a, b): return Vector(a).rotation_difference(Vector(b)).to_matrix()
new = {}
def put(name, pos, rot): new[name] = Matrix.Translation(Vector(pos)) @ rot.to_4x4()
for n in ('root',): new[n] = old[n].copy()
for n in ('pelvis', 'spine_01', 'spine_02', 'spine_03', 'neck_01', 'Head'): put(n, J[n], old[n].to_3x3())
def hand_axes(sign):
    # The hand's own long axis and flat side, from its vertices.
    pts = co[(co[:, 2] < J['hand'][2] - 0.01) & (co[:, 2] > 0.7) & (co[:, 0] * sign > 0.278)]
    centre = pts.mean(0); w, v = np.linalg.eigh(np.cov((pts - centre).T))
    return centre, v[:, 2], v[:, 0]
for sign, side in ((1, 'l'), (-1, 'r')):
    m = lambda p: Vector((p[0] * sign, p[1], p[2]))
    put('clavicle_' + side, m(J['clavicle']), old['clavicle_' + side].to_3x3())
    for chain in (('upperarm', 'lowerarm', 'hand'), ('thigh', 'calf', 'foot')):
        for a, b in zip(chain, chain[1:]):
            o = old[a + '_' + side].to_3x3()
            put(a + '_' + side, m(J[a]), swing(o.col[1], m(J[b]) - m(J[a])) @ o)
    put('foot_' + side, m(J['foot']), old['foot_' + side].to_3x3())
    ball = old['ball_' + side].to_3x3(); put('ball_' + side, m(J['ball']), ball)
    put('ball_leaf_' + side, m(J['ball']) + (old['ball_leaf_' + side].translation - old['ball_' + side].translation), old['ball_leaf_' + side].to_3x3())
    # The hand: along its own length, its flat side kept toward where the forearm's swing puts it.
    centre = hand_axes(sign)[0]
    wrist = m(J['hand'])
    o = old['hand_' + side].to_3x3()
    carried = new['lowerarm_' + side].to_3x3() @ old['lowerarm_' + side].to_3x3().inverted() @ o
    rot = carried
    print('RIG hand', side, 'centre', [round(v, 3) for v in centre], 'palm x', [round(v, 2) for v in rot.col[0]], 'thumb z', [round(v, 2) for v in rot.col[2]])
    put('hand_' + side, wrist, rot)
    r = rot @ o.inverted()
    def follow(name):
        for k in kids[name]:
            put(k, wrist + r @ ((old[k].translation - old['hand_' + side].translation) * HAND), r @ old[k].to_3x3())
            follow(k)
    follow('hand_' + side)
assert set(new) == set(old), set(old) - set(new)
bpy.ops.object.select_all(action='DESELECT'); arm.select_set(True); bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
for eb in arm.data.edit_bones:
    eb.use_connect = False
for eb in arm.data.edit_bones:
    L = length[eb.name] * (HAND if eb.name not in J and any(k in eb.name for k in ('index', 'middle', 'ring', 'pinky', 'thumb')) else 1)
    eb.matrix = new[eb.name]; eb.length = L
bpy.ops.object.mode_set(mode='OBJECT')
worst = 0
for b in arm.data.bones:
    d = (b.matrix_local.to_3x3() - new[b.name].to_3x3()); worst = max(worst, max(abs(v) for row in d for v in row), (b.matrix_local.translation - new[b.name].translation).length)
print('RIG worst rest error', worst)
for n in ('upperarm_l', 'lowerarm_l', 'hand_l', 'thigh_l', 'calf_l', 'foot_l', 'index_01_l'):
    b = arm.data.bones[n]; print('RIG', n, 'head', [round(v, 3) for v in b.head_local], 'Y', [round(v, 2) for v in b.matrix_local.to_3x3().col[1]], 'X', [round(v, 2) for v in b.matrix_local.to_3x3().col[0]], 'len', round((Vector(new[kids[n][0]].translation) - b.head_local).length, 3) if kids[n] else '')
# Bind.
bpy.ops.object.select_all(action='DESELECT'); low.select_set(True); arm.select_set(True); bpy.context.view_layer.objects.active = arm
r = bpy.ops.object.parent_set(type='ARMATURE_AUTO')
groups = {g.index: g.name for g in low.vertex_groups}
unweighted = sum(1 for v in low.data.vertices if not v.groups)
print('RIG bind', r, 'groups', len(groups), 'unweighted verts', unweighted)
# The hands hang beside the holsters, and heat spreads across that gap. Below the armpit an arm is its own island
# of the surface: nothing off it follows an arm bone, and nothing on it follows anything else.
bm = bmesh.new(); bm.from_mesh(low.data); bm.verts.ensure_lookup_table()
ARMPIT = 1.235
armbone = lambda n, side: n.endswith('_' + side) and not any(n.startswith(k) for k in ('thigh', 'calf', 'foot', 'ball'))
for sign, side in ((1, 'l'), (-1, 'r')):
    seed = min((v for v in bm.verts if v.co.x * sign > 0.28 and v.co.z > 0.7), key=lambda v: v.co.z)
    island = {seed.index}; stack = [seed]
    while stack:
        v = stack.pop()
        for e in v.link_edges:
            w = e.other_vert(v)
            if w.index not in island and w.co.z < ARMPIT: island.add(w.index); stack.append(w)
    xs = [bm.verts[i].co.x * sign for i in island]
    print('RIG arm island', side, len(island), 'x from', round(min(xs), 3))
    assert min(xs) > 0.15, 'the arm is joined to the body below the armpit'
    lower = [g for g in low.vertex_groups if armbone(g.name, side) and not g.name.startswith(('clavicle', 'upperarm'))]
    whole = [g for g in low.vertex_groups if armbone(g.name, side)]
    other = [g for g in low.vertex_groups if not armbone(g.name, side)]
    rest = [v.index for v in bm.verts if v.index not in island]
    # What a vertex off the arm loses goes to the bone of the body it mostly follows (or the spine at its height):
    # left to be shared out among whatever else it has, a trace of the upper arm would become half of it.
    upper = [g for g in whole if g not in lower]
    drop = {g.index for g in lower}
    below = {g.index for g in upper}
    body = {g.index for g in other if not g.name.endswith(('_l', '_r')) or g.name.startswith(('thigh', 'calf', 'foot', 'ball'))}
    moved = 0
    for i in rest:
        v = low.data.vertices[i]
        gone = drop | (below if v.co.z < ARMPIT else set())
        lost = sum(e.weight for e in v.groups if e.group in gone)
        if lost < 1e-4: continue
        keep = [e for e in v.groups if e.group in body]
        if keep: to = low.vertex_groups[max(keep, key=lambda e: e.weight).group]
        else: to = low.vertex_groups['pelvis' if v.co.z < 1.0 else 'spine_01' if v.co.z < 1.12 else 'spine_02' if v.co.z < 1.25 else 'spine_03']
        to.add([i], lost, 'ADD'); moved += 1
    print('RIG', side, 'arm weight handed back to the body on', moved, 'vertices')
    for g in lower: g.remove(rest)
    for g in upper: g.remove([i for i in rest if low.data.vertices[i].co.z < ARMPIT])
    for g in other: g.remove(list(island))
    for i in island:
        if not low.data.vertices[i].groups: low.vertex_groups['lowerarm_' + side].add([i], 1, 'REPLACE')
bm.free()
print('RIG unweighted after', sum(1 for v in low.data.vertices if not v.groups))
# Four bones a vertex at most, as the file allows, and no stray weights.
bpy.ops.object.select_all(action='DESELECT'); low.select_set(True); bpy.context.view_layer.objects.active = low
# Even out what's left: no vertex should follow a bone its neighbours hardly do.
bpy.ops.object.mode_set(mode='WEIGHT_PAINT')
bpy.ops.object.vertex_group_smooth(group_select_mode='ALL', factor=0.5, repeat=2)
bpy.ops.object.mode_set(mode='OBJECT')
print('RIG smoothed')
# From the collar up, by hand. Automatic weights hang the collar, the base of the neck and the top of the chest off the
# collar bones, which run through there on their way to the shoulders: 35 to 45% each side on the centre line, so the
# neck sheared whenever an arm came forward. And they share the helmet's rim between the head and the neck, so it bent
# as the head turned. Instead:
#   - the collar bones (and upper arms) have nothing on the centre line, growing to their own share by the shoulder,
#     and what they lose goes to the chest;
#   - the collar inside the shoulders passes from the chest to the neck bone going up;
#   - the seal under the helmet passes from the neck bone to the head;
#   - the helmet, down to its chin and the guard at its nape, is all the head's.
HELMET, SEAL, COLLAR = 1.578, 1.535, 1.47             # heights (z): the helmet's lower edge, the seal's, and where the collar starts to follow the neck
CLAV_IN, CLAV_OUT, NECK_IN, NECK_OUT = 0.05, 0.17, 0.09, 0.15   # |x|: where a collar bone's share starts and is whole; where the neck's is whole and ends
ease = lambda x, a, b: (lambda t: t * t * (3 - 2 * t))(min(1.0, max(0.0, (x - a) / (b - a))))
names = {g.index: g.name for g in low.vertex_groups}
changed = 0
for v in low.data.vertices:
    z, x = v.co.z, abs(v.co.x)
    if z < 1.36: continue
    w = {names[e.group]: e.weight for e in v.groups}
    total = sum(w.values())
    if total <= 0: continue
    w = {k: a / total for k, a in w.items()}
    before = dict(w)
    keep = ease(x, CLAV_IN, CLAV_OUT)
    for k in list(w):
        if k.startswith(('clavicle', 'upperarm')):
            w['spine_03'] = w.get('spine_03', 0) + w[k] * (1 - keep); w[k] *= keep
    neck = ease(z, COLLAR, SEAL) * (1 - ease(x, NECK_IN, NECK_OUT))
    head = 1.0 if z >= HELMET else ease(z, SEAL, HELMET) * (1 - ease(x, 0.11, 0.14))
    w = {k: a * (1 - neck) for k, a in w.items()}; w['neck_01'] = w.get('neck_01', 0) + neck
    w = {k: a * (1 - head) for k, a in w.items()}; w['Head'] = w.get('Head', 0) + head
    if all(abs(w.get(k, 0) - before.get(k, 0)) < 1e-4 for k in set(w) | set(before)): continue
    changed += 1
    for k in set(w) | set(before):
        if w.get(k, 0) > 1e-4: low.vertex_groups[k].add([v.index], w[k], 'REPLACE')
        elif k in before: low.vertex_groups[k].remove([v.index])
print('RIG collar, neck and helmet reweighted on', changed, 'vertices')
bpy.ops.object.vertex_group_limit_total(limit=4); bpy.ops.object.vertex_group_clean(group_select_mode='ALL', limit=0.02); bpy.ops.object.vertex_group_normalize_all(lock_active=False)
# The texture at the size the game carries.
img = bpy.data.images['diffuse']; img.scale(1024, 1024); img.pack()
if len(args) > 3: bpy.ops.wm.save_as_mainfile(filepath=args[3])
bpy.ops.object.select_all(action='DESELECT'); low.select_set(True); arm.select_set(True)
bpy.ops.export_scene.gltf(filepath=args[2], export_format='GLB', use_selection=True, export_animations=False, export_yup=True, export_skins=True,
    export_image_format='JPEG', export_image_quality=88, export_tangents=False, export_apply=False, export_def_bones=False)
print('RIG wrote', args[2])
