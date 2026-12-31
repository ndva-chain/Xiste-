"""Original score, synthesised from scratch: numpy only, no samples."""
import wave
import numpy as np

SR = 48000


def score(path, length=21.0, hits=(0.0, 4.5, 9.0, 12.75, 17.5)):
    n = int(length * SR)
    t = np.arange(n) / SR
    rng = np.random.default_rng(11)
    dry, wet = np.zeros((n, 2)), np.zeros((n, 2))

    def add(bus, at, sig, pan=0.0, gain=1.0):
        i = int(at * SR)
        k = min(len(sig), n - i)
        if k > 0:
            bus[i : i + k, 0] += sig[:k] * gain * np.sqrt((1 - pan) / 2)
            bus[i : i + k, 1] += sig[:k] * gain * np.sqrt((1 + pan) / 2)

    def lowpass(x, cut):
        f = np.fft.rfft(x)
        w = np.fft.rfftfreq(len(x), 1 / SR)
        return np.fft.irfft(f / np.sqrt(1 + (w / cut) ** 6), len(x))

    def brass(freq, dur, bright=900):
        s = np.arange(int(dur * SR)) / SR
        x = sum(np.sin(2 * np.pi * freq * h * d * s + p) / h for h in range(1, 14) for d, p in ((0.997, h), (1.0, 0), (1.0035, 2.1 * h)))
        env = np.minimum(1, s / 0.05) * np.exp(-s * 1.1) * np.minimum(1, (dur - s) / 0.4)
        return np.tanh(lowpass(x * env, bright) * 0.9)

    def pad(freqs, dur):
        s = np.arange(int(dur * SR)) / SR
        x = sum(np.sin(2 * np.pi * f * d * s + rng.uniform(0, 6)) * (0.6 / h) for f0 in freqs for h, f in ((1, f0), (2, 2 * f0), (3, 3 * f0)) for d in (0.998, 1.002))
        return x * np.sin(np.pi * np.clip(s / dur, 0, 1)) ** 0.7

    # D minor, one chord per shot, with a lift to the major at the end.
    D, F, A, C, Bb, G = 73.42, 87.31, 110.0, 130.81, 116.54, 98.0
    chords = [(D, A, F * 2), (Bb / 2, F, D * 2), (G / 2, D, Bb), (A / 2, 55 * 2, 138.59), (D, 92.5, A)]
    ends = list(hits[1:]) + [length]
    for at, end, ch in zip(hits, ends, chords):
        add(wet, at, pad([2 * f for f in ch], end - at + 1.2), 0, 0.035)
        for k, f in enumerate(ch):
            add(wet, at, brass(f, 4.2, 520 + 260 * k), (k - 1) * 0.5, 0.34)
        s = np.arange(int(2.4 * SR)) / SR
        add(dry, at, np.sin(2 * np.pi * (34 * s + 9 * (1 - np.exp(-s * 16)))) * np.exp(-s * 2.0), 0, 0.85)
        crack = rng.normal(0, 1, int(0.5 * SR)) * np.exp(-np.arange(int(0.5 * SR)) / SR * 14)
        add(wet, at, lowpass(crack, 2600), 0, 0.3)
    # Chisel: one struck note per carved row, climbing during the second shot.
    scale = [0, 3, 5, 7, 10, 12, 15, 17, 19, 22, 24]
    for k in range(36):
        at = 4.5 + k * 0.125
        f = 293.66 * 2 ** (scale[(k * 3) % 11] / 12) * (2 if k > 20 else 1)
        s = np.arange(int(0.9 * SR)) / SR
        ping = (np.sin(2 * np.pi * f * s) + 0.5 * np.sin(2 * np.pi * f * 2.76 * s) * np.exp(-s * 9)) * np.exp(-s * 6)
        add(wet, at, ping, np.sin(k * 1.7) * 0.7, 0.045 + 0.0012 * k)
    # Pulse under everything, and a riser into each cut.
    for k in range(int(length / 0.5625)):
        s = np.arange(int(0.3 * SR)) / SR
        add(dry, k * 0.5625, np.sin(2 * np.pi * 49 * s) * np.exp(-s * 18), 0, 0.26 if k % 2 else 0.4)
    for at in hits[1:]:
        s = np.arange(int(1.3 * SR)) / SR
        air = rng.normal(0, 1, len(s))
        add(wet, at - 1.3, (lowpass(air, 5200) - lowpass(air, 700)) * (s / 1.3) ** 3, 0, 0.13)
    # A long stone hall.
    m = int(3.6 * SR)
    tail = np.exp(-np.arange(m) / SR * 1.9)[:, None] * rng.normal(0, 1, (m, 2))
    tail[: int(0.02 * SR)] = 0
    size = 1 << int(np.ceil(np.log2(n + m)))
    hall = np.stack([np.fft.irfft(np.fft.rfft(wet[:, c], size) * np.fft.rfft(lowpass(tail[:, c], 4200), size), size)[:n] for c in (0, 1)], 1)
    mix = dry + wet * 0.75 + hall / np.abs(hall).max() * 0.55
    mix *= (np.minimum(1, t / 0.02) * np.minimum(1, (length - t) / 1.6))[:, None]
    mix = np.tanh(mix / np.percentile(np.abs(mix), 99.7) * 0.95) * 0.89
    with wave.open(path, "wb") as w:
        w.setparams((2, 2, SR, 0, "NONE", ""))
        w.writeframes((mix * 32767).astype("<i2").tobytes())
