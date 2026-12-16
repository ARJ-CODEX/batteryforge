#!/usr/bin/env python3
"""BatteryForge icon by A.R.J. Clean flat 2D, transparent outside the frame,
glossy black only inside, gold battery outline with charge bars and a vivid
red lightning bolt. No white or off-white anywhere. The frame occupies
about 75% of the canvas so circle, squircle, and rounded launcher masks
never crop it."""
from PIL import Image, ImageDraw, ImageChops
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 4096
img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
u = S / 512.0

def rr(box, r, **kw): d.rounded_rectangle([v * u for v in box], radius=r * u, **kw)

# Frame: glossy black rounded square with a gold rim, inset to ~75% (64..448).
rr([64, 64, 448, 448], 88, fill=(10, 10, 12, 255))
rr([64, 64, 448, 448], 88, outline=(212, 160, 32, 255), width=int(9 * u))
# Gloss sheen clipped strictly inside the frame. Alpha-composite the
# clipped sheen; pasting with a mask would replace the frame alpha.
sheen = Image.new("RGBA", (S, S), (0, 0, 0, 0))
ImageDraw.Draw(sheen).polygon(
    [(96 * u, 448 * u), (300 * u, 64 * u), (410 * u, 64 * u), (210 * u, 448 * u)],
    fill=(255, 205, 80, 14))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).rounded_rectangle([72 * u, 72 * u, 440 * u, 440 * u], radius=82 * u, fill=255)
sheen.putalpha(ImageChops.multiply(sheen.getchannel("A"), mask))
img.alpha_composite(sheen)
d = ImageDraw.Draw(img)

GOLD = (230, 178, 45, 255)
GOLD_DARK = (150, 105, 20, 255)
RED = (216, 28, 40, 255)
BLACK = (10, 10, 12, 255)

# Battery body: horizontal rounded rectangle, gold outline, black interior.
rr([118, 196, 372, 316], 26, fill=BLACK, outline=GOLD, width=int(13 * u))
# Terminal cap on the right.
rr([372, 228, 402, 284], 10, fill=GOLD)
# Charge bars: three gold bars, then an empty slot (shows ~75% charge).
for i in range(3):
    x0 = 142 + i * 62
    rr([x0, 220, x0 + 44, 292], 10, fill=GOLD)
rr([328, 220, 356, 292], 10, outline=GOLD_DARK, width=int(6 * u))
# Vivid red lightning bolt across the centre, black keyline for contrast.
bolt = [(268, 150), (208, 268), (248, 268), (228, 362), (312, 236), (268, 236), (292, 150)]
d.polygon([(x * u, y * u) for x, y in bolt], fill=RED, outline=BLACK, width=int(7 * u))
# Small red low-charge dot row under the battery for the alert identity.
for i, cx in enumerate([206, 256, 306]):
    color = RED if i == 0 else GOLD_DARK
    d.ellipse([(cx - 13) * u, 348 * u, (cx + 13) * u, 374 * u], fill=color)

master = img.resize((1024, 1024), Image.LANCZOS)
master.save(os.path.join(ROOT, "icon-1024.png"))
for size, name in [(512, "icon-512.png"), (192, "icon-192.png"),
                   (180, "apple-touch-icon.png"), (512, "icon-maskable-512.png")]:
    master.resize((size, size), Image.LANCZOS).save(os.path.join(ROOT, name))
master.resize((64, 64), Image.LANCZOS).save(
    os.path.join(ROOT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])

# Framing contact sheet: masks + small sizes on a mid-gray backdrop.
sheet = Image.new("RGB", (1400, 900), (70, 70, 78))
sd = ImageDraw.Draw(sheet)
def masked(size, shape):
    im = master.resize((size, size), Image.LANCZOS)
    m = Image.new("L", (size, size), 0)
    md = ImageDraw.Draw(m)
    if shape == "circle": md.ellipse([0, 0, size, size], fill=255)
    elif shape == "squircle": md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.36), fill=255)
    else: md.rounded_rectangle([0, 0, size, size], radius=int(size * 0.22), fill=255)
    out = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    out.paste(im, (0, 0), m)
    return out
x = 40
for shape in ["circle", "squircle", "rounded"]:
    sheet.paste(masked(300, shape), (x, 40), masked(300, shape))
    sd.text((x + 90, 355), shape, fill=(240, 220, 160))
    x += 340
x = 40
for size in [192, 128, 96, 64, 48, 32]:
    im = master.resize((size, size), Image.LANCZOS)
    sheet.paste(im, (x, 460), im)
    sd.text((x, 470 + size), f"{size}px", fill=(240, 220, 160))
    x += size + 60
sheet.save(os.path.join(ROOT, "icon-contact-sheet.png"))
print("icons written")
