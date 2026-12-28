#!/usr/bin/env python3
# /// script
# dependencies = ["pillow"]
# ///
"""Lay each shot out the way a painter checks a canvas.

    uv run paint_check.py shots/after shots/check
    uv run paint_check.py shots/after shots/check --at 0.5,0.6 --at 0.2,0.3

One sheet per PNG. Top: the picture, and its values alone in grey. Middle: the
squint (blurred, five values), and a postcard 200 px wide. Bottom: three crops
at full pixel size, where brushwork or its absence shows. --at picks the crop
centres as shares of width and height. It measures nothing: look at the sheet
and answer the questions in references/painting.md.
"""
import argparse
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

W, BAR, GAP = 800, 30, 6

ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
ap.add_argument("shots", type=Path)
ap.add_argument("out", type=Path)
ap.add_argument("--at", action="append", help="x,y of a crop centre, 0 to 1; up to three")
args = ap.parse_args()
spots = [tuple(map(float, s.split(","))) for s in args.at or ["0.2,0.5", "0.5,0.6", "0.8,0.45"]][:3]
files = sorted(args.shots.glob("*.png"))
if not files:
    raise SystemExit(f"no PNG in {args.shots}")
args.out.mkdir(parents=True, exist_ok=True)
font = ImageFont.load_default(size=18)

for path in files:
    image = Image.open(path).convert("RGB")
    h = round(image.height * W / image.width)
    small = image.resize((W, h), Image.LANCZOS)
    grey = ImageOps.grayscale(small)
    squint = grey.filter(ImageFilter.GaussianBlur(W / 80)).point(lambda v: round(v / 255 * 4) * 255 // 4)
    postcard = Image.new("RGB", (W, h), "#777")
    card = image.resize((200, round(200 * image.height / image.width)), Image.LANCZOS)
    postcard.paste(card, ((W - card.width) // 2, (h - card.height) // 2))
    side = (2 * W + GAP - 2 * GAP) // 3
    tall = min(side, image.height)
    sheet = Image.new("RGB", (2 * W + GAP, 2 * (h + BAR) + tall + BAR), "#111")
    draw = ImageDraw.Draw(sheet)

    def put(tile, label, x, y):
        draw.text((x + 8, y + 4), label, fill="white", font=font)
        sheet.paste(tile, (x, y + BAR))

    put(small, path.stem, 0, 0)
    put(grey, "values", W + GAP, 0)
    put(squint, "squint", 0, h + BAR)
    put(postcard, "postcard", W + GAP, h + BAR)
    for i, (x, y) in enumerate(spots):
        left = min(max(round(x * image.width - side / 2), 0), max(image.width - side, 0))
        top = min(max(round(y * image.height - tall / 2), 0), image.height - tall)
        put(image.crop((left, top, left + side, top + tall)), f"full size at {x:g}, {y:g}", i * (side + GAP), 2 * (h + BAR))
    sheet.save(args.out / f"{path.stem}.jpg", quality=92)
    print(args.out / f"{path.stem}.jpg")
