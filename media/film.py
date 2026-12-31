"""Cuts the film: rendered frames, titles, score. Usage: python film.py <frames dir> <out dir>"""
import pathlib, subprocess, sys
import numpy as np
from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont
from score import score

frames, out = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
here = pathlib.Path(__file__).resolve().parent
W, H, FPS, STEP, SCENE, CARD = 1920, 1080, 24, 3, 420, 84
CUTS = [0, 108, 216, 306, 420]
f = TTFont(here.parent / "web/fonts/gothic.woff2"); f.flavor = None; f.save("/tmp/gothic.ttf")
font = lambda s: ImageFont.truetype("/tmp/gothic.ttf", s)
PALE, NIGHT, FIRE = (255, 236, 224), (18, 5, 7), (255, 90, 36)
ff = ["ffmpeg", "-y", "-loglevel", "error"]

# Each shot is interpolated on its own, so nothing bleeds across a cut.
for a, b in zip(CUTS, CUTS[1:]):
    if all((frames / f"{p:04d}.png").exists() for p in range(a, b)):  # fully rendered: no interpolation
        subprocess.run(ff + ["-start_number", str(a), "-i", str(frames / "%04d.png"), "-frames:v", str(b - a), "-vf", f"scale={W}:{H}:flags=lanczos", "-start_number", str(a), "/tmp/i%04d.png"], check=True)
        continue
    keep = [p for p in range(a, b + 1, STEP) if p < b or b == SCENE]
    names = [frames / f"{p:04d}.png" for p in keep]
    names += [names[-1]] * 2
    lst = "".join(f"file '{n}'\nduration {STEP / FPS}\n" for n in names)
    pathlib.Path(f"/tmp/list{a}.txt").write_text(lst)
    subprocess.run(ff + ["-f", "concat", "-safe", "0", "-i", f"/tmp/list{a}.txt", "-vf", f"fps={FPS / STEP},minterpolate=fps={FPS}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=none,tpad=stop_mode=clone:stop=12,scale={W}:{H}:flags=lanczos", "-frames:v", str(b - a), "-start_number", str(a), "/tmp/i%04d.png"], check=True)

ease = lambda x: 1 - (1 - np.clip(x, 0, 1)) ** 4
TITLES = [(12, 104, ["What", "did your", "agent", "know?"], 84), (122, 212, ["Every", "memory", "signed."], 1340), (256, 306, ["Every", "change", "provable."], 1356), (322, 416, ["One", "for every", "agent."], 84)]


def text(im, lines, n, first, last, size, x, y, color):
    """Lines rise out of the ground, letter by letter."""
    ft = font(size)
    lh = int(size * 0.86)
    for l, line in enumerate(lines):
        layer = Image.new("RGBA", (W, lh + 12), (0, 0, 0, 0))
        d = ImageDraw.Draw(layer)
        cx = x
        for k, ch in enumerate(line.upper()):
            p = ease((n - first - l * 5 - k * 0.8) / 14) - ease((n - last + 10 - k * 0.3) / 10)
            d.text((cx, int((1 - p) * lh) - int(size * 0.13)), ch, font=ft, fill=color)
            cx += ft.getlength(ch)
        im.paste(layer, (0, y + l * lh), layer)


shade = np.linspace(0, 1, H)[:, None, None] ** 2.4 * 0.4
rng = np.random.default_rng(1)
clean = subprocess.Popen(ff + ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-vf", "scale=1600:-2", "-c:v", "libx264", "-crf", "25", "-pix_fmt", "yuv420p", "-an", "-movflags", "+faststart", str(out / "loop.mp4")], stdin=subprocess.PIPE)
score("/tmp/score.wav", (SCENE + CARD) / FPS, [c / FPS for c in CUTS])
film = subprocess.Popen(ff + ["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-i", "/tmp/score.wav", "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", str(out / "obelisk-film.mp4")], stdin=subprocess.PIPE)
for n in range(SCENE + CARD):
    if n < SCENE:
        im = Image.open(f"/tmp/i{n:04d}.png").convert("RGB")
        px = np.asarray(im).astype(np.float32)
        if n < CUTS[1]:  # the website loops the first shot, there and back
            clean.stdin.write(px.astype(np.uint8).tobytes())
        fade = min(1, (n + 1) / 16)
        im = Image.fromarray((px * (1 - shade) * fade + np.array(NIGHT) * (1 - (1 - shade) * fade)).astype(np.uint8))
        for a, b, lines, x in TITLES:
            if a <= n <= b:
                text(im, lines, n, a, b, 180, x, H - 70 - int(180 * 0.86) * len(lines), PALE)
    else:
        k = n - SCENE
        im = Image.new("RGB", (W, H), FIRE)
        d = ImageDraw.Draw(im)
        r = int(900 * ease(k / 22))
        d.ellipse((W * 0.74 - r / 2.2, H * 0.52 - r / 2.2, W * 0.74 + r / 2.2, H * 0.52 + r / 2.2), fill=(255, 217, 194))
        up = int((1 - ease((k - 4) / 20)) * 900)
        cx, base = int(W * 0.74), H + up
        d.polygon([(cx, 170 + up), (cx + 58, 262 + up), (cx + 88, base), (cx - 88, base), (cx - 58, 262 + up)], fill=NIGHT)
        text(im, ["Obelisk"], k, 6, 999, 520, 84, 250, NIGHT)
        text(im, ["Memory agents can prove"], k, 18, 999, 118, 92, 740, NIGHT)
    px = np.asarray(im).astype(np.int16) + rng.normal(0, 2.2, (H, W, 1)).astype(np.int16)
    film.stdin.write(np.clip(px, 0, 255).astype(np.uint8).tobytes())
for p in (clean, film):
    p.stdin.close(); p.wait()
subprocess.run(ff + ["-i", str(out / "loop.mp4"), "-filter_complex", "[0]reverse[r];[0][r]concat=n=2,setpts=1.25*PTS,fps=24", "-c:v", "libx264", "-crf", "26", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "/tmp/pp.mp4"], check=True)
pathlib.Path("/tmp/pp.mp4").replace(out / "loop.mp4")
