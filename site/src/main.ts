// The showcase page: boots Alpine Linux (unkernel) from a prebuilt disk that
// has Python, PyQt5, lp and a demo library, starts lp under wland's relay, and
// composites its Wayland window into #desktop. Sound: the guest's ALSA → Web Audio.
import "./style.css";
import { checkSupport, createAudioOut, createKernel, type KernelHandle, type ShmFile } from "unkernel";
import { createStreamLink, createWland, type Wland } from "wland/client";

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

// The disk template, with progress (77 MB; the browser's HTTP cache keeps it for next time).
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
				if (!localStorage.getItem("lp-demo:helped")) { help.hidden = false; localStorage.setItem("lp-demo:helped", "1"); }
			}
		},
	});
	stage("Starting lp…", "Python and Qt are loading (the first window takes a few seconds)", 1);
	void runLp();
}

$("start").onclick = () => void start();
(window as unknown as { demo: unknown }).demo = { audio, get vm() { return vm; }, get wl() { return wl; }, get running() { return running; } };
