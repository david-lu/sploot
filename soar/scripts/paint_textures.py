"""
The buildings' colour maps repainted: public/city/buildings.glb's photographic concrete put through a generalized
Kuwahara filter (Papari et al.: eight sectors of a disc, each one's mean weighted by how even it is), so each is
flat touches of paint with their edges kept rather than a photograph's grain. Written beside the glb as
public/city/paint/<the map's name>.webp, which city.ts lays over the file's own maps when they're there.

    python3 scripts/paint_textures.py            (from soar/)

Twice through (a broad brush, then a finer one over it), wrapped at the edges since the maps tile.
"""
import json, os, re, struct
import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
GLB = os.path.join(HERE, '..', 'public', 'city', 'buildings.glb')
OUT = os.path.join(HERE, '..', 'public', 'city', 'paint')


def sector_kernels(radius: int, sectors: int = 8):
    """The disc's sectors as kernels: each a soft wedge (overlapping its neighbours a little), Gaussian from the centre."""
    n = 2 * radius + 1
    y, x = np.mgrid[-radius:radius + 1, -radius:radius + 1].astype(np.float32)
    r = np.hypot(x, y)
    ang = np.arctan2(y, x)
    falloff = np.exp(-(r * r) / (2 * (radius / 2.2) ** 2)) * (r <= radius + 0.5)
    out = []
    for k in range(sectors):
        mid = (k + 0.5) * 2 * np.pi / sectors - np.pi
        d = np.abs((ang - mid + np.pi) % (2 * np.pi) - np.pi)
        wedge = np.clip(1.0 - (d - np.pi / sectors) / (np.pi / sectors * 0.6), 0.0, 1.0)
        kern = falloff * wedge
        kern[radius, radius] = falloff[radius, radius]
        out.append((kern / kern.sum()).astype(np.float32))
    return out


def kuwahara(img: np.ndarray, radius: int, sharp: float = 8.0) -> np.ndarray:
    """Generalized Kuwahara on a float image (HxWx3, 0-1), wrapped."""
    pad = radius + 1
    src = cv2.copyMakeBorder(img, pad, pad, pad, pad, cv2.BORDER_WRAP)
    lum = cv2.cvtColor(src, cv2.COLOR_RGB2GRAY)
    acc = np.zeros_like(src)
    wsum = np.zeros(src.shape[:2], np.float32)
    for kern in sector_kernels(radius):
        mean = cv2.filter2D(src, -1, kern, borderType=cv2.BORDER_REFLECT)
        m1 = cv2.filter2D(lum, -1, kern, borderType=cv2.BORDER_REFLECT)
        m2 = cv2.filter2D(lum * lum, -1, kern, borderType=cv2.BORDER_REFLECT)
        sd = np.sqrt(np.maximum(m2 - m1 * m1, 0.0))
        w = 1.0 / (1.0 + np.power(255.0 * sd, sharp * 0.5))
        acc += mean * w[..., None]
        wsum += w
    out = acc / wsum[..., None]
    return out[pad:-pad, pad:-pad]


def paint(rgb: np.ndarray) -> np.ndarray:
    a = rgb.astype(np.float32) / 255.0
    scale = a.shape[1] / 1024.0
    for radius in (9, 5):
        a = kuwahara(a, max(2, round(radius * scale)))
    return np.clip(a * 255.0 + 0.5, 0, 255).astype(np.uint8)


def images(path: str):
    with open(path, 'rb') as f:
        f.read(12)
        n, _ = struct.unpack('<I4s', f.read(8))
        doc = json.loads(f.read(n))
        n2, _ = struct.unpack('<I4s', f.read(8))
        blob = f.read(n2)
    for i, im in enumerate(doc.get('images', [])):
        bv = doc['bufferViews'][im['bufferView']]
        o = bv.get('byteOffset', 0)
        yield i, im.get('name', str(i)), blob[o:o + bv['byteLength']]


def main():
    os.makedirs(OUT, exist_ok=True)
    for i, name, data in images(GLB):
        src = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
        alpha = src[..., 3] if src.ndim == 3 and src.shape[2] == 4 else None
        rgb = cv2.cvtColor(src[..., :3], cv2.COLOR_BGR2RGB)
        done = cv2.cvtColor(paint(rgb), cv2.COLOR_RGB2BGR)
        if alpha is not None:
            done = np.dstack([done, alpha])
        dst = os.path.join(OUT, re.sub(r'[^A-Za-z0-9]+', '_', name) + '.webp')
        cv2.imwrite(dst, done, [cv2.IMWRITE_WEBP_QUALITY, 90])
        print(f'{name}: {src.shape[1]}x{src.shape[0]} -> {os.path.relpath(dst, os.path.join(HERE, ".."))} ({os.path.getsize(dst) // 1024} KB)')


if __name__ == '__main__':
    main()
