"""Renders media/film.html to media/xiste.mp4. Needs playwright, numpy, ffmpeg and Chrome."""
import base64, functools, http.server, pathlib, subprocess, sys, threading, wave
import numpy as np
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
FPS = 30


def sound(path, length, rate=48000):
    rng = np.random.default_rng(7)
    t = np.arange(int(length * rate)) / rate
    out = np.zeros_like(t)
    for f, g in ((55, 0.2), (82.4, 0.11), (110.3, 0.08), (164.8, 0.04)):
        out += g * np.sin(2 * np.pi * f * t + 0.4 * np.sin(2 * np.pi * 0.13 * t))

    def add(at, dur, fn):
        i = int(at * rate)
        s = np.arange(int(dur * rate)) / rate
        n = min(len(s), len(out) - i)
        out[i : i + n] += fn(s)[:n]

    for at in (0.9, 3.6, 6.3, 10.2, 13.9, 17.3, 20.3, 23.0):  # titles decoding
        for k in range(14):
            add(at + k * 0.045, 0.02, lambda s: 0.07 * np.sin(2 * np.pi * (1500 + 70 * rng.integers(0, 14)) * s) * np.exp(-s * 260))
    for at, g in ((3.6, 0.35), (6.0, 0.35), (8.95, 0.9), (13.6, 0.4), (17.0, 0.35), (20.0, 0.35), (22.8, 0.8)):
        add(at, 1.2, lambda s: g * np.sin(2 * np.pi * (42 * s + 5 * (1 - np.exp(-s * 22)))) * np.exp(-s * 5))
    hiss = rng.normal(0, 1, int(3.4 * rate))
    add(10.1, 3.4, lambda s: 0.035 * hiss[: len(s)] * np.sin(np.pi * s / 3.4) ** 2)
    out *= np.minimum(1, t / 0.8) * np.minimum(1, (length - t) / 1.2)
    pcm = (np.tanh(out * 0.9) * 0.8 * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, rate, 0, "NONE", ""))
        w.writeframes(pcm.tobytes())


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
threading.Thread(target=server.serve_forever, daemon=True).start()
stills = [float(a) for a in sys.argv[1:]]
with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
    page = browser.new_page()
    page.on("pageerror", lambda e: print("page error:", e))
    page.goto(f"http://127.0.0.1:{server.server_port}/media/film.html")
    page.wait_for_function("window.ready")
    grab = lambda t: base64.b64decode(page.evaluate("t => { frame(t); return document.getElementById('c').toDataURL('image/jpeg', .95) }", t).split(",")[1])
    if stills:
        for t in stills:
            pathlib.Path(f"/tmp/still-{t:05.2f}.jpg").write_bytes(grab(t))
    else:
        length = page.evaluate("LENGTH")
        sound("/tmp/xiste.wav", length)
        ff = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "image2pipe", "-framerate", str(FPS), "-c:v", "mjpeg", "-i", "-", "-i", "/tmp/xiste.wav",
                               "-c:v", "libx264", "-crf", "19", "-preset", "medium", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", str(ROOT / "media/xiste.mp4")], stdin=subprocess.PIPE)
        for n in range(int(length * FPS)):
            ff.stdin.write(grab(n / FPS))
        ff.stdin.close()
        ff.wait()
    browser.close()
