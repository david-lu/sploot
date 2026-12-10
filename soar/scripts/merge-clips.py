"""Several one-clip .glb files (as FBX2glTF makes of an animation .fbx) into one small .glb: the first one's
skeleton (no mesh, no skin), and every file's clip under a name of its own.

  python3 merge-clips.py out.glb name=clip.glb [name=clip.glb ...]

Each clip's channels are matched to the skeleton's nodes by name."""
import sys, json, struct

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
def add(src, data, acc):
    global length
    a = dict(src['accessors'][acc]); bv = src['bufferViews'][a['bufferView']]
    size = {'SCALAR': 1, 'VEC3': 3, 'VEC4': 4}[a['type']] * 4 * a['count']
    start = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    raw = data[start:start + size]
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
                new['samplers'].append({'input': seen[s['input']], 'output': add(src, data, s['output']), 'interpolation': s.get('interpolation', 'LINEAR')})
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
print(out, len(g['animations']), 'clips', round((20 + len(js) + 8 + len(binout)) / 1024), 'KB')
