"""
Meshes to splats, so an ordinary Blender scene can be painted too: points
scattered over a mesh's faces, each a flat disc lying in its face, coloured
by the face's material (its base colour or the image feeding it) and shaded
by one light direction.
"""
import math

import numpy as np

from .loaders import SplatData
from .splats import _to_srgb


def _image_pixels(image, cache):
    hit = cache.get(image.name)
    if hit is None:
        w, h = image.size
        if w < 1 or h < 1:
            hit = False
        else:
            px = np.empty(w * h * 4, dtype=np.float32)
            image.pixels.foreach_get(px)
            px = px.reshape(h, w, 4)
            # Byte images hold display values; the rest of this works in scene linear.
            if not image.is_float and image.colorspace_settings.name == 'sRGB':
                px = px.copy()
                c = px[..., :3]
                px[..., :3] = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
            hit = px
        cache[image.name] = hit
    return hit if hit is not False else None


def _material_color(material, cache):
    """A material's base colour (linear RGBA), and the image feeding it if there is one."""
    if material is None:
        return (0.8, 0.8, 0.8, 1.0), None
    color = tuple(material.diffuse_color)
    image = None
    tree = material.node_tree if getattr(material, 'node_tree', None) else None
    if tree is not None:
        for node in tree.nodes:
            if node.type != 'BSDF_PRINCIPLED':
                continue
            base = node.inputs.get('Base Color')
            if base is None:
                continue
            alpha = node.inputs.get('Alpha')
            a = alpha.default_value if alpha is not None and not alpha.is_linked else 1.0
            color = (*base.default_value[:3], a)
            if base.is_linked:
                source = base.links[0].from_node
                if source.type == 'TEX_IMAGE' and source.image is not None:
                    image = _image_pixels(source.image, cache)
            break
    return color, image


def from_mesh(mesh, materials, count, size=1.0, thickness=0.08, stretch=1.0, shade=0.6, light=(0.35, -0.45, 0.82),
              normal_matrix=None, seed=0):
    """
    `count` splats over a mesh (object space). `size` scales each disc against
    the points' spacing, `thickness` is its depth against its width, `stretch`
    how much longer than wide discs get (at random, so strokes have a
    direction), and `shade` how much the light direction (world space, toward
    the light) darkens faces turned away from it.
    """
    mesh.calc_loop_triangles()
    tris = mesh.loop_triangles
    nt = len(tris)
    if nt == 0 or count < 1:
        return SplatData(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 4)), np.zeros((0, 4)))
    verts = np.empty(len(mesh.vertices) * 3, dtype=np.float32)
    mesh.vertices.foreach_get('co', verts)
    verts = verts.reshape(-1, 3).astype(np.float64)
    tri_verts = np.empty(nt * 3, dtype=np.int32)
    tris.foreach_get('vertices', tri_verts)
    tri_verts = tri_verts.reshape(nt, 3)
    tri_loops = np.empty(nt * 3, dtype=np.int32)
    tris.foreach_get('loops', tri_loops)
    tri_loops = tri_loops.reshape(nt, 3)
    tri_mat = np.empty(nt, dtype=np.int32)
    tris.foreach_get('material_index', tri_mat)

    a, b, c = verts[tri_verts[:, 0]], verts[tri_verts[:, 1]], verts[tri_verts[:, 2]]
    cross = np.cross(b - a, c - a)
    area = 0.5 * np.linalg.norm(cross, axis=1)
    total = float(area.sum())
    if total <= 0:
        return SplatData(np.zeros((0, 3)), np.zeros((0, 3)), np.zeros((0, 4)), np.zeros((0, 4)))
    rng = np.random.default_rng(seed)
    pick = rng.choice(nt, size=count, p=area / total)
    u, v = rng.random(count), rng.random(count)
    flip = u + v > 1
    u, v = np.where(flip, 1 - u, u), np.where(flip, 1 - v, v)
    w = 1 - u - v
    positions = a[pick] * w[:, None] + b[pick] * u[:, None] + c[pick] * v[:, None]
    normal = cross[pick] / np.maximum(np.linalg.norm(cross[pick], axis=1, keepdims=True), 1e-20)

    # Each disc's long axis: any direction in its face.
    helper = np.where(np.abs(normal[:, 2:3]) < 0.9, np.array([[0.0, 0.0, 1.0]]), np.array([[1.0, 0.0, 0.0]]))
    t0 = np.cross(helper, normal)
    t0 /= np.linalg.norm(t0, axis=1, keepdims=True)
    b0 = np.cross(normal, t0)
    angle = rng.random(count) * 2 * math.pi
    tangent = t0 * np.cos(angle)[:, None] + b0 * np.sin(angle)[:, None]
    bitangent = np.cross(normal, tangent)

    spacing = math.sqrt(total / count)
    radius = spacing * 0.75 * size * (0.8 + 0.4 * rng.random(count))
    longer = 1 + stretch * rng.random(count) ** 2
    scales = np.stack([radius * longer, radius, radius * thickness], axis=1)

    # The rotation taking x, y, z to tangent, bitangent, normal, as a quaternion (w, x, y, z).
    m = np.stack([tangent, bitangent, normal], axis=2)
    trace = m[:, 0, 0] + m[:, 1, 1] + m[:, 2, 2]
    q = np.empty((count, 4))
    q[:, 0] = np.sqrt(np.maximum(0, 1 + trace)) / 2
    q[:, 1] = np.copysign(np.sqrt(np.maximum(0, 1 + m[:, 0, 0] - m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 2, 1] - m[:, 1, 2])
    q[:, 2] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] + m[:, 1, 1] - m[:, 2, 2])) / 2, m[:, 0, 2] - m[:, 2, 0])
    q[:, 3] = np.copysign(np.sqrt(np.maximum(0, 1 - m[:, 0, 0] - m[:, 1, 1] + m[:, 2, 2])) / 2, m[:, 1, 0] - m[:, 0, 1])
    q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-20)

    # Colour: each face's material, an image through the UVs, or the colour attribute if the mesh has one.
    rgba = np.empty((count, 4))
    rgba[:] = (0.8, 0.8, 0.8, 1.0)
    cache = {}
    uv = None
    if mesh.uv_layers.active is not None:
        flat = np.empty(len(mesh.loops) * 2, dtype=np.float32)
        mesh.uv_layers.active.data.foreach_get('uv', flat)
        flat = flat.reshape(-1, 2)
        l = tri_loops[pick]
        uv = flat[l[:, 0]] * w[:, None] + flat[l[:, 1]] * u[:, None] + flat[l[:, 2]] * v[:, None]
    mats = tri_mat[pick]
    for index in np.unique(mats):
        material = materials[index] if 0 <= index < len(materials) else None
        color, image = _material_color(material, cache)
        at = mats == index
        rgba[at] = color
        if image is not None and uv is not None:
            h, wd = image.shape[:2]
            x = np.clip((np.mod(uv[at, 0], 1) * wd).astype(np.int64), 0, wd - 1)
            y = np.clip((np.mod(uv[at, 1], 1) * h).astype(np.int64), 0, h - 1)
            rgba[at] = image[y, x]
    attribute = mesh.color_attributes.active_color
    if attribute is not None and len(attribute.data):
        flat = np.empty(len(attribute.data) * 4, dtype=np.float32)
        attribute.data.foreach_get('color', flat)
        flat = flat.reshape(-1, 4)
        index = tri_loops[pick] if attribute.domain == 'CORNER' else tri_verts[pick]
        rgba = flat[index[:, 0]] * w[:, None] + flat[index[:, 1]] * u[:, None] + flat[index[:, 2]] * v[:, None]

    if shade > 0:
        n = normal if normal_matrix is None else normal @ np.asarray(normal_matrix, dtype=np.float64).T
        n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-20)
        d = np.asarray(light, dtype=np.float64)
        d = d / max(float(np.linalg.norm(d)), 1e-20)
        lit = (0.5 + 0.5 * (n @ d)) ** 2  # wrapped, so the far side isn't flat black
        rgba[:, :3] *= 1 - shade * (1 - lit[:, None])
    colors = np.empty((count, 4))
    colors[:, :3] = _to_srgb(np.clip(rgba[:, :3], 0, 1)) * 255
    colors[:, 3] = np.clip(rgba[:, 3], 0, 1) * 255
    return SplatData(positions, scales, q, np.clip(np.round(colors), 0, 255))
