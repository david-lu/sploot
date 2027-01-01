"""Extract the service hardware from Sci-Fi Kitbash Volume 1, Asset Lineup Part 2.

blender -b --factory-startup --disable-autoexec /path/to/Lineup-Part-2.blend \
    --python-exit-code 1 -P scripts/bake-block-parts.py

Read original vertices, independent of scene modifiers, drivers and materials.
Keep the main profiles, discard fasteners and close each solid for collision.
"""
import json
from pathlib import Path

import bpy
from mathutils import Vector

OUT = Path(__file__).resolve().parents[1] / "src" / "blockParts.json"


def points(name):
    obj = bpy.data.objects[name]
    return [obj.matrix_world @ v.co for v in obj.data.vertices]


class Source:
    """Find distinct castings in a joined kit object by a vertex on each one."""
    def __init__(self, name, prefix="Sci Fi Group - Kitbash - "):
        obj = bpy.data.objects[prefix + name]
        self.v = points(obj.name)
        self.links = [[] for _ in self.v]
        for e in obj.data.edges:
            a, b = e.vertices
            self.links[a].append(b)
            self.links[b].append(a)

    def bounds(self, *indices):
        todo, seen = list(indices), set(indices)
        for i in todo:
            for j in self.links[i]:
                if j not in seen:
                    seen.add(j)
                    todo.append(j)
        axes = list(zip(*(self.v[i] for i in todo)))
        return [min(axis) for axis in axes] + [max(axis) for axis in axes]


class Mesh:
    def __init__(self):
        self.verts = []
        self.faces = {}

    def face(self, tint, *indices):
        self.faces.setdefault(tint, []).append(indices)

    def prism(self, tint, a, b, profile):
        """Extrude a convex side elevation along the width of a fitting."""
        assert b > a
        start = len(self.verts)
        n = len(profile)
        if sum(p.y * q.z - q.y * p.z for p, q in zip(profile, profile[1:] + profile[:1])) < 0:
            profile = profile[::-1]
        for x in (a, b):
            self.verts.extend(Vector((x, p.y, p.z)) for p in profile)
        self.face(tint, *reversed(range(start, start + n)))
        self.face(tint, *range(start + n, start + 2 * n))
        for i in range(n):
            j, k = start + i, start + (i + 1) % n
            self.face(tint, j, k, k + n, j + n)

    def box(self, tint, x0, y0, z0, x1, y1, z1, bevel=0):
        assert 0 <= bevel < min(y1 - y0, (z1 - z0) / 2)
        front = [(y0, z1), (y0, z0)] if not bevel else [
            (y0 + bevel, z1), (y0, z1 - bevel), (y0, z0 + bevel), (y0 + bevel, z0)]
        self.prism(tint, x0, x1, [Vector((0, y, z)) for y, z in [(y1, z0), (y1, z1)] + front])

    def upright(self, tint, bottom, top, outline):
        start = len(self.verts)
        self.prism(tint, bottom, top, [Vector((0, x, y)) for x, y in outline])
        for p in self.verts[start:]:
            p.x, p.y, p.z = p.y, p.z, p.x

    def sweep(self, sections):
        # Each row faces along the run. Triangulate the twisted quads
        # at the elbows and cap the run at both sockets.
        count = len(sections[0][0])
        for i, (row, tint) in enumerate(sections):
            n = len(self.verts)
            self.verts.extend(row)
            if i == 0:
                self.face(tint, *reversed(range(n, n + count)))
                continue
            for j in range(count):
                a, b = n + j, n + (j + 1) % count
                self.face(tint, a - count, b - count, b)
                self.face(tint, a - count, b, a)
        self.face(tint, *range(n, n + count))

    def pack(self):
        # Local right, up, outward. Quantise after fitting the whole assembly.
        coords = [(p.x, p.z, -p.y) for p in self.verts]
        limits = [(min(axis), max(axis)) for axis in zip(*coords)]
        xyz = [round(10000 * (v - a) / (b - a)) for p in coords for v, (a, b) in zip(p, limits)]
        return dict(xyz=xyz, faces=self.faces)

    def fitting(self):
        # Preserve the original aspect and projection when fitting a recess.
        w, d, h = [max(axis) - min(axis) for axis in zip(*self.verts)]
        return dict(self.pack(), rise=round(h / w, 5), reach=round(d / w, 5))


def grille():
    v = points("Sci Fi Group - Kitbash - 2F")
    m = Mesh()
    # Twin intake: recess the casting behind the inset louvres. Preserve
    # the rake and three projecting ribs, with a common brow over the banks.
    side = [v[i] for i in (3605, 3599, 3606, 3612, 3601)]
    back = [p + Vector((0, 0.86, 0)) if i < 3 else p for i, p in enumerate(side)]
    back[0].z = back[4].z = v[3710].z
    m.prism("shadow", v[3709].x, v[3664].x, back)
    for a, b in [(3599, 3578), (3577, 3598)]:
        m.prism("steel", v[a].x, v[b].x, side)
    # A slightly proud centre post hides the join, allowing both banks
    # to share a closed blade without any coincident faces at the seam.
    m.prism("steel", v[3581].x, v[3574].x, [p - Vector((0, 0.43, 0)) for p in side])
    rail = [v[i] for i in (3716, 3710, 3717, 3723, 3712)]
    for a, b in [(3705, 3724), (3686, 3705), (3664, 3686)]:
        xs = [p.x for p in v[a:b]]
        m.prism("rim", min(xs), max(xs), rail)
    m.prism("steel", v[3578].x, v[3577].x, [v[i] for i in (3605, 3599, 3597, 3603)])
    hood = v[28:210]
    y, z = min(p.y for p in hood), min(p.z for p in hood)
    top = max(p.z for p in hood)
    m.prism("rim", v[3578].x, v[3577].x, [Vector((0, d, h)) for d, h in
            [(y, z), (y, top - 0.6), (y + 0.6, top), (y + 4, top), (y + 4, z)]])
    for i in range(1086, 3462, 264):
        a, b = v[i + 132 + 28], v[i + 30]
        lip = v[i + 36]
        root = v[i + 32] + Vector((0, 0.85, 0))
        m.prism("blade", a.x, b.x, [lip, root, v[i + 33]])
    return m.fitting()


def duct(banded=True):
    v = points("Sci Fi Group - Kitbash - 2I")
    m = Mesh()
    m.prism("steel", v[70].x, v[72].x, [v[i] for i in (70, 88, 89, 74, 79, 76)])
    if not banded:
        return m.pack()
    strap = [v[i] for i in (0, 10, 11, 4, 9, 6)]
    for i in (0, 28, 56):
        m.prism("rim", v[i].x, v[i + 2].x, strap)
    return m.pack()


def pipe(straight=False):
    v = points("Plane.008")
    m = Mesh()
    # Sample six of each sweep's 24 corners. Keep both bends, shorten the
    # buried return and replace the bevel stacks with one integral collar.
    def ring(i):
        return [v[48 + 24 * i + j] for j in range(20, -1, -4)]

    sections = [(ring(0), "blade")]
    if straight:
        # Constant section between two sockets, without the wall return.
        sections.append(([p + Vector((0, 0, 1)) for p in ring(0)], "blade"))
        m.sweep(sections)
        return m.pack()
    collar = [a.lerp(b, 0.56) for a, b in zip(ring(0), ring(1))]
    center = sum(collar, Vector()) / 6
    for dz, scale, tint in [(-0.81, 1, "blade"), (-0.66, 1.47, "rim"),
                            (0.66, 1.47, "steel"), (0.81, 1, "rim")]:
        sections.append(([center + (p - center) * scale + Vector((0, 0, dz)) for p in collar], tint))
    sections.extend((ring(i), "blade") for i in (1, 5, 10, 11))
    sections.extend((ring(i), "rim") for i in (15, 20))
    sections.append(([p - Vector((0, 5.35, 0)) for p in ring(21)], "steel"))
    m.sweep(sections)
    return m.pack()


def grate():
    # 1C has a flat face. Crop the back of the housing to the jambs and
    # retain the crossing bars and pitched rain cap over its four slots.
    s, m = Source("1C"), Mesh()
    v = s.v
    left, right = s.bounds(494), s.bounds(266)
    m.box("shadow", left[0], v[0].y, left[2], right[3], left[4], v[36].z)
    for post in (left, right):
        m.box("blade", *post, bevel=0.6)
    m.box("steel", left[3], v[39].y, left[2], right[0], v[41].y, v[33].z, bevel=0.6)
    m.box("rim", left[0], s.bounds(94)[1], v[35].z, right[3], left[4], s.bounds(94)[5], bevel=0.7)
    for i in range(0, 32, 8):
        m.box("iron", left[3], v[32].y, v[i].z, right[0], v[41].y, v[i + 3].z)
    # Keep every other upright and give it the combined thickness.
    for i in range(1318, 1358, 16):
        x, y, _, X, Y, _ = s.bounds(i)
        m.box("blade", x - 0.22, y - 0.8, v[33].z, X + 0.22, Y, v[35].z)
    return m.fitting()


def valve():
    # The narrow 1A assembly has a flanged body between two yokes.
    # The mounting wall swallows the tails of its four tie bars.
    s, m = Source("1A"), Mesh()
    case = s.bounds(70)
    back = case[4]
    for i, tint in [(0, "steel"), (8, "blade"), (999, "blade")]:
        casting = s.bounds(i)
        casting[4] = back
        m.box(tint, *casting)
    m.box("iron", *case)
    for i in (174, 677, 1165, 1668):
        casting = s.bounds(i)
        casting[4] = back
        m.box("rim", *casting)
    return m.fitting()


def cartridges():
    # One full-width row of 1G1, with the original cartridge breaks
    # between the two rails. Merge the coplanar sections of each rail.
    s, m = Source("1G1"), Mesh()
    box = s.bounds(234, 1540)
    box[1], box[4] = s.bounds(368)[1], s.bounds(368)[4]
    box[2] -= 0.95
    box[5] += 0.95
    m.box("steel", *box, bevel=0.47)
    for i in (234, 638, 919, 1944, 1540):
        x, y, z, X, Y, Z = s.bounds(i)
        m.box("shadow", x + 0.19, y, z, X - 0.19, Y, Z)
    for i in (62, 78):
        m.box("blade", *s.bounds(i, i + 1306))
    return m.fitting()


def offset_pipe():
    # Plane.037 jogs sideways before the elbow. Sample the original
    # sweep through both tangencies, stopping inside the receiver.
    v = points("Plane.037")
    m = Mesh()
    m.sweep([([v[i * 24 + j] for j in range(0, 24, 4)], "blade")
             for i in (2, 3, 7, 8, 12, 13, 18, 22, 23)])
    return m.fitting()


def shutter():
    s, m = Source("1B"), Mesh()
    # Crop the deep rear housing at the jambs. Repeat the original rib
    # pitch across the door and keep the projecting shoes at either end.
    v = s.v
    left, right = s.bounds(440), s.bounds(224)
    _, _, z0, _, _, z1 = s.bounds(0)
    m.box("shadow", left[0], v[0].y + 0.4, z0 - 1, right[3], left[4], z1 + 1)
    for jamb in (left, right):
        m.box("blade", *jamb, bevel=0.65)
    for i in (52, 1392, 656, 660, 1996, 2000):
        casting = s.bounds(i)
        casting[4] = left[4] - 0.2
        m.box("rim" if i in (52, 1392) else "steel", *casting, bevel=0.44)
    for j in range(-1, 9):
        z = v[0].z - j * (v[0].z - v[8].z)
        m.box("steel", left[3] - 0.2, v[32].y, z, right[0] + 0.2, v[0].y + 0.7, z + v[3].z - v[0].z)
    return m.fitting()


def filter_mesh():
    s, m = Source("1G3"), Mesh()
    case = s.bounds(368, 894)
    case[1] += 0.65
    m.box("blade", *case, bevel=0.7)
    # Fuse each pair of cartridges behind its two retaining rails.
    for i in (234, 164, 94):
        m.box("iron", *s.bounds(i, i + 526))
    for i in (62, 78, 304, 320, 336, 352):
        m.box("rim", *s.bounds(i, i + 526))
    for i in (0, 526):
        m.box("steel", *s.bounds(i, i + 4))
    return m


def exchanger():
    s, m = Source("2E"), Mesh()
    case = s.bounds(668)
    case[1] += 1.45
    m.box("steel", *case, bevel=1.1)
    for i in (28, 790):
        m.box("blade", *s.bounds(i, i + 2, i + 1586), bevel=0.65)
    for i in (701, 711, 2285):
        strap = s.bounds(i)
        strap[1] -= 0.55
        m.box("rim", *strap, bevel=0.9)
    for i in (0, 1584):
        m.box("shadow", *s.bounds(i + 612, i + 1374, i + 620, i + 628))
        m.box("blade", *s.bounds(i + 534))
    return m.fitting()


def junction():
    s, m = Source("2J"), Mesh()
    case = s.bounds(0, 130)
    case[1] += 0.55
    m.box("steel", *case, bevel=0.64)
    m.box("iron", *s.bounds(260, 281))
    for i in (302, 314):
        m.box("rim", *s.bounds(i), bevel=0.55)
    for i in (326, 338, 350, 362):
        m.box("blade", *s.bounds(i))
    for i in (374, 390):
        m.box("blade", *s.bounds(i, i + 8))
    return m.fitting()


def brace():
    s, m = Source("2L"), Mesh()
    case = s.bounds(0)
    case[1] += 1
    m.box("iron", *case)
    for i in (4, 230):
        m.box("blade", *s.bounds(i), bevel=0.7)
    for i in (14, 24):
        m.box("rim", *s.bounds(i))
    for i in (62, 111, 288, 337, 42, 268):
        m.box("steel", *s.bounds(i), bevel=0.48)
    return m.fitting()


def cowl():
    s, m = Source("2C"), Mesh()
    # Two octagonal rims around a recessed throat, extruded vertically.
    a, b = s.v[218].x - s.v[225].x, s.v[225].y - s.v[216].y
    for i, tint in [(217, "steel"), (192, "shadow"), (216, "blade")]:
        x, y, z, X, Y, Z = s.bounds(i, i + 142, i + 284, i + 426)
        rim = [(x + a, y), (X - a, y), (X, y + b), (X, Y - b),
               (X - a, Y), (x + a, Y), (x, Y - b), (x, y + b)]
        m.upright(tint, z, Z, rim)
    x, y, z, X, Y, _ = s.bounds(0, 32, 64, 96)
    m.box("iron", x + 0.4, y + 0.5, z - 0.15, X - 0.4, Y - 0.5, z + 0.16)
    rake = s.v[4].y - s.v[3].y
    for i in (0, 12, 64, 76):
        x, y, z, X, Y, Z = s.bounds(i, i + 32)
        m.prism("blade", x, X, [Vector((0, u, v)) for u, v in
            [(y, z - 0.04), (y + rake, Z), (Y - rake, Z), (Y, z - 0.04)]])
    return m.pack()


def compressor():
    s, m = Source("1J"), Mesh()
    v = s.v
    # Stop the floor at the rear of the skids. Keep the forward apron
    # and both sloping cheeks, including the second step on the outside.
    floor = s.bounds(13150)
    floor[1], floor[4] = v[1].y, v[56].y
    floor[0], floor[3] = s.bounds(13190)[0], s.bounds(32)[3]
    m.box("steel", *floor)
    # Close the rear below the casting and keep the mounting feet
    # visible underneath its curved nose.
    x, y, _, X, _, Z = s.bounds(88)
    m.box("iron", x, y, floor[5], X, floor[4] - 0.07, Z)
    for i in (224, 272, 608, 656):
        m.box("blade", *s.bounds(i))
        m.box("iron", *s.bounds(i + 192))
    for i in (0, 13158):
        x, _, _, X, Y, Z = s.bounds(i + 32)
        m.prism("blade", x, X, [v[1], v[2], v[0], Vector((0, Y, Z)), Vector((0, Y, v[1].z))])
        x, _, _, X, _, _ = s.bounds(i + 48)
        m.prism("steel", x, X, [v[j] for j in (49, 48, 50, 56, 57)])
    # A convex curved nose between the two flat inlet boxes. Sample
    # matching points on both halves, omitting the seam down the middle.
    for start, end, arc, tint in [(992, 1544, [1046, 1062, 1065, 1069], "steel"),
                                  (2096, 2268, [2099, 2120, 2117, 2112], "blade")]:
        x, _, z, X, Y, Z = s.bounds(start, end)
        right = [(v[i].x, v[i].y) for i in arc]
        left = [(x + X - u, t) for u, t in reversed(right)]
        m.upright(tint, z, Z, right + left + [(left[-1][0], Y), (right[0][0], Y)])
        for a, b in [(x, left[-1][0]), (right[0][0], X)]:
            m.box(tint, a, right[0][1], z, b, Y, Z)
    for i in (12872, 12999):
        x, y, _, X, _, _ = s.bounds(i)
        m.prism("blade", x, X, [v[j] for j in (12875, 12880, 12881, 12873, 12878, 12879)])
        m.box("shadow", x + 0.52, y - 0.09, v[12898].z, X - 0.52, y + 0.2, v[12897].z)
        m.box("iron", x + 0.4, v[999].y - 0.09, v[1318].z, X - 0.4, v[999].y + 0.2, v[1316].z)
    for i in (2252, 2424):
        m.box("rim", *s.bounds(i), bevel=0.28)
    for i in (5384, 5512, 5640):
        # Allow for the missing bevel and the chord of the octagon so
        # the hose ends still enter the sockets.
        x, y, z, X, Y, Z = s.bounds(i)
        center = Vector(((x + X) / 2, (y + Y) / 2))
        m.upright("steel", z, Z, [center.lerp(v[j].xy, 1.25) for j in range(i, i + 64, 8)])
    # Retain the two lines linking the three lid ports. Widen their
    # cross sections so the hoses survive the scale down to small roofs.
    for path in [(2440, 2568, 2680, 2760, 2840, 3000, 3080, 3160, 3400),
                 (4728, 4808, 4968, 5048, 5208, 5288, 5368)]:
        hose = []
        for i in path:
            center = sum(v[i:i + 16], Vector()) / 16
            hose.append(([center + (v[i + j] - center) * 2.8 for j in (12, 8, 4, 0)], "iron"))
        m.sweep(hose)
    return m.fitting()


def cooler():
    s, m = Source("2G"), Mesh()
    v = s.v
    # One closed return behind the four channels. The rails and pipe
    # bundles follow the rake, then turn across the top to the rear.
    floor = v[1041].z
    body = [Vector((0, v[878].y, floor)), v[877], v[871], Vector((0, v[873].y, floor))]
    rail = [v[i] for i in (2, 0, 3, 5)]
    x, _, _, X, _, _ = s.bounds(856, 927)
    m.prism("steel", x, X, body)
    for a, b, i, j in [(1054, 1078, 1150, 3358), (0, 24, 18898, 21106),
                        (72, 48, 24418, 22210), (1126, 1102, 6670, 4462)]:
        for edge in (a, b):
            x, _, _, X, _, _ = s.bounds(edge)
            m.prism("blade", x, X, rail)
        # Dark lining under each bank. Follow the actual centre spacing
        # and alternate pipe lengths, dropping the miniature clamps.
        inside, outside = s.bounds(a)[3], s.bounds(b)[0]
        m.prism("shadow", inside, outside, [Vector((0, t, h)) for t, h in
            [(56.2, 0.4), (66.6, 13.46), (89, 13.46), (89, 12.8), (57, 0.35)]])
        for k in (i, (i + j) // 2, j):
            x, y, _, X, Y, Z = s.bounds(k)
            m.prism("blade", x, X, [Vector((0, t, h)) for t, h in
                [(y - 0.53, 2.6), (v[0].y, Z + 0.3), (Y, Z + 0.3), (Y, Z - 0.6), (y + 0.55, 2.4)]])
    for i in (998, 1010):
        x, _, _, X, _, _ = s.bounds(i)
        m.prism("steel", x, X, [v[j] for j in (999, 1008, 1005, 998, 1001)])
    x, _, _, X, _, _ = s.bounds(1038, 1046)
    m.prism("blade", x, X, [v[j] - Vector((0, 1.3, 0)) for j in (1041, 1038, 1039, 1040)])
    m.box("steel", *s.bounds(1022, 1030))
    m.box("blade", *s.bounds(14642, 14654))
    return m.fitting()


def aerial(s):
    # The two rooftop masts on Cube.082 are the same casting at different
    # scales. Keep the larger one's raked foot, two stages and four struts.
    v, m = s.v, Mesh()
    x, y, z, _, Y, _ = s.bounds(32590)
    m.prism("steel", v[32590].y, v[32594].y,
            [Vector((0, v[i].z, v[i].x)) for i in (32639, 32598, 32599, 32591, 32638)])
    for p in m.verts:
        p.x, p.y, p.z = p.z, p.x, p.y
    m.box("iron", x, v[32592].y, z, v[32602].x, v[32596].y, v[32646].z)
    m.box("blade", v[32603].x, y, v[32650].z, v[32602].x, Y, v[32599].z)
    m.box("rim", *s.bounds(32602))
    m.box("steel", *s.bounds(32614))
    x, y, z, X, Y, Z = s.bounds(32622)
    m.box("iron", x, y, z, X, Y, v[32626].z)
    # A minimum thickness keeps the whip and panels legible at flight distance.
    m.box("steel", x + 0.003, y + 0.003, v[32626].z, X - 0.003, Y - 0.003, Z)
    for i in (32534, 32562):
        x, y, z, X, Y, Z = s.bounds(i)
        m.box("blade", x, y - 0.006, z, X, Y + 0.006, Z, bevel=0.009)
        for j in (12, 20):
            m.box("iron", *s.bounds(i + j))
    return m.fitting()


def switchgear(s):
    # Inset hatch between two sloping rails, on a ribbed lower case.
    v, m = s.v, Mesh()
    m.box("steel", *s.bounds(31658))
    m.box("blade", *s.bounds(31666))
    for i in (31682, 31690, 31698):
        m.box("blade", *s.bounds(i))
    rail = [v[i] for i in (31462, 31463, 31455, 31466, 31467)]
    m.prism("iron", v[31458].x, v[31454].x, rail)
    for a, b in [(31458, 31546), (31547, 31454)]:
        m.prism("rim", v[a].x, v[b].x,
                [p + Vector((0, -0.012, 0.02)) for p in rail])
    m.prism("blade", v[31546].x + 0.027, v[31547].x - 0.027,
            [p + Vector((0, -0.006, 0.01)) for p in rail])
    m.prism("steel", v[31457].x - 0.01, v[31454].x + 0.08, [v[i] for i in (31495, 31497, 31496, 31494)])
    m.prism("steel", v[31488].x, v[31458].x + 0.01, [v[i] for i in (31495, 31497, 31496, 31494)])
    return m.fitting()


def rack(s):
    v, m = s.v, Mesh()
    # Fuse the two drawers behind the door reveals.
    def box(tint, a, b):
        m.box(tint, *v[a], *v[b])
    box("iron", 32830, 32837)
    m.box("steel", v[32839].x, v[32839].y, v[32837].z, v[32845].x, v[32845].y, v[32847].z)
    box("iron", 32847, 32857)
    box("blade", 32851, 32861)
    for low, high in [(32838, 32862), (32862, 32866)]:
        m.box("blade", v[32839].x, v[32830].y, v[low].z, v[32922].x, v[32839].y, v[high].z - 0.01)
    return m.fitting()


def trunk():
    # 2A. The diagonal ducts run in pairs inside two raised side rails.
    # Straighten the slight yaw of the source by sharing one elevation.
    s, m = Source("2A"), Mesh()
    v = s.v
    left, right = v[513].x, v[481].x
    joint = (left + right) / 2
    rail = v[481].x - v[480].x
    for x in (left, right - rail):
        m.prism("blade", x, x + rail, [v[i] for i in (481, 487, 490, 488, 484)])
    for x, X in [(left + rail, joint - 0.2), (joint + 0.2, right - rail)]:
        m.prism("steel", x, X, [v[i] for i in (75, 78, 80, 79, 72)])
        m.box("iron", x + 0.28, v[472].y, v[478].z, X - 0.28, v[77].y, v[77].z)
        m.box("rim", x + 0.42, v[487].y, v[478].z + 0.4, X - 0.42, v[75].y, v[487].z)
        m.box("iron", x + 0.22, v[630].y, v[630].z - 0.5, X - 0.22, v[633].y, v[633].z, bevel=0.45)
    m.prism("shadow", joint - 0.2, joint + 0.2, [v[i] for i in (100, 96, 128, 133, 65, 71)])
    for x, side in [(left, -1), (right, 1)]:
        a, y, z, b, Y, Z = s.bounds(536)
        end = x + side * (b - a)
        m.box("steel", min(x, end), y, z, max(x, end), Y, Z)
    return m.fitting()


def regulator():
    # 1H. Keep the raised centre plate, side rails and recessed latch.
    s, m = Source("1H"), Mesh()
    v = s.v
    m.prism("steel", v[8].x, v[10].x, [v[i] for i in (13, 12, 18, 16, 9)])
    for i in (52, 100, 214):
        x, _, _, X, _, _ = s.bounds(i)
        m.prism("blade", x, X, [v[j] for j in (70, 71, 62, 64, 68, 60)])
    # Separate the latch from the case just enough to survive quantisation.
    m.box("shadow", v[172].x, v[62].y - 0.14, v[147].z, v[149].x, v[55].y, v[143].z)
    m.box("steel", v[172].x + 0.3, v[62].y - 0.35, v[138].z, v[149].x - 0.3, v[55].y, v[136].z)
    m.prism("steel", v[190].x, v[186].x, [v[i] + Vector((0, -0.18, 0)) for i in (186, 187, 195, 194)])
    m.prism("rim", v[192].x, v[188].x, [v[i] + Vector((0, -0.33, 0)) for i in (196, 197, 195, 194)])
    return m.fitting()


def vessel():
    # 2M. The return is flat for a pipe connection. Follow the cut
    # corners of the nose through both collars and their raised bands.
    s, m = Source("2M"), Mesh()
    v = s.v
    shell = [v[i].xy for i in (492, 92, 93, 103, 104, 498)]
    rim = [v[i].xy for i in (496, 96, 98, 99, 100, 500)]
    m.upright("steel", v[351].z, v[94].z, shell)
    for a, b, i in [(353, 351, 422), (94, 96, 165)]:
        m.upright("blade", v[a].z, v[b].z, rim)
        x, y, z, X, Y, Z = s.bounds(i)
        m.upright("iron", z, Z, [(x, v[496].y - 0.24), (x, Y), (v[185].x, y), (v[181].x, y), (X, Y), (X, v[496].y - 0.24)])
    x, y, z, X, Y, Z = s.bounds(215)
    m.box("iron", x, y, z, X, Y, Z)
    m.box("shadow", x + 0.28, y - 0.12, z + 0.35, X - 0.28, y + 0.1, Z - 0.35)
    for i in (0, 48, 318):
        t = v[i].z
        m.box("blade", v[0].x, y - 0.16, t, v[1].x, Y + 0.12, t + v[2].z - v[0].z)
    return m.fitting()


def power_pack():
    # 1D. A shallow power module with a bank of five contacts under
    # one transverse clamp. Drop the tiny rings on the connector pins.
    s, m = Source("1D"), Mesh()
    v = s.v
    x, _, z, X, _, _ = s.bounds(0, 1978)
    m.box("iron", v[28].x, v[12].y, z, v[1971].x, v[39].y, v[0].z)
    for a, b in [(x, v[28].x), (v[1971].x, X)]:
        m.prism("blade", a, b, [v[i] for i in (12, 3, 2, 1, 10)])
    m.box("steel", v[28].x, v[39].y, z, v[1971].x, v[10].y, v[1].z)
    for i in (130, 359, 525, 1242, 1471):
        a, y, _, b, _, top = s.bounds(i)
        m.box("steel", a, y, v[0].z, b, v[39].y, top, bevel=1.18)
    m.box("blade", *s.bounds(21))
    m.box("rim", *s.bounds(668), bevel=0.34)
    return m.fitting()


def hatch():
    # 1I. Follow the pitched access panel between runners. Carry the
    # rear latches on the horizontal portion of the hinge casting.
    s, m = Source("1I"), Mesh()
    v = s.v
    x, _, _, X, back, _ = s.bounds(740)
    def outline(front, knee, top, height, end):
        return [Vector((0, y, z)) for y, z in
                [(front, 0), (front, knee), (top, height), (end, height), (end, 0)]]
    m.prism("steel", x, X, outline(v[12].y, v[12].z, v[740].y, v[741].z, back))
    for i in (24, 268):
        a, y, _, b, _, h = s.bounds(i)
        m.prism("blade", a, b, outline(y, v[26].z, v[24].y, h, v[20].y))
    m.box("iron", *s.bounds(1334))
    for i in (1374, 1472):
        m.box("rim", *s.bounds(i), bevel=0.35)
    # A raised panel inset from the two side rails.
    slope = v[24] - v[26]
    for low, high in [(0.08, 0.22), (0.27, 0.78), (0.83, 0.94)]:
        a, b = v[26] + low * slope, v[26] + high * slope
        down = Vector((0, 0, 1.6))
        m.prism("blade", v[1335].x, v[1334].x, [a, b, b - down, a - down])
    return m.fitting()


def terminal():
    # 2N. One electrical pillar, including the two narrow edge guards
    # and the projecting weather hood over its service face.
    s, m = Source("2N"), Mesh()
    v = s.v
    m.box("steel", v[164].x, v[22].y, v[22].z, v[142].x, v[24].y - 0.1, v[23].z)
    for i in (142, 164):
        x, _, _, X, _, _ = s.bounds(i)
        m.box("blade", x, v[142].y, v[142].z, X, v[144].y - 0.06, v[156].z)
        m.prism("blade", x, X, [v[j] for j in (143, 146, 159, 158, 148, 145)])
    m.prism("iron", v[164].x, v[142].x, [v[j] for j in (23, 26, 28, 29, 25)])
    m.box("steel", *s.bounds(70, 106), bevel=0.21)
    m.box("blade", *s.bounds(82, 118))
    m.box("iron", *s.bounds(90, 126))

    # Seat a 1G3 cartridge between the pillar guards, below the hood.
    # Fit the casting uniformly and bury just the back in the column.
    insert = filter_mesh()
    lo, hi = [Vector(tuple(f(axis) for axis in zip(*insert.verts))) for f in (min, max)]
    centre = (lo + hi) / 2
    scale = min((v[142].x - v[164].x - 0.55) / (hi.x - lo.x), (v[23].z - v[22].z - 1.4) / (hi.z - lo.z))
    start = len(m.verts)
    seat = Vector(((v[142].x + v[164].x) / 2, v[22].y + 0.12, (v[22].z + v[23].z) / 2))
    centre.y = hi.y
    m.verts.extend(seat + (p - centre) * scale for p in insert.verts)
    for tint, faces in insert.faces.items():
        for face in faces:
            m.face(tint, *(start + i for i in face))
    return m.fitting()


def feeder():
    # 2B. A long narrow duct rising into the cabinet behind it.
    s, m = Source("2B"), Mesh()
    v = s.v
    x, _, _, X, _, _ = s.bounds(359, 420)
    rail = v[374].x - v[385].x
    for a in (x, X - rail):
        m.prism("blade", a, a + rail, [v[j] for j in (374, 373, 368, 367)] + [Vector((0, v[367].y, v[374].z))])
    m.prism("steel", x + rail, X - rail, [v[j] for j in (49, 48, 43, 42)] + [Vector((0, v[42].y, v[49].z))])
    m.box("iron", x + rail, v[483].y, v[484].z, X - rail, v[367].y, v[367].z + 0.2, bevel=0.8)
    return m.fitting()


roof = Source("Cube.082", prefix="")
parts = dict(grille=grille(), duct=duct(), pipe=pipe(), tube=pipe(straight=True), saddle=duct(banded=False),
             shutter=shutter(), filter=filter_mesh().fitting(), exchanger=exchanger(), junction=junction(), brace=brace(), cowl=cowl(),
             compressor=compressor(), cooler=cooler(), aerial=aerial(roof), switchgear=switchgear(roof), rack=rack(roof),
             trunk=trunk(), regulator=regulator(), vessel=vessel(), powerPack=power_pack(),
             hatch=hatch(), terminal=terminal(), feeder=feeder(),
             grate=grate(), valve=valve(), cartridges=cartridges(), offsetPipe=offset_pipe())
OUT.write_text(json.dumps(parts, separators=(",", ":")) + "\n")
