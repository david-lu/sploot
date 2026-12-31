"""Bake Soar2's two 64-by-24 imprints with libmypaint 1.6.

Run with watercolor_glazing.myb, oil-03-paint.myb and the destination path.
See soar2/PAINTING.md for the source presets. No run-time dependencies.
"""
import ctypes as c
import math
from pathlib import Path
import sys


lib = c.CDLL('libmypaint-1.5.so.1')
ptr, fl = c.c_void_p, c.c_float


def bind(name, result, *args):
    func = getattr(lib, 'mypaint_' + name)
    func.argtypes = args
    func.restype = result
    return func


brush = bind('brush_new', ptr)
defaults = bind('brush_from_defaults', None, ptr)
load = bind('brush_from_string', c.c_int, ptr, c.c_char_p)
start = bind('brush_new_stroke', None, ptr)
move = bind('brush_stroke_to', c.c_int, ptr, ptr, *([fl] * 5), c.c_double)
end = bind('brush_unref', None, ptr)
surface = bind('fixed_tiled_surface_new', ptr, c.c_int, c.c_int)
interface = bind('fixed_tiled_surface_interface', ptr, ptr)
begin = bind('surface_begin_atomic', None, ptr)
finish = bind('surface_end_atomic', None, ptr, ptr)
unref = bind('surface_unref', None, ptr)
read = bind('surface_get_color', None, ptr, fl, fl, fl, *([c.POINTER(fl)] * 4))


def imprint(path):
    preset = path.read_bytes()
    pen = brush()
    paper = interface(surface(192, 128))
    try:
        defaults(pen)
        if not load(pen, preset):
            raise ValueError(f'Invalid MyPaint preset {path}')
        start(pen)
        begin(paper)
        move(pen, paper, 38, 64, 0, 0, 0, 1.)
        for i in range(101):
            t = i / 100
            pressure = 0.62 * math.sqrt(math.sin(math.pi * t))
            move(pen, paper, 38 + 115 * t, 64 + 4 * t * (1 - t), pressure, 0, 0, 0.0046)
        finish(paper, None)

        # A dark stroke on white paper. Downsample by area before packing.
        rgba = [fl() for _ in range(4)]
        channels = [c.byref(x) for x in rgba]
        peak = 0.
        ink = [0.] * (64 * 24)
        for y in range(48):
            for x in range(128):
                read(paper, 32 + x, 40 + y, 1.3, *channels)
                peak = max(peak, 1 - rgba[0].value)
                ink[(y // 2) * 64 + x // 2] += 1 - rgba[0].value
        return bytes(round(255 * v / (4 * peak)) for v in ink)
    finally:
        end(pen)
        unref(paper)


if __name__ == '__main__':
    wash, oil, output = map(Path, sys.argv[1:])
    output.write_bytes(imprint(wash) + imprint(oil))
