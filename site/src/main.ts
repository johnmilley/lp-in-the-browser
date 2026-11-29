// The showcase page: boots Alpine Linux (unkernel) from a prebuilt disk that
// has Python, PyQt5, lp and a demo library, starts lp under wland's relay, and
// composites its Wayland window into #desktop. Sound: the guest's ALSA → Web Audio.
import "./style.css";
import { checkSupport, createAudioOut, createKernel, fetchRoutes, type KernelHandle, type ShmFile } from "unkernel";
import { createStreamLink, createWland, type Wland } from "wland/client";
import { onlineRoutes } from "./net.ts";

const PORT = 7000; // vsock port lp-session's relay dials (wlandr --link vsock:2:PORT)
const base = document.baseURI;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const intro = $("intro"), loading = $("loading"), help = $("help");
const stageText = $("stage-text"), stageDetail = $("stage-detail"), meter = $("meter"), status = $("status");
const restartBtn = $<HTMLButtonElement>("restart");
// Sound. iOS mutes Web Audio with the silent switch unless the page says it plays media.
const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
if (session) { try { session.type = "playback"; } catch { /* older Safari */ } }
const soundBtn = $<HTMLButtonElement>("sound");
const audio = createAudioOut({ onChange: (state) => { soundBtn.hidden = state !== "waiting"; } });
soundBtn.onclick = () => audio.resume();
// Taps and keys inside lp's window go to wland, which may keep them from the document, where
// unkernel listens for the gesture browsers need before sound: catch them first, on window.
for (const ev of ["pointerdown", "pointerup", "touchend", "click", "keydown"]) {
	addEventListener(ev, () => { if (audio.state === "waiting" || audio.stats().state !== "running") audio.resume(); }, { capture: true });
}
let vm: KernelHandle | undefined;
let wl: Wland | undefined;
let running = false;

function stage(text: string, detail = "", progress?: number) {
	intro.hidden = true;
	loading.hidden = false;
	stageText.textContent = text;
	stageDetail.textContent = detail;
	if (progress !== undefined) meter.style.width = `${Math.round(progress * 100)}%`;
}
function fail(title: string, detail: string) {
	loading.hidden = true;
	intro.hidden = false;
	$("start").hidden = true;
	const u = $("unsupported");
	u.hidden = false;
	u.textContent = `${title} ${detail}`;
}

$("help-btn").onclick = () => { help.hidden = !help.hidden; };
$("help-close").onclick = () => { help.hidden = true; };

// The disk template, with progress (about 80 MB; the browser's HTTP cache keeps it for next time).
async function download(url: string): Promise<Uint8Array> {
	const res = await fetch(url);
	if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
	const total = Number(res.headers.get("content-length")) || 0;
	const chunks: Uint8Array[] = [];
	let got = 0;
	const reader = res.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		got += value.length;
		stage("Downloading the Linux disk…", total ? `${(got / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB` : `${(got / 1048576).toFixed(0)} MB`, total ? got / total : undefined);
	}
	const out = new Uint8Array(got);
	let at = 0;
	for (const c of chunks) { out.set(c, at); at += c.length; }
	return out;
}

/** lp-session: wland's relay, then lp. Resolves when lp exits. */
async function runLp() {
	if (!vm) return;
	running = true;
	restartBtn.hidden = true;
	status.textContent = "Starting lp…";
	const r = await vm.exec("sh", ["-c", "lp-session > /tmp/lp.log 2>&1"], { env: { LP_VSOCK_PORT: String(PORT) } }).catch((e) => ({ exitCode: -1, stderr: String(e) }));
	running = false;
	status.textContent = `lp exited (${r.exitCode})`;
	restartBtn.hidden = false;
}
restartBtn.onclick = () => void runLp();

async function start() {
	audio.resume(); // this click is the gesture browsers want before sound
	const support = await checkSupport();
	if (!support.ok) {
		fail("This browser can't run it yet:", "it needs Chrome or Edge 137+, Firefox 153+ or Safari 27+. " + support.problems.join(" "));
		return;
	}
	let template: Uint8Array;
	try {
		template = await download(new URL("disk/data.kwsparse.gz", base).href);
	} catch (e) {
		fail("Couldn't download the disk.", String(e));
		return;
	}
	stage("Booting Linux…", "the kernel, then Alpine", 1);
	try {
		vm = await createKernel({
			distro: new URL("distros/alpine.erofs", base).href,
			// A fresh copy of the prebuilt disk in memory on each visit ("snapshot"): nothing is stored.
			disks: [{ kind: "data", template, name: "lp-demo", mode: "snapshot", size: 4 << 30 }],
			memoryMiB: 1536,
			// Lyrics and artwork: the guest's HTTPS to LRCLIB and iTunes comes here (see net.ts).
			net: fetchRoutes(undefined, onlineRoutes()),
			shm: true,
			sound: audio,
		});
	} catch (e) {
		fail("Linux didn't start.", String(e));
		return;
	}
	void vm.exited.then((x) => { status.textContent = `Linux stopped (${x.kind})`; restartBtn.hidden = true; });

	// Show the guest's Wayland windows: pixels are read straight from guest memory (kwshm).
	const shm = vm.shm!;
	wl = await createWland({
		container: $("desktop"),
		link: createStreamLink(vm.vsock!.listen(PORT)),
		dnd: false, // drops on the desktop are the page's: they add music
		buffers: {
			open: (h) => shm.openId((h as { id: number }).id),
			read: async (f: ShmFile, offset, dst) => { dst.set(f.inPlace ? f.readSync(offset, dst.length) : await f.read(offset, dst.length)); },
			view: (f: ShmFile, offset, length) => (f.inPlace ? f.views(offset, length) : null),
			close: (f: ShmFile) => { void f.close(); },
		},
		onWindowsChange() {
			const w = wl?.windows()[0];
			if (!w) return;
			if (!w.maximized) w.setMaximized(true); // lp fills the page
			if (!loading.hidden) {
				loading.hidden = true;
				status.textContent = "lp is running · press ? for tips";
				addBtn.hidden = false;
				if (!localStorage.getItem("lp-demo:helped")) { help.hidden = false; localStorage.setItem("lp-demo:helped", "1"); }
			}
		},
	});
	stage("Starting lp…", "Python and Qt are loading (the first window takes a few seconds)", 1);
	void runLp();
}

$("start").onclick = () => void start();

// ---- Add music: files go into the guest's ~/Music/.incoming, then lp-import sorts them into
// Artist/Album folders by their tags and finds cover art. lp's library view updates by itself.
const addBtn = $<HTMLButtonElement>("add-music");
const pickFiles = $<HTMLInputElement>("pick-files");
const pickFolder = $<HTMLInputElement>("pick-folder");
const addMenu = $("add-menu");
const MUSIC_EXT = /\.(mp3|flac|m4a|mp4|ogg|oga|opus|wav|aac|jpe?g|png|lrc|txt)$/i;
addBtn.onclick = () => { addMenu.hidden = !addMenu.hidden; };
addEventListener("pointerdown", (e) => { if (!addMenu.hidden && !(e.target as HTMLElement).closest(".add-wrap")) addMenu.hidden = true; }, { capture: true });
$("add-files").onclick = () => { addMenu.hidden = true; pickFiles.click(); };
$("add-folder").onclick = () => { addMenu.hidden = true; pickFolder.click(); };
pickFiles.onchange = () => { void addMusic([...(pickFiles.files ?? [])].map((f) => ({ file: f, path: f.name }))); pickFiles.value = ""; };
pickFolder.onchange = () => { void addMusic([...(pickFolder.files ?? [])].map((f) => ({ file: f, path: f.webkitRelativePath || f.name }))); pickFolder.value = ""; };

let importing = false;
async function addMusic(items: Array<{ file: File; path: string }>) {
	items = items.filter((i) => MUSIC_EXT.test(i.path));
	if (!vm || importing || !items.length) { if (vm && !items.length) toast("No music files there (mp3, flac, m4a, ogg, wav)."); return; }
	importing = true;
	const total = items.reduce((n, i) => n + i.file.size, 0);
	if (total > 600 << 20) { toast("That's more than 600 MB. Try fewer albums at a time: everything is kept in memory."); importing = false; return; }
	let done = 0;
	try {
		for (const [n, { file, path }] of items.entries()) {
			toast(`Adding music… ${n + 1} of ${items.length}`, 0);
			const dest = ".incoming/" + path.split("/").map((s) => s.replace(/^\.+/, "_")).join("/");
			const r = await vm.exec("sh", ["-c", 'mkdir -p "$(dirname "$HOME/Music/$1")" && cat > "$HOME/Music/$1"', "sh", dest], { input: new Uint8Array(await file.arrayBuffer()) });
			if (r.exitCode !== 0) throw new Error(r.stderr || `exit ${r.exitCode}`);
			done += file.size;
		}
		toast("Sorting into albums and finding cover art…", 0);
		const r = await vm.exec("lp-import", [], { signal: AbortSignal.timeout(180000) });
		const res = JSON.parse(r.stdout.trim().split("\n").pop() || "{}");
		toast(res.tracks ? `Added ${res.tracks} track${res.tracks === 1 ? "" : "s"} in ${res.albums} album${res.albums === 1 ? "" : "s"}${res.fetched ? ` (${res.fetched} cover${res.fetched === 1 ? "" : "s"} found online)` : ""}. They're in the Music library.` : "No playable music in those files.", 7000);
	} catch (e) {
		toast(`Couldn't add that music: ${String(e).slice(0, 160)}`, 8000);
	} finally {
		importing = false;
	}
	void done;
}

// Drag and drop anywhere on the page (folders too, where the browser allows).
async function filesFromDrop(dt: DataTransfer): Promise<Array<{ file: File; path: string }>> {
	const out: Array<{ file: File; path: string }> = [];
	const walk = async (entry: FileSystemEntry, prefix: string): Promise<void> => {
		if (entry.isFile) {
			const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
			out.push({ file, path: prefix + file.name });
		} else if (entry.isDirectory) {
			const reader = (entry as FileSystemDirectoryEntry).createReader();
			for (;;) {
				const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
				if (!batch.length) break;
				for (const e of batch) await walk(e, prefix + entry.name + "/");
			}
		}
	};
	const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => !!e);
	if (entries.length) for (const e of entries) await walk(e, "");
	else for (const f of dt.files) out.push({ file: f, path: f.name });
	return out;
}
const dropZone = $("drop");
addEventListener("dragover", (e) => { if (!vm || !e.dataTransfer?.types.includes("Files")) return; e.preventDefault(); dropZone.hidden = false; }, { capture: true });
addEventListener("dragleave", (e) => { if (!e.relatedTarget) dropZone.hidden = true; }, { capture: true });
addEventListener("drop", (e) => {
	dropZone.hidden = true;
	if (!vm || !e.dataTransfer?.types.includes("Files")) return;
	e.preventDefault();
	e.stopPropagation();
	void filesFromDrop(e.dataTransfer).then(addMusic);
}, { capture: true });

const toastEl = $("toast");
let toastTimer = 0;
function toast(msg: string, ms = 4000) {
	toastEl.textContent = msg;
	toastEl.hidden = false;
	clearTimeout(toastTimer);
	if (ms) toastTimer = window.setTimeout(() => { toastEl.hidden = true; }, ms);
}
(window as unknown as { demo: unknown }).demo = { audio, addMusic, get vm() { return vm; }, get wl() { return wl; }, get running() { return running; } };
