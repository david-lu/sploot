"""
Tommy Vercetti (GTA Vice City's .obj, from ZModeler: T-pose, y up, facing +z,
feet at y -0.983) -> a glb rigged to monet's 22 joints: joints placed for
him, each vertex weighted by its distance to the bones (each limb kept to its
own side), and each small separate piece held rigid to its nearest bone.

Usage: python3 scripts/rig-tommy.py "Tommy Vercetti.obj" public/characters/tommy.glb
(its texture, named in its .mtl, beside it; needs numpy).
"""
import json, struct, sys, numpy as np
from collections import defaultdict
src, out = sys.argv[1], sys.argv[2]
d = src.rsplit('/', 1)[0]
V, VT, faces = [], [], []   # faces: (mat, [(v, vt)])
mat = None
for l in open(src):
    p = l.split()
    if not p: continue
    if p[0] == 'v': V.append([float(x) for x in p[1:4]])
    elif p[0] == 'vt': VT.append([float(x) for x in p[1:3]])
    elif p[0] == 'usemtl': mat = p[1]
    elif p[0] == 'f':
        cs = []
        for t in p[1:]:
            q = t.split('/')
            cs.append((int(q[0]) - 1, int(q[1]) - 1 if len(q) > 1 and q[1] else -1))
        for k in range(1, len(cs) - 1): faces.append((mat, [cs[0], cs[k], cs[k + 1]]))
V, VT = np.array(V), np.array(VT) if VT else np.zeros((1, 2))
V[:, 1] -= V[:, 1].min()  # feet at 0
H = V[:, 1].max()
S = 1.0 / H  # about 1 tall
FOOT = 0.983  # where his feet were: the joints below are in his own coordinates

# --- monet's skeleton, placed on Tommy (in his own coordinates, then moved and scaled).
def sk():
    up = lambda x, y, z: (x, y + FOOT, z)
    J = [('root', None, (0, 0, 0)), ('hips', 'root', up(0, 0.0, -0.05)), ('spine', 'hips', up(0, 0.15, -0.05)),
         ('chest', 'spine', up(0, 0.32, -0.05)), ('neck', 'chest', up(0, 0.61, -0.06)), ('head', 'neck', up(0, 0.69, -0.03))]
    for s, sx in (('L', 1), ('R', -1)):
        J += [(f'upperLeg{s}', 'hips', up(sx * 0.1, -0.05, -0.04)), (f'lowerLeg{s}', f'upperLeg{s}', up(sx * 0.1, -0.53, -0.03)),
              (f'foot{s}', f'lowerLeg{s}', up(sx * 0.1, -0.88, -0.06)), (f'toe{s}', f'foot{s}', up(sx * 0.1, -0.955, 0.09)),
              (f'shoulder{s}', 'chest', up(sx * 0.07, 0.55, -0.07)), (f'upperArm{s}', f'shoulder{s}', up(sx * 0.22, 0.54, -0.08)),
              (f'lowerArm{s}', f'upperArm{s}', up(sx * 0.49, 0.53, -0.08)), (f'hand{s}', f'lowerArm{s}', up(sx * 0.76, 0.51, -0.09))]
    return J
J = sk()
names = [j[0] for j in J]
P = {n: np.array(at, float) for n, _, at in J}
# Bone segments for weighting: joint -> where it points (its child, or an end).
ends = {'hips': P['spine'], 'spine': P['chest'], 'chest': P['neck'], 'neck': P['head'], 'head': np.array([0, H, -0.03])}
for s, sx in (('L', 1), ('R', -1)):
    ends.update({f'upperLeg{s}': P[f'lowerLeg{s}'], f'lowerLeg{s}': P[f'foot{s}'], f'foot{s}': P[f'toe{s}'],
                 f'toe{s}': P[f'toe{s}'] + [0, 0, 0.07], f'shoulder{s}': P[f'upperArm{s}'], f'upperArm{s}': P[f'lowerArm{s}'],
                 f'lowerArm{s}': P[f'hand{s}'], f'hand{s}': P[f'hand{s}'] + [sx * 0.12, -0.01, 0]})
bones = [n for n in names if n in ends]
A = np.array([P[n] for n in bones]); B = np.array([ends[n] for n in bones])

def seg_dist(X):
    ab = B - A
    t = np.clip(((X[:, None, :] - A) * ab).sum(-1) / (ab * ab).sum(-1), 0, 1)
    return np.linalg.norm(X[:, None, :] - (A + t[..., None] * ab), axis=-1)

side = lambda n: 1 if n.endswith('L') else -1 if n.endswith('R') and n[-2].islower() else 0
def weights(X):
    D = seg_dist(X) + 1e-4
    # Keep each side's limbs to its own side of the body (an arm never takes the other leg).
    for k, n in enumerate(bones):
        s = side(n)
        if s: D[(X[:, 0] * s) < -0.016 * H, k] = 1e9
    w = D ** -6
    top = np.argsort(-w, axis=1)[:, :4]
    tw = np.take_along_axis(w, top, 1)
    tw[tw < tw[:, :1] * 0.02] = 0
    return top, tw / tw.sum(1, keepdims=True)

# Rigid pieces (holsters, the knife, small separate parts): one bone, the nearest to their middle.
parent = list(range(len(V)))
def find(a):
    while parent[a] != a: parent[a] = parent[parent[a]]; a = parent[a]
    return a
for _, cs in faces:
    for (a, _), (b, _) in zip(cs, cs[1:]): parent[find(a)] = find(b)
# (OBJ repeats positions at seams: merge equal positions too.)
seen = {}
for i, v in enumerate(map(tuple, V.round(5))):
    if v in seen: parent[find(i)] = find(seen[v])
    else: seen[v] = i
groups = defaultdict(list)
for i in range(len(V)): groups[find(i)].append(i)
top, tw = weights(V)
rigid = 0
for g in groups.values():
    pts = V[g]
    if np.linalg.norm(pts.max(0) - pts.min(0)) < 0.17 * H:
        t1, w1 = weights(pts.mean(0, keepdims=True))
        top[g] = t1[0]; tw[g] = 0; tw[g, 0] = 1; rigid += 1
print('vertices', len(V), 'tris', len(faces), 'pieces', len(groups), 'rigid', rigid)

# --- Unroll corners into glTF vertices (position+uv), a primitive per material.
mats = sorted({m for m, _ in faces})
verts, vkey, prims = [], {}, {m: [] for m in mats}
for m, cs in faces:
    for c in cs:
        if c not in vkey: vkey[c] = len(verts); verts.append(c)
        prims[m].append(vkey[c])
vi = np.array([c[0] for c in verts]); ti = np.array([c[1] for c in verts])
pos = (V[vi] * S).astype('<f4')
uv = VT[np.maximum(ti, 0)].astype('<f4'); uv[:, 1] = 1 - uv[:, 1]
jt = np.array([[bones.index(bones[k]) for k in row] for row in top[vi]])
joint_ix = np.array([[names.index(bones[k]) for k in row] for row in top[vi]], '<u2')
wt = tw[vi].astype('<f4'); joint_ix[wt == 0] = 0

# --- Write the glb.
blob = bytearray(); views = []; accs = []
def add(arr, target=None, **acc):
    while len(blob) % 4: blob.append(0)
    views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': arr.nbytes, **({'target': target} if target else {})})
    blob.extend(arr.tobytes())
    accs.append({'bufferView': len(views) - 1, 'count': len(arr), **acc}); return len(accs) - 1
a_pos = add(pos, 34962, componentType=5126, type='VEC3', min=pos.min(0).tolist(), max=pos.max(0).tolist())
a_uv = add(uv, 34962, componentType=5126, type='VEC2')
a_j = add(joint_ix, 34962, componentType=5123, type='VEC4')
a_w = add(wt, 34962, componentType=5126, type='VEC4')
prim_list = []
for k, m in enumerate(mats):
    ia = add(np.array(prims[m], '<u2'), 34963, componentType=5123, type='SCALAR')
    prim_list.append({'attributes': {'POSITION': a_pos, 'TEXCOORD_0': a_uv, 'JOINTS_0': a_j, 'WEIGHTS_0': a_w}, 'indices': ia, 'material': k})
ibm = np.zeros((len(names), 16), '<f4')
for k, n in enumerate(names):
    m = np.eye(4); m[:3, 3] = -P[n] * S; ibm[k] = m.T.reshape(-1)
a_ibm = add(ibm, componentType=5126, type='MAT4')
tex = next(l.split(None, 1)[1].strip() for l in open(src[:-4] + '.mtl') if l.startswith('map_Kd'))
png = open(f'{d}/{tex}', 'rb').read()
while len(blob) % 4: blob.append(0)
views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': len(png)}); blob.extend(png)
img_view = len(views) - 1
nodes = []
for k, (n, par, at) in enumerate(J):
    t = P[n] - (P[par] if par else 0)
    nodes.append({'name': n, 'translation': (t * S).tolist(), 'children': [c for c, j in enumerate(J) if j[1] == n] or None})
for nd in nodes:
    if nd['children'] is None: del nd['children']
nodes.append({'name': 'Tommy', 'mesh': 0, 'skin': 0})
materials = []
for m in mats:
    mm = {'name': f'tommy_{m}', 'pbrMetallicRoughness': {'baseColorTexture': {'index': 0}, 'metallicFactor': 0, 'roughnessFactor': 1}}
    materials.append(mm)
g = {'asset': {'version': '2.0', 'generator': 'monet rig-tommy.py', 'extras': {'eye': round((0.76 + FOOT) * S, 3)}},
     'scene': 0, 'scenes': [{'nodes': [0, len(nodes) - 1]}], 'nodes': nodes,
     'meshes': [{'name': 'Tommy', 'primitives': prim_list}],
     'skins': [{'joints': list(range(len(names))), 'inverseBindMatrices': a_ibm, 'skeleton': 0}],
     'materials': materials, 'textures': [{'source': 0, 'sampler': 0}],
     'samplers': [{'magFilter': 9729, 'minFilter': 9987}], 'images': [{'bufferView': img_view, 'mimeType': 'image/png'}],
     'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': accs}
js = json.dumps(g, separators=(',', ':')).encode()
js += b' ' * (-len(js) % 4); blob += b'\0' * (-len(blob) % 4)
with open(out, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(blob)))
    f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II', len(blob), 0x004E4942)); f.write(blob)
print('wrote', out, 12 + 16 + len(js) + len(blob), 'bytes')
