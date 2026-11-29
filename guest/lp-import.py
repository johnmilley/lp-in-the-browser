#!/usr/bin/env python3
"""Organize music the page dropped into ~/Music/.incoming into lp's library.

For each audio file: read its tags (mutagen) and move it to
~/Music/<Artist>/<Artist> - <Album> (<Year>)/<NN Title.ext>. Images and .lrc
files travel with the audio from the same folder. An album without cover.jpg
gets its embedded artwork, or else a cover from the iTunes Search API (reached
through lp-net-proxy). Prints one JSON summary line.
"""
import json
import re
import shutil
import sys
import urllib.parse
import urllib.request
from pathlib import Path

import mutagen

MUSIC = Path.home() / "Music"
INCOMING = MUSIC / ".incoming"
AUDIO = {".mp3", ".flac", ".m4a", ".mp4", ".ogg", ".oga", ".opus", ".wav", ".aac"}
SIDECAR = {".jpg", ".jpeg", ".png", ".lrc", ".txt"}


def clean(s: str) -> str:
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]', "_", s).strip().strip(".")
    return s[:120] or "Unknown"


def first(tags, *keys):
    if not tags:
        return ""
    for k in keys:
        v = tags.get(k)
        if v:
            v = v[0] if isinstance(v, list) else v
            v = getattr(v, "text", v)
            v = v[0] if isinstance(v, list) else v
            if str(v).strip():
                return str(v).strip()
    return ""


def read(path: Path):
    try:
        f = mutagen.File(path, easy=True)
    except Exception:
        f = None
    tags = f.tags if f else None
    artist = first(tags, "albumartist", "artist") or path.parent.parent.name or "Unknown Artist"
    album = first(tags, "album") or (path.parent.name if path.parent != INCOMING else "Added music")
    title = first(tags, "title") or path.stem
    year = (first(tags, "date", "year") or "")[:4]
    num = first(tags, "tracknumber").split("/")[0]
    return artist, album, title, year, int(num) if num.isdigit() else 0


def embedded_art(path: Path):
    try:
        f = mutagen.File(path)
    except Exception:
        return None
    if f is None:
        return None
    pics = getattr(f, "pictures", None)  # FLAC
    if pics:
        return pics[0].data
    tags = getattr(f, "tags", None)
    if tags is None:
        return None
    for k in list(tags.keys()):  # MP3: APIC frames
        if str(k).startswith("APIC"):
            return tags[k].data
    if "covr" in tags:  # MP4
        return bytes(tags["covr"][0])
    return None


def itunes_cover(artist: str, album: str):
    q = urllib.parse.urlencode({"term": f"{artist} {album}", "entity": "album", "limit": 1})
    try:
        with urllib.request.urlopen(f"https://itunes.apple.com/search?{q}", timeout=20) as r:
            results = json.load(r).get("results", [])
        if not results:
            return None
        url = results[0].get("artworkUrl100", "").replace("100x100", "1000x1000")
        with urllib.request.urlopen(url, timeout=30) as r:
            return r.read()
    except Exception:
        return None


def main():
    files = [p for p in INCOMING.rglob("*") if p.is_file()]
    albums: dict[Path, dict] = {}
    moved = 0
    for p in sorted(files):
        if p.suffix.lower() not in AUDIO:
            continue
        artist, album, title, year, num = read(p)
        folder = MUSIC / clean(artist) / clean(f"{artist} - {album}" + (f" ({year})" if year else ""))
        folder.mkdir(parents=True, exist_ok=True)
        name = clean((f"{num:02d} " if num else "") + title) + p.suffix.lower()
        shutil.move(str(p), folder / name)
        moved += 1
        a = albums.setdefault(folder, {"artist": artist, "album": album, "first": folder / name, "sources": set()})
        a["sources"].add(p.parent)
    covers = fetched = 0
    for folder, a in albums.items():
        for src in a["sources"]:  # images and lyrics that came with the audio
            for side in src.iterdir() if src.exists() else []:
                if side.is_file() and side.suffix.lower() in SIDECAR:
                    dest = folder / ("lyrics" if side.suffix.lower() == ".lrc" else "") / side.name
                    dest.parent.mkdir(exist_ok=True)
                    shutil.move(str(side), dest)
        cover = folder / "cover.jpg"
        if not cover.exists():
            imgs = sorted(folder.glob("*.[jJpP][pPnN][gG]")) + sorted(folder.glob("*.jpeg"))
            named = [i for i in imgs if re.search(r"cover|folder|front", i.stem, re.I)]
            if named or imgs:
                shutil.copy(str((named or imgs)[0]), cover)
            elif data := embedded_art(a["first"]):
                cover.write_bytes(data)
            elif data := itunes_cover(a["artist"], a["album"]):
                cover.write_bytes(data)
                fetched += 1
        covers += cover.exists()
    shutil.rmtree(INCOMING, ignore_errors=True)
    print(json.dumps({"tracks": moved, "albums": len(albums), "covers": covers, "fetched": fetched,
                      "skipped": len(files) - moved - sum(1 for f in files if f.suffix.lower() in SIDECAR)}))


if __name__ == "__main__":
    sys.exit(main())
