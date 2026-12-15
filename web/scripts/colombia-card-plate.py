"""The plate of a city card on the chooser (/ciudades), cut off the white of its studio photograph with the same
cut as the chapter covers (chile-studio-cut.py), published at public/menu/co/<name>.webp (480 px) and @2x (1100 px)
and pointed at from src/core/cities.ts.

Usage, from web/:  <venv>/python scripts/colombia-card-plate.py <web dir> <studio PNG> <name>
e.g.  scripts/colombia-card-plate.py "$PWD" drive/filtrado-libre-chemex.png co-card-bogota-v1
Needs Python 3.12 with "rembg[cpu]", opencv-python-headless and Pillow. A preview on grey lands next to the PNG.
"""
import importlib.util, os, sys
from PIL import Image
web, src, name = sys.argv[1], sys.argv[2], sys.argv[3]
spec = importlib.util.spec_from_file_location("chile_cut", os.path.join(web, "scripts", "chile-studio-cut.py"))
chile_cut = importlib.util.module_from_spec(spec); spec.loader.exec_module(chile_cut)
from rembg import new_session, remove
session = new_session("birefnet-general")
original = Image.open(src).convert("RGB")
mask = remove(original, session=session, only_mask=True, post_process_mask=True)
alpha = chile_cut.plate_cut(original, mask)
rgba = original.convert("RGBA"); rgba.putalpha(alpha)
piece = rgba.crop(alpha.point(lambda a: 255 if a > 8 else 0).getbbox())
out = os.path.join(web, "public", "menu", "co")
for suffix, width, q in (("@2x", 1100, 85), ("", 480, 80)):
    w = min(width, piece.width)
    im = piece.resize((w, round(piece.height * w / piece.width)), Image.LANCZOS)
    im.save(os.path.join(out, f"{name}{suffix}.webp"), "WEBP", quality=q, alpha_quality=100, method=6)
ground = Image.new("RGBA", piece.size, (205, 196, 186, 255)); ground.alpha_composite(piece)
ground.convert("RGB").resize((600, round(piece.height * 600 / piece.width))).save(os.path.join(os.path.dirname(src), f"{name}-preview.jpg"), quality=80)
print("cut", name, piece.size, "native", min(1100, piece.width))
