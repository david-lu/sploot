"""
Splats in Blender: a point cloud object (a mesh of loose vertices where
point clouds can't be made) whose points carry each splat's scale, rotation,
colour and opacity as attributes, so they're saved in the .blend and follow
the object's transform; and the scene's splat objects gathered into world
space for the painter.
"""
import math

import bpy
import numpy as np

from . import brush as brushes
from .loaders import SplatData

ATTR_SCALE = 'sploot_scale'        # per-axis standard deviation, object space
ATTR_ROTATION = 'sploot_rotation'  # unit quaternion (w, x, y, z)
ATTR_COLOR = 'color'               # scene linear, alpha is the opacity

UP_AXES = {
    # A file's up axis to Blender's +Z: a rotation of the object about X (degrees).
    'NEG_Y': -90.0,  # 3DGS captures: right, down, forward
    'Y': 90.0,
    'Z': 0.0,
}


def _to_linear(c):
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def _to_srgb(c):
    c = np.clip(c, 0, 1)
    return np.where(c <= 0.0031308, c * 12.92, 1.055 * c ** (1 / 2.4) - 0.055)


def is_splats(ob):
    data = getattr(ob, 'data', None)
    return ob is not None and ob.type in {'POINTCLOUD', 'MESH'} and data is not None and ATTR_SCALE in data.attributes


def _attribute(data, name, kind):
    a = data.attributes.get(name)
    if a is not None and (a.data_type != kind or a.domain != 'POINT'):
        data.attributes.remove(a)
        a = None
    return a or data.attributes.new(name, kind, 'POINT')


def write(data_block, splats):
    """A SplatData into a point cloud's or a mesh's point attributes."""
    n = splats.count
    if isinstance(data_block, bpy.types.Mesh):
        data_block.clear_geometry()
        data_block.vertices.add(n)
    else:
        data_block.resize(n)
    if not n:
        _attribute(data_block, ATTR_SCALE, 'FLOAT_VECTOR')
        return
    data_block.attributes['position'].data.foreach_set('vector', splats.positions.ravel())
    _attribute(data_block, ATTR_SCALE, 'FLOAT_VECTOR').data.foreach_set('vector', splats.scales.ravel())
    _attribute(data_block, ATTR_ROTATION, 'QUATERNION').data.foreach_set('value', splats.rotations.ravel())
    rgba = splats.colors.astype(np.float32) / 255
    rgba[:, :3] = _to_linear(rgba[:, :3])
    _attribute(data_block, ATTR_COLOR, 'FLOAT_COLOR').data.foreach_set('color', rgba.ravel())
    if not isinstance(data_block, bpy.types.Mesh):
        # What Blender's own viewport and renderers show: a ball about the splat's size.
        radius = np.cbrt(np.prod(splats.scales, axis=1)).astype(np.float32)
        _attribute(data_block, 'radius', 'FLOAT').data.foreach_set('value', radius)
    data_block.update_tag()


def read(data_block):
    """A point cloud's or a mesh's splats back as a SplatData (None if it has none)."""
    attrs = data_block.attributes
    if ATTR_SCALE not in attrs or 'position' not in attrs:
        return None
    n = len(attrs['position'].data)
    positions = np.empty(n * 3, dtype=np.float32)
    attrs['position'].data.foreach_get('vector', positions)
    scales = np.empty(n * 3, dtype=np.float32)
    attrs[ATTR_SCALE].data.foreach_get('vector', scales)
    rotations = np.zeros((n, 4), dtype=np.float32)
    rotations[:, 0] = 1
    a = attrs.get(ATTR_ROTATION)
    if a is not None and a.data_type == 'QUATERNION' and len(a.data) == n:
        flat = np.empty(n * 4, dtype=np.float32)
        a.data.foreach_get('value', flat)
        rotations = flat.reshape(n, 4)
    colors = np.full((n, 4), 255, dtype=np.uint8)
    a = attrs.get(ATTR_COLOR)
    if a is not None and a.data_type in {'FLOAT_COLOR', 'BYTE_COLOR'} and len(a.data) == n:
        flat = np.empty(n * 4, dtype=np.float32)
        a.data.foreach_get('color', flat)
        rgba = flat.reshape(n, 4)
        rgba[:, :3] = _to_srgb(rgba[:, :3])
        colors = np.clip(np.round(rgba * 255), 0, 255).astype(np.uint8)
    return SplatData(positions.reshape(n, 3), scales.reshape(n, 3), rotations, colors)


def create_object(context, name, splats, up='NEG_Y', collection=None):
    """A new splat object in the scene, turned so the file's up axis is Blender's."""
    try:
        data_block = bpy.data.pointclouds.new(name)
        data_block.resize(0)
    except (AttributeError, RuntimeError, TypeError):
        data_block = bpy.data.meshes.new(name)
    write(data_block, splats)
    ob = bpy.data.objects.new(name, data_block)
    ob.rotation_euler = (math.radians(UP_AXES.get(up, 0.0)), 0.0, 0.0)
    # As points, a selected splat object's outline covers the painting in the viewport: a box doesn't.
    ob.display_type = 'BOUNDS'
    (collection or context.collection).objects.link(ob)
    return ob


def covariances(scales, rotations, matrix=None):
    """
    Each splat's 3D covariance as xx, xy, xz, yy, yz, zz (n, 6): R S S R^T,
    carried into the space of `matrix` (3 by 3) if given.
    """
    q = rotations.astype(np.float64)
    norm = np.linalg.norm(q, axis=1, keepdims=True)
    norm[norm == 0] = 1
    w, x, y, z = (q / norm).T
    m = np.empty((len(q), 3, 3))
    m[:, 0, 0] = 1 - 2 * (y * y + z * z)
    m[:, 0, 1] = 2 * (x * y - w * z)
    m[:, 0, 2] = 2 * (x * z + w * y)
    m[:, 1, 0] = 2 * (x * y + w * z)
    m[:, 1, 1] = 1 - 2 * (x * x + z * z)
    m[:, 1, 2] = 2 * (y * z - w * x)
    m[:, 2, 0] = 2 * (x * z - w * y)
    m[:, 2, 1] = 2 * (y * z + w * x)
    m[:, 2, 2] = 1 - 2 * (x * x + y * y)
    m *= scales.astype(np.float64)[:, None, :]
    if matrix is not None:
        m = np.asarray(matrix, dtype=np.float64)[None] @ m
    c = m @ m.transpose(0, 2, 1)
    return np.stack([c[:, 0, 0], c[:, 0, 1], c[:, 0, 2], c[:, 1, 1], c[:, 1, 2], c[:, 2, 2]], axis=1).astype(np.float32)


class Scene:
    """Every splat to paint, in world space."""

    def __init__(self, parts):
        """parts: (SplatData, 4 by 4 world matrix) pairs."""
        positions, covs, colors, elong = [], [], [], []
        for splats, matrix in parts:
            if not splats.count:
                continue
            m = np.asarray(matrix, dtype=np.float64).reshape(4, 4)
            positions.append((splats.positions.astype(np.float64) @ m[:3, :3].T + m[:3, 3]).astype(np.float32))
            covs.append(covariances(splats.scales, splats.rotations, m[:3, :3]))
            colors.append(splats.colors)
            elong.append(brushes.elongations(splats.scales))
        if positions:
            self.positions = np.concatenate(positions)
            self.covariances = np.concatenate(covs)
            self.colors = np.concatenate(colors)
            self.elongation = np.concatenate(elong)
        else:
            self.positions = np.zeros((0, 3), dtype=np.float32)
            self.covariances = np.zeros((0, 6), dtype=np.float32)
            self.colors = np.zeros((0, 4), dtype=np.uint8)
            self.elongation = np.zeros(0, dtype=np.float32)
        self.rank = brushes.elongation_ranks(self.elongation) if len(self.elongation) else self.elongation
        ok = np.isfinite(self.positions).all(axis=1) & np.isfinite(self.covariances).all(axis=1)
        if not ok.all():
            keep = np.nonzero(ok)[0]
            self.positions, self.covariances = self.positions[keep], self.covariances[keep]
            self.colors, self.elongation, self.rank = self.colors[keep], self.elongation[keep], self.rank[keep]

    @property
    def count(self):
        return len(self.positions)


# Splats read from Blender, kept until the data changes (see invalidate): key, SplatData.
_cache = {}


def invalidate(data_block=None):
    if data_block is None:
        _cache.clear()
    else:
        _cache.pop(data_block.original.session_uid, None)


def gather(depsgraph):
    """The splat objects a dependency graph shows, as (key, parts): key changes whenever the picture's splats would."""
    parts, key = [], []
    for inst in depsgraph.object_instances:
        ob = inst.object
        if not is_splats(ob.original):
            continue
        data_block = ob.data
        uid = data_block.original.session_uid
        n = len(data_block.attributes['position'].data)
        hit = _cache.get(uid)
        if hit is None or hit[0] != n:
            splats = read(data_block)
            if splats is None:
                continue
            hit = (n, splats, object())
            _cache[uid] = hit
        matrix = np.array(inst.matrix_world, dtype=np.float64)
        parts.append((hit[1], matrix))
        key.append((uid, id(hit[2]), matrix.round(7).tobytes()))
    return tuple(key), parts
