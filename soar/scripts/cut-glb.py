"""Cut a .glb down to some of its animations, keeping its mesh, skin and skeleton. usage: cutglb.py in.glb out.glb Clip,Clip,..."""
import sys, json, struct
src, out, keep = sys.argv[1], sys.argv[2], sys.argv[3].split(',')
f = open(src, 'rb'); f.read(12)
n, _ = struct.unpack('<I4s', f.read(8)); g = json.loads(f.read(n))
m, _ = struct.unpack('<I4s', f.read(8)); bin_ = f.read(m)
g['animations'] = [a for a in g['animations'] if a['name'] in keep]
used = set()
for mesh in g.get('meshes', []):
    for p in mesh['primitives']:
        used.update(p['attributes'].values())
        if 'indices' in p: used.add(p['indices'])
        for t in p.get('targets', []): used.update(t.values())
for s in g.get('skins', []):
    if 'inverseBindMatrices' in s: used.add(s['inverseBindMatrices'])
for a in g['animations']:
    for s in a['samplers']: used.update([s['input'], s['output']])
order = sorted(used); amap = {o: i for i, o in enumerate(order)}
views, vmap, chunks, length = [], {}, [], 0
accs = []
for o in order:
    a = dict(g['accessors'][o]); v = a['bufferView']
    if v not in vmap:
        bv = dict(g['bufferViews'][v]); data = bin_[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]
        pad = (4 - length % 4) % 4; chunks.append(b'\0' * pad); length += pad
        bv['byteOffset'] = length; chunks.append(data); length += len(data)
        vmap[v] = len(views); views.append(bv)
    a['bufferView'] = vmap[v]; accs.append(a)
g['accessors'], g['bufferViews'] = accs, views
for mesh in g.get('meshes', []):
    for p in mesh['primitives']:
        p['attributes'] = {k: amap[v] for k, v in p['attributes'].items()}
        if 'indices' in p: p['indices'] = amap[p['indices']]
for s in g.get('skins', []):
    if 'inverseBindMatrices' in s: s['inverseBindMatrices'] = amap[s['inverseBindMatrices']]
for a in g['animations']:
    for s in a['samplers']: s['input'], s['output'] = amap[s['input']], amap[s['output']]
binout = b''.join(chunks); binout += b'\0' * ((4 - len(binout) % 4) % 4)
g['buffers'] = [{'byteLength': len(binout)}]
js = json.dumps(g, separators=(',', ':')).encode(); js += b' ' * ((4 - len(js) % 4) % 4)
with open(out, 'wb') as o:
    o.write(struct.pack('<4sII', b'glTF', 2, 12 + 8 + len(js) + 8 + len(binout)))
    o.write(struct.pack('<I4s', len(js), b'JSON')); o.write(js)
    o.write(struct.pack('<I4s', len(binout), b'BIN\0')); o.write(binout)
print(out, len(g['animations']), 'clips', round((20 + len(js) + 8 + len(binout)) / 1024), 'KB')
