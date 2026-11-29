// Headless check of the whole pipeline the page uses: boot from the built
// disk (a throwaway copy), start lp-session (wland relay + lp), composite its
// window with wland's headless desktop over vsock + kwshm, take screenshots,
// and play a track (counting the sound that reaches the host).
//
//   deno run -A test-wayland.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { createKernel, fetchDistro, openDisk } from "unkernel/node";
import { createHeadless, encodePNG } from "wland/headless";
import type { ShmFile } from "unkernel";

const PORT = 7000;
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
mkdirSync("out", { recursive: true });

let sound = 0;
const vm = await createKernel({
	distro: await fetchDistro("alpine"),
	disks: [await openDisk("build/data.img", { snapshot: true })],
	memoryMiB: 2048,
	shm: true,
	sound: { onChunk: (c: { data: ArrayBufferView }) => { sound += c.data.byteLength; } },
});
log("booted");

const hl = await createHeadless({
	link: vm.vsock!.listen(PORT),
	buffers: {
		open: (h: { kind: string; id: number }) => vm.shm!.openId(h.id),
		read: (f: ShmFile, offset: number, dst: Uint8Array) => { dst.set(f.readSync(offset, dst.length)); },
		close: (f: ShmFile) => { void f.close(); },
	},
	width: 1280, height: 800,
} as never);

void vm.exec("sh", ["-c", "lp-session > /tmp/lp.log 2>&1"], { env: { LP_VSOCK_PORT: String(PORT) } });
const shot = async (name: string) => { writeFileSync(`out/${name}.png`, await encodePNG(hl.screenshot())); log(`out/${name}.png`); };
const guest = async (cmd: string) => (await vm.exec("sh", ["-c", cmd])).stdout.trim();

let win;
for (let i = 0; i < 240 && !(win = hl.windows()[0]); i++) await sleep(500);
if (!win) {
	log("no window after 120 s");
	console.log(await guest("tail -20 /tmp/lp.log; echo ---; cat /tmp/wlandr.log"));
	Deno.exit(1);
}
log("window:", JSON.stringify({ title: win.title, appId: win.appId, x: win.x, y: win.y, w: win.width, h: win.height }));
await sleep(6000);
await shot("wl-1-start");

// Open the first artist, its album, and play.
log("focused before:", hl.focused()?.title ?? "(none)");
hl.focus(win.key);
hl.click(win.x + 90, win.y + 81);
await sleep(800);
log("focused after click:", hl.focused()?.title ?? "(none)");
hl.press("ArrowRight");                 // expand the artist folder
await sleep(1500);
await shot("wl-1b-expanded");
hl.click(win.x + 110, win.y + 106);     // the album row under the artist
await sleep(600);
hl.press("Enter");                      // open it: tracklist
await sleep(2500);
await shot("wl-1c-album");
hl.press("Enter");                      // play the first track
for (let i = 0; i < 8; i++) { await sleep(1000); log(`sound bytes ${sound}`); if (sound > 200000) break; }
await shot("wl-2-playing");
hl.setMaximized(win.key, true);
await sleep(4000);
await shot("wl-3-maximized");
hl.press("ShiftLeft", "KeyM");
await sleep(4000);
await shot("wl-4-max-mode");
log(`sound bytes total: ${sound}`);
console.log(await guest("grep -v 'libEGL\\|EGL display' /tmp/lp.log | tail -8"));
Deno.exit(0);
