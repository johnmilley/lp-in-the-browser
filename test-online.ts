// Headless check of lyrics/artwork access and "Add music": boots the built disk with the
// page's network routes (real internet via this process's fetch), checks that HTTPS to
// LRCLIB and iTunes works through lp-net-proxy with both requests (certifi) and urllib,
// then imports a tagged MP3 with no cover and expects lp-import to find one online.
//
//   deno run -A test-online.ts
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createKernel, fetchDistro, fetchRoutes, openDisk } from "unkernel/node";
import { onlineRoutes } from "./site/src/net.ts";

const log = (...a: unknown[]) => console.log(...a);
let failed = 0;
const check = (ok: boolean, what: string, detail = "") => { log(`${ok ? "✓" : "✗"} ${what}${detail ? ": " + detail : ""}`); if (!ok) failed++; };

const vm = await createKernel({
	distro: await fetchDistro("alpine"),
	disks: [await openDisk("build/data.img", { snapshot: true })],
	memoryMiB: 1024,
	net: fetchRoutes(undefined, onlineRoutes(fetch)),
});
const sh = async (cmd: string, user?: string, input?: Uint8Array) => {
	const r = await vm.exec("sh", ["-c", cmd], { user, input, signal: AbortSignal.timeout(120000) });
	return (r.stdout + r.stderr).trim();
};
void vm.exec("sh", ["-c", "sudo -n /usr/local/bin/lp-net-proxy > /tmp/lp-net.log 2>&1"]);
await new Promise((r) => setTimeout(r, 2500));

const lyr = await sh(`python3 -c "import requests; r = requests.get('https://lrclib.net/api/get', params={'artist_name': 'Radiohead', 'track_name': 'Creep'}, timeout=30); print(r.status_code, bool(r.json().get('syncedLyrics') or r.json().get('plainLyrics')))"`);
check(lyr === "200 True", "LRCLIB lyrics with requests (certifi)", lyr);
const itn = await sh(`python3 -c "import json, urllib.request; print(len(json.load(urllib.request.urlopen('https://itunes.apple.com/search?term=pablo+honey&entity=album&limit=1', timeout=30))['results']))"`);
check(itn === "1", "iTunes search with urllib (system CAs)", itn);

// A tagged MP3 by a real band, with no artwork, as if dropped on the page.
const tmp = mkdtempSync("/tmp/lp-test-");
execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=3", "-metadata", "artist=Radiohead", "-metadata", "album=Pablo Honey",
	"-metadata", "title=Creep", "-metadata", "track=2", "-metadata", "date=1993", "-y", `${tmp}/x.mp3`]);
await sh('mkdir -p "$HOME/Music/.incoming/My Rips" && cat > "$HOME/Music/.incoming/My Rips/creep.mp3"', undefined, readFileSync(`${tmp}/x.mp3`));
const imp = await sh("lp-import");
log("  lp-import:", imp);
const res = JSON.parse(imp.split("\n").pop() || "{}");
check(res.tracks === 1 && res.fetched === 1, "import sorts the track and fetches its cover online");
const tree = await sh('cd ~/Music && find Radiohead -type f | sort; [ -d .incoming ] && echo "(.incoming left)"; file=$(find Radiohead -name cover.jpg); [ -n "$file" ] && head -c 3 "$file" | od -An -tx1');
log(tree.replace(/^/gm, "  "));
check(/Radiohead - Pablo Honey \(1993\)\/02 Creep\.mp3/.test(tree) && /ff d8 ff/.test(tree), "Radiohead/Radiohead - Pablo Honey (1993)/{02 Creep.mp3, cover.jpg (JPEG)}");

await vm.stop();
log(failed ? `FAILED: ${failed}` : "PASSED");
Deno.exit(failed ? 1 : 0);
