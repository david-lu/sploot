"""
Bakes a rigged .blend's actions into a small .glb for monet: the deform
bones' skeleton (no mesh, no fingers) and, for each action asked for, the
bones' poses frame by frame as the rig evaluates them (IK, foot roll and
all), cut to one loop where it loops.

  Blender -b rig.blend --python scripts/bake-blender-animations.py -- out.glb \
      "B-" "idle=HumanF@Idle01:loop" "walk=HumanF@Walk01_Forward:loop" ...

Arguments after `--`: the output, the deform bones' name prefix, then
name=action[:loop]. A loop's length is found from the pose itself: the
shortest period over which the bones come back to where they were.

Made for Kevin Iglesias's Human Basic Motions (keviniglesias.com) and
Unity-chan's motions (© Unity Technologies Japan/UCL; their FBXs gathered
onto one armature first), whose licenses let them be used in a game but
not handed on as extractable files: the .glb this makes is kept out of the
repository (see .gitignore). `COPYRIGHT` in the environment sets its
copyright line.
"""
import bpy, json, os, struct, sys
from mathutils import Matrix

args = sys.argv[sys.argv.index('--') + 1:]
out, prefix, specs = args[0], args[1], args[2:]
FINGER = ('Finger', 'thumb', 'pinky', 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky', 'Prop', 'jaw', 'spineProxy')

arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
scene = bpy.context.scene
fps = scene.render.fps / scene.render.fps_base
bones = [b for b in arm.data.bones if b.name.startswith(prefix) and not any(k in b.name for k in FINGER)]
names = {b.name for b in bones}
def parent_of(b):
    p = b.parent
    while p and p.name not in names:
        p = p.parent
    return p
# Parents first.
order = []
def visit(b):
    order.append(b)
    for c in bones:
        if parent_of(c) == b:
            visit(c)
for b in bones:
    if parent_of(b) is None:
        visit(b)
index = {b.name: i for i, b in enumerate(order)}

# Blender's z up, the character facing -y; glTF's y up (x stays x): (x, y, z) → (x, z, -y).
TO_GLTF = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))

def local(mats):
    """Armature-space matrices → each bone's under its parent (glTF's axes)."""
    res = []
    for b in order:
        m = TO_GLTF @ arm.matrix_world @ mats[b.name]
        p = parent_of(b)
        if p:
            m = (TO_GLTF @ arm.matrix_world @ mats[p.name]).inverted() @ m
        t, r, s = m.decompose()
        res.append((tuple(t), (r.x, r.y, r.z, r.w), tuple(s)))
    return res

rest = local({b.name: b.matrix_local for b in order})

def assign(action):
    ad = arm.animation_data or arm.animation_data_create()
    ad.action = action
    if hasattr(ad, 'action_slot') and getattr(action, 'slots', None):
        ad.action_slot = action.slots[0]

def pose_at(f):
    scene.frame_set(int(f), subframe=f - int(f))
    return {b.name: arm.pose.bones[b.name].matrix.copy() for b in order}

def flat(p):
    v = []
    for t, r, s in p:
        v += list(t) + [c * 0.3 for c in r]
    return v

clips = []
for spec in specs:
    name, rest_of = spec.split('=', 1)
    action_name, _, mode = rest_of.partition(':')
    action = bpy.data.actions[action_name]
    assign(action)
    a, b = int(action.frame_range[0]), int(action.frame_range[1])
    frames = {f: local(pose_at(f)) for f in range(a, b + 1)}
    start = max(a, 1)
    # Some actions' first frame is a stray key (Idle01's left arm is out at frame 1 and
    # back by 2): drop leading frames that leap to the next far more than frames do.
    steps = sorted(sum((x - y) ** 2 for x, y in zip(flat(frames[f]), flat(frames[f + 1]))) for f in range(start, b))
    usual = steps[len(steps) // 2]
    while start < b - 8 and sum((x - y) ** 2 for x, y in zip(flat(frames[start]), flat(frames[start + 1]))) > 25 * usual + 1e-6:
        print(f'BAKE {name}: dropped frame {start}, a leap from the next')
        start += 1
    if mode == 'loop':
        # The loop: the shortest period P (past a few frames) over which the pose comes back.
        ref = [flat(frames[f]) for f in range(start, b + 1)]
        best = None
        for P in range(8, len(ref)):
            n = min(6, len(ref) - P)
            d = sum(sum((x - y) ** 2 for x, y in zip(ref[k], ref[k + P])) for k in range(n)) / n
            if best is None or d < best[1] - 1e-9:
                best = (P, d)
            if d < 1e-6:
                best = (P, d)
                break
        period = best[0]
        keys = [frames[f] for f in range(start, start + period + 1)]
        print(f'BAKE {name} <- {action_name}: loop of {period} frames ({period / fps:.3f} s) from {start}, error {best[1]:.2e}')
    else:
        keys = [frames[f] for f in range(start, b + 1)]
        print(f'BAKE {name} <- {action_name}: {len(keys)} frames')
    clips.append((name, keys))

# --- The .glb: nodes, and per clip, a translation and a rotation track per bone.
blob = bytearray()
views, accessors = [], []
def add(values, kind, count, minmax=False):
    off = len(blob)
    blob.extend(struct.pack(f'<{len(values)}f', *values))
    views.append({'buffer': 0, 'byteOffset': off, 'byteLength': len(values) * 4})
    acc = {'bufferView': len(views) - 1, 'componentType': 5126, 'count': count, 'type': kind}
    if minmax:
        acc['min'] = [min(values)]
        acc['max'] = [max(values)]
    accessors.append(acc)
    return len(accessors) - 1

nodes = []
for i, b in enumerate(order):
    t, r, s = rest[i]
    node = {'name': b.name, 'translation': list(t), 'rotation': list(r), 'scale': list(s)}
    kids = [index[c.name] for c in order if parent_of(c) == b]
    if kids:
        node['children'] = kids
    nodes.append(node)
animations = []
for name, keys in clips:
    times = add([k / fps for k in range(len(keys))], 'SCALAR', len(keys), True)
    samplers, channels = [], []
    for j in range(len(order)):
        tv, rv = [], []
        prev = None
        for k in keys:
            t, r, _ = k[j]
            if prev and sum(x * y for x, y in zip(r, prev)) < 0:
                r = tuple(-x for x in r)
            prev = r
            tv += t
            rv += r
        samplers.append({'input': times, 'output': add(tv, 'VEC3', len(keys)), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': j, 'path': 'translation'}})
        samplers.append({'input': times, 'output': add(rv, 'VEC4', len(keys)), 'interpolation': 'LINEAR'})
        channels.append({'sampler': len(samplers) - 1, 'target': {'node': j, 'path': 'rotation'}})
    animations.append({'name': name, 'samplers': samplers, 'channels': channels})

gltf = {
    'asset': {'version': '2.0', 'generator': 'monet bake-blender-animations', 'copyright': os.environ.get('COPYRIGHT', 'Human Basic Motions by Kevin Iglesias (keviniglesias.com); not for redistribution')},
    'scene': 0, 'scenes': [{'nodes': [i for i, b in enumerate(order) if parent_of(b) is None]}],
    'nodes': nodes, 'animations': animations, 'accessors': accessors, 'bufferViews': views,
    'buffers': [{'byteLength': len(blob)}],
}
j = json.dumps(gltf).encode()
j += b' ' * ((4 - len(j) % 4) % 4)
blob += b'\0' * ((4 - len(blob) % 4) % 4)
with open(out, 'wb') as fh:
    fh.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(j) + 8 + len(blob)))
    fh.write(struct.pack('<II', len(j), 0x4E4F534A) + j)
    fh.write(struct.pack('<II', len(blob), 0x004E4942) + bytes(blob))
print(f'WROTE {out}: {len(order)} bones, {len(clips)} clips, {(len(j) + len(blob)) // 1024} KB')
