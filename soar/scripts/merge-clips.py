"""Several one-clip .glb files (as FBX2glTF makes of an animation .fbx) into one small .glb: the first one's
skeleton (no mesh, no skin), and every file's clip under a name of its own.

  python3 merge-clips.py out.glb name=clip.glb [name=clip.glb ...]

Each clip's channels are matched to the skeleton's nodes by name.

Rotation keys that stick out are taken back between their neighbours: FBX2glTF bakes the .fbx's Euler curves a frame
at a time, and where an angle wraps round (179 to -179 degrees) the frame between the two keys comes out half way,
facing the other way: a limb flicked right round for one frame."""
import sys, json, struct, math

def load(path):
    f = open(path, 'rb'); f.read(12)
    n, _ = struct.unpack('<I4s', f.read(8)); g = json.loads(f.read(n))
    m, _ = struct.unpack('<I4s', f.read(8)); return g, f.read(m)

out, parts = sys.argv[1], [a.split('=', 1) for a in sys.argv[2:]]
base, _ = load(parts[0][1])
nodes = [{k: v for k, v in n.items() if k in ('name', 'translation', 'rotation', 'scale', 'children')} for n in base['nodes']]
index = {n.get('name'): i for i, n in enumerate(nodes)}
g = {'asset': {'version': '2.0', 'generator': 'soar merge-clips'}, 'scene': 0, 'scenes': [{'nodes': base['scenes'][base.get('scene', 0)]['nodes']}], 'nodes': nodes, 'animations': [], 'accessors': [], 'bufferViews': [], 'buffers': [{}]}
chunks, length = [], 0
def smooth(raw):
    """A rotation track's keys (x y z w each), any that sticks out from both its neighbours put between them."""
    q = [list(struct.unpack_from('<4f', raw, i)) for i in range(0, len(raw), 16)]
    dot = lambda a, b: sum(x * y for x, y in zip(a, b))
    turn = lambda a, b: 2 * math.degrees(math.acos(min(1, abs(dot(a, b)))))
    def between(a, b):
        s = 1 if dot(a, b) >= 0 else -1
        m = [x + s * y for x, y in zip(a, b)]; l = math.sqrt(dot(m, m)) or 1
        return [x / l for x in m]
    fixed = 0
    for k in range(1, len(q) - 1):
        a, b, c = turn(q[k - 1], q[k]), turn(q[k], q[k + 1]), turn(q[k - 1], q[k + 1])
        if min(a, b) > 35 and c < 0.8 * min(a, b): q[k] = between(q[k - 1], q[k + 1]); fixed += 1
    return b''.join(struct.pack('<4f', *x) for x in q), fixed
mended = 0
def add(src, data, acc, rotation=False):
    global length, mended
    a = dict(src['accessors'][acc]); bv = src['bufferViews'][a['bufferView']]
    size = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[a['type']] * 4 * a['count']
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    raw = data[start:start + size]
    if rotation and a['type'] == 'VEC4': raw, n = smooth(raw); mended += n
    pad = (4 - length % 4) % 4; chunks.append(b'\0' * pad); length += pad
    g['bufferViews'].append({'buffer': 0, 'byteOffset': length, 'byteLength': len(raw)}); chunks.append(raw); length += len(raw)
    a['bufferView'] = len(g['bufferViews']) - 1; a.pop('byteOffset', None)
    g['accessors'].append(a); return len(g['accessors']) - 1
for name, path in parts:
    src, data = load(path)
    for anim in src.get('animations', [])[:1]:
        new, seen = {'name': name, 'channels': [], 'samplers': []}, {}
        for ch in anim['channels']:
            node = index.get(src['nodes'][ch['target']['node']].get('name'))
            if node is None: continue
            s = anim['samplers'][ch['sampler']]
            key = (s['input'], s['output'])
            if key not in seen:
                if s['input'] not in seen: seen[s['input']] = add(src, data, s['input'])
                new['samplers'].append({'input': seen[s['input']], 'output': add(src, data, s['output'], ch['target']['path'] == 'rotation' and s.get('interpolation', 'LINEAR') == 'LINEAR'), 'interpolation': s.get('interpolation', 'LINEAR')})
                seen[key] = len(new['samplers']) - 1
            new['channels'].append({'sampler': seen[key], 'target': {'node': node, 'path': ch['target']['path']}})
        g['animations'].append(new)
binout = b''.join(chunks); binout += b'\0' * ((4 - len(binout) % 4) % 4)
g['buffers'] = [{'byteLength': len(binout)}]
js = json.dumps(g, separators=(',', ':')).encode(); js += b' ' * ((4 - len(js) % 4) % 4)
with open(out, 'wb') as o:
    o.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(binout)))
    o.write(struct.pack('<I4s', len(js), b'JSON')); o.write(js)
    o.write(struct.pack('<I4s', len(binout), b'BIN\0')); o.write(binout)
print(out, len(g['animations']), 'clips', mended, 'keys mended', round((20 + len(js) + 8 + len(binout)) / 1024), 'KB')
