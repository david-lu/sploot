"""
soar: draws public/edges/pencil.png, the pencil strokes the buildings' edges are drawn with (city.ts).

Four strokes, one to a row (1024 x 64 each), each a graphite line along the row: white, its shape in the alpha. Each
is a few hard grey hairlines laid side by side (the streaks a pencil's point leaves), pressing harder and lighter
along it, its edges ragged, and the paper's tooth showing through where the graphite skipped. Every row tiles
left to right, so the line can run on along an edge of any length. Swap in a scan of a real stroke (white, its
darkness in the alpha, in the same four rows) and it's drawn with that instead.

    python3 scripts/make_pencil_texture.py
"""
import numpy as np
from PIL import Image

W, ROW, ROWS = 1024, 64, 4
rng = np.random.default_rng(7)

def periodic_noise(shape, scale_x, scale_y):
    """Smooth noise that tiles left to right (and top to bottom): white noise low-passed in the frequency domain."""
    f = np.fft.fft2(rng.standard_normal(shape))
    fy = np.fft.fftfreq(shape[0])[:, None] * shape[0]
    fx = np.fft.fftfreq(shape[1])[None, :] * shape[1]
    f *= np.exp(-((fx / scale_x) ** 2 + (fy / scale_y) ** 2))
    n = np.real(np.fft.ifft2(f))
    return (n - n.mean()) / (n.std() + 1e-9)

alpha = np.zeros((ROW * ROWS, W), np.float32)
y = np.arange(ROW)[:, None].astype(np.float32)
for r in range(ROWS):
    # Along the stroke: a slow drift of its middle, the pressure swelling and easing, and how wide it is.
    drift = periodic_noise((1, W), 3 + r, 1)[0] * 1.6
    pressure = np.clip(0.72 + 0.22 * periodic_noise((1, W), 5, 1)[0], 0.35, 1.0)
    width = 8.0 + 1.5 * periodic_noise((1, W), 4, 1)[0]
    mid = ROW / 2 + drift
    # Across it: the hairlines, streaks that run along the stroke (slow along it, quick across it).
    streaks = periodic_noise((ROW, W), 10, 20)
    hair = 0.7 + 0.3 * np.tanh(1.5 * streaks)
    # Its edges ragged: the edge moved in and out a little, quickly along the stroke.
    rag = periodic_noise((ROW, W), 30, 4) * 0.9
    d = np.abs(y - mid[None, :]) + rag
    body = np.clip((width[None, :] / 2 - d) / 1.6 + 0.5, 0, 1)
    # The paper's tooth: fine grain the graphite skips over, more so where it's pressed lightly.
    tooth = periodic_noise((ROW, W), 260, 200)
    skip = np.clip(0.85 + 0.35 * tooth + 0.8 * (pressure[None, :] - 0.6), 0, 1)
    a = body * hair * skip * (0.35 + 0.65 * pressure[None, :])
    # (Faint smudge either side, as graphite gets about.)
    a = np.maximum(a, 0.08 * np.clip((width[None, :] - d) / width[None, :], 0, 1) * (0.5 + 0.5 * tooth.clip(-1, 1)))
    alpha[r * ROW:(r + 1) * ROW] = np.clip(a * 1.15, 0, 1)

rgba = np.empty((ROW * ROWS, W, 4), np.uint8)
rgba[..., :3] = 255
rgba[..., 3] = (alpha * 255).astype(np.uint8)
Image.fromarray(rgba, 'RGBA').save('public/edges/pencil.png')
# (A preview on paper, to look at: not used by the game.)
prev = (255 - alpha[..., None] * np.array([200, 200, 190])).clip(0, 255).astype(np.uint8)
Image.fromarray(prev, 'RGB').save('/tmp/pencil-preview.png')
print('wrote public/edges/pencil.png')
