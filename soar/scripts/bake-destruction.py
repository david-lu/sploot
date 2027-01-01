"""Bake Soar's exposed sections with Destruction Tools 3 in a clean Blender session.

blender -b --factory-startup --disable-autoexec --python-exit-code 1 \
    -P scripts/bake-destruction.py -- /path/to/destruction_tools
"""
import json
from pathlib import Path
import random
import sys
from types import SimpleNamespace

import bmesh
import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.geometry import intersect_ray_tri

sys.dont_write_bytecode = True
source = Path(sys.argv[sys.argv.index("--") + 1]).resolve()
if not (source / "ruins" / "structure.py").is_file():
    raise SystemExit("Pass the Destruction Tools package directory after --")
sys.path.insert(0, str(source.parent))
from destruction_tools.ruins import structure
from destruction_tools.ruins.plan import Room
from destruction_tools.edge_damage import chains
from destruction_tools.crack.core import crack_cutter_geometry
from destruction_tools.debris.flow import _default_sources
from destruction_tools.damage.core import add_cutter_noise_geometry_nodes

OUT = Path(__file__).resolve().parents[1] / "src" / "destruction.json"
WIDTH, DEPTH = 8.4, 3.4
TRIANGLES = 560
LEVELS = [0, .25, .5, .75, 1]
ROCKS = sorted(_default_sources().objects, key=lambda obj: obj.name)


def subtract(mesh, cutter):
    """Cut the actual swept mesh. Weld the collapsed rings at the tips first."""
    tool = bpy.data.meshes.new("Cutter")
    tool.from_pydata(cutter[0], [], cutter[1])
    bm = bmesh.new()
    bm.from_mesh(tool)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=.0001)
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    bm.to_mesh(tool)
    bm.free()
    target = bpy.data.objects.new("Wall", mesh)
    blade = bpy.data.objects.new("Cutter", tool)
    for obj in (target, blade):
        bpy.context.scene.collection.objects.link(obj)
    mod = target.modifiers.new("Fracture", "BOOLEAN")
    mod.operation = 'DIFFERENCE'
    mod.solver = 'MANIFOLD'
    mod.object = blade
    graph = bpy.context.evaluated_depsgraph_get()
    result = bpy.data.meshes.new_from_object(target.evaluated_get(graph))
    for obj in (target, blade):
        bpy.data.objects.remove(obj, do_unlink=True)
    for old in (mesh, tool):
        bpy.data.meshes.remove(old)
    return result


def knock_out(mesh, index, centre, radii, lean):
    """A displaced piece and the hole it left have the same fracture planes."""
    rock = ROCKS[index % len(ROCKS)].data
    axes = list(zip(*(v.co for v in rock.vertices)))
    low = Vector(map(min, axes))
    span = Vector(map(max, axes)) - low
    def point(v):
        x, y, z = [radii[i] * (2 * (v[i] - low[i]) / span[i] - 1) for i in range(3)]
        return Vector(centre) + Vector((x + lean * z, y, z))
    return subtract(mesh, ([point(v.co) for v in rock.vertices],
                           [tuple(f.vertices) for f in rock.polygons]))


def supported(bm):
    # A second pass after the Booleans. A lintel left high and dry by the
    # last cut shouldn't float, even if the original wall was connected.
    queue = [v for v in bm.verts if v.co.z < -.25]
    seen = set(queue)
    for v in queue:
        for edge in v.link_edges:
            other = edge.other_vert(v)
            if other not in seen:
                queue.append(other)
                seen.add(other)
    bmesh.ops.delete(bm, geom=[v for v in bm.verts if v not in seen], context='VERTS')


def bay(seed, level, variant):
    # A two-storey concrete bay viewed from the breach. X spans the wall,
    # +Y faces out of the building, and the rear of each slab keys into it.
    settings = SimpleNamespace(floors=2, wall_height=3.49, slab_thickness=.51,
                               wall_thickness=.42, ruin_level=level, damage_seed=seed,
                               show_slabs=True, use_stairs=False, roof="FLAT", parapet_height=0)
    room = Room("bay", .21, .13, WIDTH-.21, DEPTH-.21)
    plan = SimpleNamespace(rooms=[room], porch=None, corridor=None, openings=[])
    face = 2.62
    lines = [("H", face, [(0, WIDTH)]), ("V", .21, [(.04, face)])]
    if variant % 2 == 0:
        lines.append(("V", WIDTH-.21, [(.64, face)]))
    for a, b, bottom, top in [
        [(1.3, 3.3, 0, 2.82), (4.2, 7.4, .92, 2.82)],
        [(1.7, 6.8, .56, 2.62)],
        [(1.5, 4.95, 1.06, 2.95), (5.7, 7.5, 0, 2.7)],
        [(1.3, 3.7, .64, 2.75), (4.25, 6.4, .64, 2.75)],
    ][variant]:
        plan.openings.append(dict(kind="opening", orient="H", coord=face,
                                  min=a, max=b, bottom=bottom, top=top))
    # Use one crest over both floors, lintel failures, and the add-on's
    # grounded cell flood fill. No roof over the open upper storey.
    model, roof, _ = structure.build_model(plan, lines, settings)
    model.cut((-1, -1, roof-.51), (WIDTH+1, DEPTH+1, roof+1))
    if level >= .5:
        model.cut((WIDTH * (.94 - level * .59), 1.1, 3.49), (WIDTH+1, DEPTH+1, 4))
    model.require_support()
    mesh = model.to_mesh("Bay")
    if level > 0:
        # The tool's displaced, tapered tube takes intermittent bites out
        # of the lip. The separate V cutter opens up the remaining pier.
        settings = dict(radius=.1+.25*level, radius_variation=.35, offset=0,
                        step=.4, sides=6, taper=.54, noises=[(.64, 1.4), (.35, .31)],
                        seed=seed, run_length=3.1, run_variation=.6,
                        gap_length=1.12, gap_variation=.8)
        path = [Vector((x, DEPTH, 0)) for x in (0, WIDTH)]
        mesh = subtract(mesh, chains.cutter_geometry([path], [], settings, random.Random(seed)))
        points = [Vector((x, face+.21, z)) for x, z in
                  [(.54, .16), (.88, .79), (.68, 1.4), (1.16, 1.97), (.91, 2.49), (1.52, 3.13)]]
        mesh = subtract(mesh, crack_cutter_geometry(points, Vector((0, 1, 0)),
                        .115+.21*level, .29, seed=seed, taper=.93, displacement=.021))
        # Punch through lintels, the slab in front and part of the storey
        # below. Alternate the impact side and leave the far pier standing.
        x = [3.68, 6.8, 4.96, 3.92][variant]
        mesh = knock_out(mesh, variant, (x, 2.79, 3.65),
                         (level * 4.3, 1.98 * level, level * 3.65), .49 if variant % 2 else -.41)
        if level >= .5:
            mesh = knock_out(mesh, variant + 3, (WIDTH - x, 3.17, .23),
                             (level * 2.95, 1.75 * level, level * 1.83), -.71)
    return mesh


def solid(bm):
    """A fold can pass both the closed-edge and signed-volume checks."""
    bm.normal_update()
    if not bm.faces or not all(v.is_manifold for v in bm.verts):
        return False
    if not all(e.is_contiguous for e in bm.edges) or bm.calc_volume(signed=True) <= 0:
        return False
    if any(len(f.verts) != 3 or f.calc_area() <= .00001 for f in bm.faces):
        return False
    bm.faces.ensure_lookup_table()
    tree = BVHTree.FromBMesh(bm)
    for i, j in tree.overlap(tree):
        if i == j:
            continue
        face, other = bm.faces[i], bm.faces[j]
        common = set(face.verts).intersection(other.verts)
        if not common:
            return False
        if len(common) == 1:
            # Even neighbours at a common corner can fold through each
            # other. Test the opposite edge in each direction.
            a, b, c = (v.co for v in face.verts)
            p, q = (v.co for v in other.verts if v not in common)
            if (p-a).dot(face.normal) * (q-a).dot(face.normal) < 0 and \
                    intersect_ray_tri(a, b, c, q-p, p) is not None:
                return False
    return True


def simplify(mesh, bm, budget):
    if len(bm.faces) <= budget:
        return bm.copy()
    obj = bpy.data.objects.new("Simplify", mesh)
    bpy.context.scene.collection.objects.link(obj)
    mod = obj.modifiers.new("Budget", "DECIMATE")
    mod.ratio = budget / len(bm.faces)
    mod.use_collapse_triangulate = True
    graph = bpy.context.evaluated_depsgraph_get()
    result = bmesh.new()
    result.from_mesh(obj.evaluated_get(graph).data)
    bpy.data.objects.remove(obj, do_unlink=True)
    return result


def pack(mesh, wall=False, chip_seed=None):
    """Millimetre coordinates and indexed triangles. Check the quantized result."""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.remove_doubles(bm, verts=list(bm.verts), dist=.003)
    if wall:
        supported(bm)
    bmesh.ops.dissolve_limit(bm, angle_limit=.001, verts=list(bm.verts), edges=list(bm.edges))
    if chip_seed is not None:
        # Clip a different set of corners on each of the add-on's rough
        # stones. Retain a few sharp tips and the broad fracture planes.
        rng = random.Random(chip_seed)
        corners = rng.sample(list(bm.verts), 8)
        bmesh.ops.bevel(bm, geom=corners, affect='VERTICES', segments=1,
                        offset_type='PERCENT', offset=rng.uniform(15, 28),
                        clamp_overlap=True)
    bmesh.ops.triangulate(bm, faces=list(bm.faces))
    bmesh.ops.recalc_face_normals(bm, faces=list(bm.faces))
    # Measure the material removed before render simplification.
    volume = bm.calc_volume(signed=True)
    bm.to_mesh(mesh)
    # Start every retry from the original cut. A different collapse
    # count can remove a folded lip without increasing the game budget.
    for budget in range(min(TRIANGLES, len(bm.faces)), 79 if wall else 3, -4):
        candidate = simplify(mesh, bm, budget)
        for v in candidate.verts:
            v.co = Vector([round(x*1000)/1000 for x in v.co])
        if solid(candidate):
            bm.free()
            bm = candidate
            break
        candidate.free()
    else:
        raise ValueError(f"No solid simplification for {mesh.name}")
    bm.verts.index_update()
    packed = dict(p=[round(x*1000) for v in bm.verts for x in v.co],
                  t=[v.index for f in bm.faces for v in f.verts])
    bm.free()
    assert volume > 0
    return packed, volume


data = dict(levels=LEVELS, width=WIDTH, depth=DEPTH, bays=[], rocks=[], chipped=[])
for variant, seed in enumerate([11, 26, 91, 123]):
    stages = []
    for level in LEVELS:
        mesh = bay(seed, level, variant)
        shape, volume = pack(mesh, wall=True)
        if level == 0:
            intact = volume
        shape["lost"] = round(intact - volume, 2)
        print(variant, level, len(shape["t"])//3, shape["lost"], flush=True)
        stages.append(shape)
        bpy.data.meshes.remove(mesh)
    data["bays"].append(stages)
for i, rock in enumerate(ROCKS):
    data["rocks"].append(pack(rock.data)[0])
    data["chipped"].append(pack(rock.data, chip_seed=31+i)[0])
OUT.write_text(json.dumps(data, separators=(",", ":"))+"\n")
print("Wrote", OUT, OUT.stat().st_size, "bytes")


# Evaluate the add-on's 4D Noise Texture on a unit sphere. The game
# varies the strength on the sampled normals without needing Blender.
def stamp(seed):
    bpy.ops.mesh.primitive_uv_sphere_add(segments=8, ring_count=4, radius=1)
    obj = bpy.context.object
    mod = add_cutter_noise_geometry_nodes(bpy.context, obj, .94, .67, 1.45, seed)
    target = obj.evaluated_get(bpy.context.evaluated_depsgraph_get())
    samples = []
    for v, q in zip(obj.data.vertices, target.data.vertices, strict=True):
        n = v.co.normalized()
        # Top and bottom are supplied by the editor's two height planes.
        if abs(n.z) > .99:
            continue
        offset = (q.co - v.co).dot(n)
        samples.append([round(x, 5) for x in (n.x, n.z, -n.y, offset)])
    group = mod.node_group
    bpy.data.objects.remove(obj, do_unlink=True)
    bpy.data.node_groups.remove(group)
    return samples


samples = [stamp(seed) for seed in range(8)]
assert all(len(s) == 24 and any(abs(p[3]) > .05 for p in s) for s in samples)
OUT.with_name("impactSamples.json").write_text(json.dumps(samples, separators=(",", ":"))+"\n")
