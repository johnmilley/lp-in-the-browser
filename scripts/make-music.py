#!/usr/bin/env python3
"""Make the demo library: two short albums of original, generated music
(no samples, no licensing questions), with cover art and synced lyrics.

    python3 scripts/make-music.py            # writes music/<Artist>/<Album>/

Needs numpy, Pillow, mutagen and lame. Deterministic: same output every run.
"""
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np
from mutagen.id3 import ID3, TIT2, TPE1, TALB, TRCK, TDRC, TCON
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "music"
FONT_DIR = ROOT / "vendor" / "pmp" / "src" / "fonts"
RATE = 44100

NOTE = {n: i for i, n in enumerate(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"])}


def hz(name: str) -> float:
    """'A4' -> 440.0"""
    pitch, octave = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((NOTE[pitch] + 12 * (octave + 1) - 69) / 12)


def chord(root: str, kind: str) -> list[float]:
    base = hz(root)
    steps = {"maj": [0, 4, 7], "min": [0, 3, 7], "maj7": [0, 4, 7, 11], "min7": [0, 3, 7, 10], "sus": [0, 5, 7]}[kind]
    return [base * 2 ** (s / 12) for s in steps]


def env(n: int, a=0.01, d=0.1, s=0.7, r=0.1) -> np.ndarray:
    a, d, r = int(a * RATE), int(d * RATE), int(r * RATE)
    sus = max(0, n - a - d - r)
    return np.concatenate([np.linspace(0, 1, a, False), np.linspace(1, s, d, False), np.full(sus, s), np.linspace(s, 0, r)])[:n]


def osc(freq: float, n: int, shape: str, detune=0.0) -> np.ndarray:
    t = np.arange(n) / RATE
    ph = 2 * np.pi * freq * (1 + detune) * t
    if shape == "sine":
        return np.sin(ph)
    if shape == "saw":
        return 2 * ((freq * (1 + detune) * t) % 1) - 1
    if shape == "square":
        return np.sign(np.sin(ph)) * 0.6
    if shape == "tri":
        return 2 * np.abs(2 * ((freq * t) % 1) - 1) - 1
    raise ValueError(shape)


def lowpass(x: np.ndarray, cutoff: float) -> np.ndarray:
    a = math.exp(-2 * math.pi * cutoff / RATE)
    y = np.empty_like(x)
    acc = 0.0
    for i, v in enumerate(x):  # one-pole; fine for these lengths
        acc = (1 - a) * v + a * acc
        y[i] = acc
    return y


def lowpass_fast(x: np.ndarray, cutoff: float) -> np.ndarray:
    # A moving average approximates a gentle low-pass, vectorized.
    k = max(1, int(RATE / cutoff / 2))
    return np.convolve(x, np.ones(k) / k, mode="same")


def kick(n: int) -> np.ndarray:
    t = np.arange(n) / RATE
    f = 45 + 110 * np.exp(-t * 30)
    return np.sin(2 * np.pi * np.cumsum(f) / RATE) * np.exp(-t * 9)


def snare(n: int, rng) -> np.ndarray:
    t = np.arange(n) / RATE
    return (rng.standard_normal(n) * 0.6 + np.sin(2 * np.pi * 190 * t) * 0.4) * np.exp(-t * 22)


def hat(n: int, rng) -> np.ndarray:
    t = np.arange(n) / RATE
    noise = rng.standard_normal(n)
    noise = noise - lowpass_fast(noise, 3000)
    return noise * np.exp(-t * 60) * 0.5


def place(buf: np.ndarray, sound: np.ndarray, at: int, gain: float, pan: float = 0.0):
    end = min(len(buf), at + len(sound))
    if end <= at:
        return
    left, right = math.cos((pan + 1) * math.pi / 4), math.sin((pan + 1) * math.pi / 4)
    buf[at:end, 0] += sound[: end - at] * gain * left
    buf[at:end, 1] += sound[: end - at] * gain * right


def echo(buf: np.ndarray, delay_s: float, fb: float, mix: float) -> np.ndarray:
    d = int(delay_s * RATE)
    out = buf.copy()
    wet = np.zeros_like(buf)
    for k in range(1, 5):
        if k * d >= len(buf):
            break
        wet[k * d:] += buf[: len(buf) - k * d] * (fb ** k)
    wet[:, [0, 1]] = wet[:, [1, 0]]  # ping-pong
    return out + wet * mix


def song(bpm: int, progression, bars: int, style: dict, seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    beat = 60 / bpm
    bar_n = int(4 * beat * RATE)
    total = bar_n * bars
    buf = np.zeros((total + RATE * 2, 2))
    scale = style["scale"]
    melody_rng = np.random.default_rng(seed + 1)
    for b in range(bars):
        root, kind = progression[b % len(progression)]
        notes = chord(root, kind)
        start = b * bar_n
        section = b / bars
        intro, outro = b < 2, b >= bars - 2
        # pad
        for i, f in enumerate(notes):
            tone = sum(osc(f, bar_n, style["pad"], d) for d in (-0.004, 0.004)) / 2
            place(buf, lowpass_fast(tone * env(bar_n, 0.3, 0.2, 0.8, 0.4), style["pad_cut"]), start, 0.10, -0.5 + i * 0.33)
        # bass
        bass_f = notes[0] / 2
        for step in range(8 if style["busy_bass"] else 4):
            ln = bar_n // (8 if style["busy_bass"] else 4)
            f = bass_f * (2 if style["busy_bass"] and step % 2 else 1)
            place(buf, lowpass_fast(osc(f, ln, "saw") * env(ln, 0.005, 0.08, 0.6, 0.05), 900), start + step * ln, 0.22)
        # arpeggio
        if not intro:
            sixteenth = bar_n // 16
            for s in range(16):
                f = notes[s % len(notes)] * (2 if (s // len(notes)) % 2 else 4)
                place(buf, osc(f, sixteenth, style["arp"]) * env(sixteenth, 0.003, 0.05, 0.2, 0.03), start + s * sixteenth, 0.06, 0.6 if s % 2 else -0.6)
        # melody (from the scale, stepwise, a phrase per bar)
        if 2 <= b < bars - 2 and (b % 4 in style["melody_bars"]):
            eighth = bar_n // 8
            idx = melody_rng.integers(0, len(scale))
            for s in range(8):
                if melody_rng.random() < 0.25:
                    continue
                idx = int(np.clip(idx + melody_rng.integers(-2, 3), 0, len(scale) - 1))
                ln = eighth * (2 if s == 7 else 1)
                place(buf, lowpass_fast(osc(hz(scale[idx]), ln, style["lead"], 0.002) * env(ln, 0.01, 0.1, 0.6, 0.08), 4500), start + s * eighth, 0.11, 0.1)
        # drums
        if not intro and not outro:
            for q in range(4):
                place(buf, kick(int(0.35 * RATE)), start + int(q * beat * RATE), 0.55)
                if q in (1, 3):
                    place(buf, snare(int(0.25 * RATE), rng), start + int(q * beat * RATE), 0.18, 0.1)
            for e in range(8):
                place(buf, hat(int(0.08 * RATE), rng), start + int(e * beat / 2 * RATE), 0.10 if e % 2 else 0.05, -0.3)
    buf = echo(buf, beat * 0.75, 0.45, 0.35)
    # fade in/out, normalize
    fade = int(1.5 * RATE)
    buf[:fade] *= np.linspace(0, 1, fade)[:, None]
    buf[total - fade: total] *= np.linspace(1, 0, fade)[:, None]
    buf = buf[:total]
    buf /= max(1e-9, np.abs(buf).max()) / 0.89
    return buf


def write_mp3(path: Path, audio: np.ndarray, tags: dict):
    with tempfile.NamedTemporaryFile(suffix=".wav") as wav:
        import wave
        pcm = (audio * 32767).astype("<i2")
        with wave.open(wav.name, "wb") as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
            w.writeframes(pcm.tobytes())
        subprocess.run(["lame", "--quiet", "-V", "4", wav.name, str(path)], check=True)
    id3 = ID3()
    id3.add(TIT2(encoding=3, text=tags["title"])); id3.add(TPE1(encoding=3, text=tags["artist"]))
    id3.add(TALB(encoding=3, text=tags["album"])); id3.add(TRCK(encoding=3, text=str(tags["track"])))
    id3.add(TDRC(encoding=3, text=tags["year"])); id3.add(TCON(encoding=3, text="Electronic"))
    id3.save(path)


def cover(path: Path, title: str, artist: str, colors: tuple, motif: str, seed: int):
    S = 1000
    rng = np.random.default_rng(seed)
    c1, c2, c3 = colors
    grad = np.zeros((S, S, 3))
    y = np.linspace(0, 1, S)[:, None]
    x = np.linspace(0, 1, S)[None, :]
    mix = np.clip(0.6 * y + 0.4 * x, 0, 1)[..., None]
    grad = np.array(c1) * (1 - mix) + np.array(c2) * mix
    img = Image.fromarray(grad.astype("uint8"))
    d = ImageDraw.Draw(img, "RGBA")
    if motif == "sun":
        for i in range(9):  # striped sun over a grid
            r = 300
            cy = 460
            top = cy - r + i * 66
            d.ellipse([S / 2 - r, cy - r, S / 2 + r, cy + r], fill=c3 + (255,)) if i == 0 else None
            d.rectangle([0, top + 40, S, top + 40 + i * 4], fill=tuple(int(v) for v in c2) + (255,)) if i > 2 else None
        for k in range(14):
            yy = 640 + k * k * 3
            d.line([0, yy, S, yy], fill=(255, 255, 255, 70), width=2)
        for k in range(-10, 11):
            d.line([S / 2 + k * 25, 640, S / 2 + k * 160, S], fill=(255, 255, 255, 60), width=2)
    else:  # pixels
        cell = 50
        for gy in range(0, S, cell):
            for gx in range(0, S, cell):
                if rng.random() < 0.28:
                    a = int(rng.integers(40, 200))
                    d.rectangle([gx + 4, gy + 4, gx + cell - 4, gy + cell - 4], fill=c3 + (a,))
    img = img.filter(ImageFilter.GaussianBlur(0.6))
    d = ImageDraw.Draw(img, "RGBA")
    bold = ImageFont.truetype(str(FONT_DIR / "Inter-Bold.ttf"), 92)
    reg = ImageFont.truetype(str(FONT_DIR / "Inter-Regular.ttf"), 46)
    d.rectangle([0, S - 230, S, S], fill=(0, 0, 0, 120))
    d.text((60, S - 205), title, font=bold, fill=(255, 255, 255, 255))
    d.text((64, S - 95), artist, font=reg, fill=(255, 255, 255, 220))
    img.save(path, quality=88)


def lrc(path: Path, lines: list[str], duration: float, start: float = 6.0):
    step = (duration - start - 6) / len(lines)
    with open(path, "w") as f:
        for i, line in enumerate(lines):
            t = start + i * step
            f.write(f"[{int(t // 60):02d}:{t % 60:05.2f}] {line}\n")


ALBUMS = [
    {
        "artist": "Kernel Panic Orchestra", "album": "Boot Sequence", "year": "2026",
        "colors": ((40, 10, 90), (230, 60, 120), (255, 196, 60)), "motif": "sun",
        "style": {"pad": "saw", "pad_cut": 1800, "arp": "square", "lead": "saw", "busy_bass": True, "melody_bars": (1, 2, 3), "scale": ["A4", "C5", "D5", "E5", "G5", "A5", "C6"]},
        "tracks": [
            ("Power On", 112, [("A2", "min"), ("F2", "maj"), ("C3", "maj"), ("G2", "maj")], 24,
             ["A light comes on, the fans begin to hum", "the kernel wakes and counts its memory", "one by one the drivers answer: here",
              "a shell appears and waits for you", "type something, anything at all", "the machine is listening"]),
            ("Page Fault Waltz", 96, [("D3", "min7"), ("G2", "maj"), ("C3", "maj7"), ("A2", "min")], 20,
             ["You reached for a page that wasn't there", "so the kernel went and found it", "quietly, while you weren't looking",
              "and handed it back as if nothing happened"]),
            ("Interrupt Handler", 124, [("E3", "min"), ("C3", "maj"), ("G2", "maj"), ("D3", "maj")], 26,
             ["A key is pressed, the world stops for a moment", "save everything, look, then carry on", "a thousand times a second",
              "nobody ever notices", "that's the whole idea"]),
            ("Halt", 88, [("F2", "maj7"), ("A2", "min7"), ("D3", "min7"), ("C3", "sus")], 14,
             ["Sync the disks", "say goodbye to every process", "the lights go out", "see you next boot"]),
        ],
    },
    {
        "artist": "The Pixel Choir", "album": "Low Resolution", "year": "2026",
        "colors": ((8, 60, 70), (20, 150, 140), (240, 250, 210)), "motif": "pixels",
        "style": {"pad": "tri", "pad_cut": 1200, "arp": "tri", "lead": "square", "busy_bass": False, "melody_bars": (0, 2), "scale": ["C5", "D5", "E5", "G5", "A5", "C6"]},
        "tracks": [
            ("Six Hundred Forty", 100, [("C3", "maj7"), ("A2", "min7"), ("F2", "maj7"), ("G2", "sus")], 20,
             ["Six hundred forty across", "four hundred eighty down", "every one of them a tiny lamp", "and every one of them is yours"]),
            ("Blue Green Red", 108, [("A2", "min"), ("E2", "min"), ("F2", "maj"), ("C3", "maj")], 22,
             ["Four bytes to a pixel", "blue first, then green, then red", "and one left over for nothing at all",
              "we never found out what it was for"]),
            ("Sixty Frames", 116, [("F2", "maj"), ("G2", "maj"), ("E2", "min"), ("A2", "min")], 22,
             ["Draw it, wait, draw it again", "sixty times a second", "the square moves and you believe it", "that's all a movie is"]),
        ],
    },
]


def main():
    for a in ALBUMS:
        folder = OUT / a["artist"] / f'{a["artist"]} - {a["album"]} ({a["year"]})'
        (folder / "lyrics").mkdir(parents=True, exist_ok=True)
        cover(folder / "cover.jpg", a["album"], a["artist"], a["colors"], a["motif"], sum(map(ord, a["album"])))
        for n, (title, bpm, prog, bars, lines) in enumerate(a["tracks"], 1):
            mp3 = folder / f"{n:02d} {title}.mp3"
            print(f"  {a['album']} / {n:02d} {title}", flush=True)
            audio = song(bpm, prog, bars, a["style"], seed=n * 101 + len(a["album"]))
            write_mp3(mp3, audio, {"title": title, "artist": a["artist"], "album": a["album"], "track": n, "year": a["year"]})
            lrc(folder / "lyrics" / f"{n:02d}_{title}.lrc", lines, len(audio) / RATE)
    print("music ready in", OUT)


if __name__ == "__main__":
    sys.exit(main())
