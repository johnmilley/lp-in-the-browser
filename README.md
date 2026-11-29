# lp in the browser

A showcase page for **[lp](https://github.com/johnmilley/Python-Music-Player)**, a PyQt5
desktop music player, running **unmodified** on real Linux inside a browser tab:

- [unkernel](https://github.com/pithings/unkernel) runs the Linux kernel (compiled to
  WebAssembly) with Alpine Linux on top.
- lp runs on it as on any Linux desktop: Python 3, PyQt5 (Qt for Wayland), `just_playback`
  for audio, `mutagen` for tags.
- [wland](https://github.com/pithings/wland), a Wayland compositor in WebAssembly, shows lp's
  window in the page. Pixels come straight from guest memory (kwshm); input goes back over vsock.
- Sound goes from the guest's sound device to Web Audio.

Visitors can **add their own music** (＋ Add music, or drop files and folders on the page):
the files are copied into the Linux machine, sorted into Artist/Album folders by their tags
(`guest/lp-import.py`), and get cover art from the files or from iTunes. Nothing is uploaded.

**Lyrics and artwork work** although the guest has no internet: `/etc/hosts` points LRCLIB
and iTunes at a small HTTPS forwarder in the guest (`guest/lp-net-proxy.py`, with a demo CA
only that VM trusts), which hands each request to the page as plain HTTP; the page fetches the
real URL (`site/src/net.ts`; both services allow cross-origin requests). lp runs unmodified.

Visitors click **Start lp**: the page downloads a prebuilt Linux disk (about 80 MB, cached by the
browser afterwards), boots, and lp's window appears after a few seconds. Nothing is stored:
every visit starts from a fresh copy of the disk.

## Building

Needs Node 22+, Deno 2, Python 3 with numpy, Pillow and mutagen, and `lame`.

```sh
npm install
npm run build:all     # all of the below
npm run serve         # http://localhost:8080 (any static server with HTTP Range support works)
```

| Step | Command | What it does |
| --- | --- | --- |
| inputs | `npm run prepare-inputs` | clones (or pulls) Python-Music-Player into `vendor/pmp`, extracts wland's arm64 relay to `build/wlandr`, copies the Alpine image to `site/public/distros/` |
| music | `npm run music` | generates the demo library in `music/`: two short albums of original synthesized music, with cover art and synced `.lrc` lyrics (no licensing questions) |
| disk | `npm run disk` | boots unkernel headlessly, installs Python, PyQt5 and lp's deps from Alpine (+ `just_playback` from pip), copies in lp, the relay and the music, slims it, and exports `site/public/disk/data.kwsparse.gz` (~4 min) |
| page | `npm run build` | the Vite site in `site/` → `dist/` |
| test | `npm test` | boots the built disk headlessly: runs lp under wland's headless compositor, opens an album, plays it and saves screenshots to `out/`; then checks lyrics/artwork access and the music importer (needs internet) |

GitHub Actions (`.github/workflows/pages.yml`) runs all of this and publishes `dist/` to
Pages, so re-running the workflow picks up the latest lp.

## How the disk stays small

`py3-qt5` pulls in Qt's X11 platform and with it Mesa and LLVM (~200 MB), GTK and
GStreamer. Under Wayland, Qt widgets draw in software into shared memory, so `build-disk.ts`
deletes those files. Qt's GUI library still links `libGLESv2` → Mesa's `libgallium` → LLVM,
and musl resolves every symbol at load time, so `libgallium` is replaced by a generated stub
that defines the same symbols (they're never called). The build `ldd`-checks everything lp
loads and fails if a library is missing. Result: about 240 MB on disk, 80 MB gzipped (GitHub Pages allows 100 MB per file).

## Limits

- Podcasts and radio stay offline: their feeds and streams come from arbitrary servers that
  mostly don't allow cross-origin requests. Lyrics and artwork work (see above).
- Added music lives in memory for the visit (up to 600 MB at a time); m4a/AAC files are
  imported, but `just_playback` may not play them: mp3, flac, ogg and wav are safest.
- Desktop browsers with JSPI: Chrome/Edge 137+, Firefox 153+, Safari 27+.
- The kernel runs on the page's main thread on hosts without cross-origin isolation (GitHub
  Pages); it's smooth enough for lp.

## Files

| File | What |
| --- | --- |
| `site/index.html`, `site/src/` | the page: boot, wland, sound, the intro and help cards |
| `build-disk.ts` | builds and exports the Linux disk |
| `test-wayland.ts` | headless end-to-end check of the same pipeline |
| `scripts/prepare.mjs` | fetches the inputs |
| `scripts/make-music.py` | the demo music generator |
| `serve.mjs` | a zero-dependency static server with Range support |
