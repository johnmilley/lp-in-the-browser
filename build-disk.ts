// Build the demo's data disk: Alpine + PyQt5 (Wayland) + lp + its Python deps
// + wland's relay + the demo music library, then export it as the gzipped
// kwsparse template the page seeds its disk from.
//
//   deno run -A build-disk.ts            # update build/data.img, export site/public/disk/data.kwsparse.gz
//   deno run -A build-disk.ts --reuse    # keep build/data.img (quicker, for experiments)
//
// Needs: vendor/pmp (git clone of Python-Music-Player), music/ (scripts/make-music.py),
// build/wlandr (extracted from the wland package; see README).
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { gzipSync } from "node:zlib";
import {
	bundledBoot, createImageFromKwsparse, createKernel, directBackend, encodeKwsparse, fetchDistro,
	loadKernelModule, nodeFs, openDisk,
} from "unkernel/node";

const IMG = "build/data.img";
const OUT = "site/public/disk/data.kwsparse.gz";
const t0 = Date.now();
const log = (...a: unknown[]) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s]`, ...a);

for (const need of ["vendor/pmp/src/app.py", "music", "build/wlandr"]) {
	if (!existsSync(need)) throw new Error(`missing ${need} (see README)`);
}
// Fresh by default: re-running the slim step on an already slimmed disk is fragile. --reuse for quick experiments.
if (!Deno.args.includes("--reuse")) rmSync(IMG, { force: true });
if (!existsSync(IMG)) {
	mkdirSync("build", { recursive: true });
	const mod = await loadKernelModule(readFileSync("node_modules/unkernel/dist/unkernel.wasm"));
	const r = await createImageFromKwsparse(IMG, bundledBoot(mod).datadisk!);
	log(`created ${IMG} (${r.size >> 20} MiB)`);
}

const vm = await createKernel({
	distro: await fetchDistro("alpine"),
	disks: [await openDisk(IMG)],
	memoryMiB: 3072,
	net: directBackend(),
	mounts: { "/host": { fs: nodeFs("."), readOnly: true } },
});
log("booted");

async function sh(label: string, script: string, user = "root") {
	const s = Date.now();
	const r = await vm.exec("sh", ["-c", "set -e\n" + script], { user, signal: AbortSignal.timeout(1_800_000) });
	log(`${label}: exit ${r.exitCode} (${((Date.now() - s) / 1000).toFixed(0)}s)`);
	const tail = (r.stdout + r.stderr).trim().split("\n").slice(r.exitCode ? -40 : -8).join("\n");
	if (tail) console.log(tail.replace(/^/gm, "    "));
	if (r.exitCode !== 0) { await vm.stop(); Deno.exit(1); }
	return r;
}

await sh("packages", `
grep -q /community /etc/apk/repositories || { m=$(grep -m1 '/main$' /etc/apk/repositories); echo "\${m%/main}/community" >> /etc/apk/repositories; }
apk update -q
apk add -q --no-progress python3 py3-qt5 qt5-qtwayland qt5-qtsvg py3-mutagen py3-requests py3-certifi py3-cffi font-dejavu
apk add -q --no-progress --virtual .build build-base python3-dev py3-pip openssl   # removed again after "slim"
python3 -c 'import just_playback, tinytag' 2>/dev/null || pip install -q --break-system-packages --no-cache-dir just_playback tinytag
python3 -c 'import just_playback, tinytag, mutagen, PyQt5.QtWidgets, PyQt5.QtSvg; print("python deps ok")'
ls /usr/lib/qt5/plugins/platforms/ | tr '\\n' ' '`);

// lp's online services (LRCLIB lyrics, iTunes artwork) through the page: a demo CA only this
// VM trusts, a certificate for those hosts, /etc/hosts → 127.0.0.1, and guest/lp-net-proxy.py.
const NET_HOSTS = ["lrclib.net", "itunes.apple.com", ...[1, 2, 3, 4, 5].map((n) => `is${n}-ssl.mzstatic.com`)];
await sh("online services", `
mkdir -p /opt/lp-net && cd /opt/lp-net
if [ ! -f leaf.pem ]; then
	openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -subj "/CN=lp-in-the-browser demo CA (this VM only)" \
		-addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign -keyout ca.key -out ca.pem 2>/dev/null
	openssl req -newkey rsa:2048 -nodes -subj "/CN=lp-net-proxy" -keyout leaf.key -out leaf.csr 2>/dev/null
	printf 'subjectAltName=%s\nextendedKeyUsage=serverAuth\n' "${NET_HOSTS.map((h) => "DNS:" + h).join(",")}" > ext
	openssl x509 -req -in leaf.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 3650 -extfile ext -out leaf.pem 2>/dev/null
	rm -f ca.key leaf.csr ext ca.srl
fi
chmod 644 leaf.pem ca.pem && chmod 600 leaf.key
for bundle in /etc/ssl/certs/ca-certificates.crt "$(python3 -c 'import certifi; print(certifi.where())')"; do
	f=$(readlink -f "$bundle")
	grep -q "lp-in-the-browser demo CA" "$f" 2>/dev/null || { printf '\n# lp-in-the-browser demo CA (this VM only)\n' >> "$f"; cat ca.pem >> "$f"; }
done
for h in ${NET_HOSTS.join(" ")}; do grep -q " $h\$" /etc/hosts || echo "127.0.0.1 $h" >> /etc/hosts; done
install -m 755 /host/guest/lp-net-proxy.py /usr/local/bin/lp-net-proxy
install -m 755 /host/guest/lp-import.py /usr/local/bin/lp-import
openssl verify -CAfile /etc/ssl/certs/ca-certificates.crt leaf.pem`);

// py3-qt5 pulls in Qt's X11 platform, which brings Mesa + LLVM (~200 MB), GTK,
// GStreamer and more. lp under Wayland draws widgets in software over shm, so
// none of that is loaded: drop their files (the apk database still lists them;
// fine for a demo image), and the PyQt5 modules lp doesn't import.
await sh("slim", `
# Qt's GUI library links libGLESv2 and libEGL, which link Mesa's libgallium, which links LLVM.
# musl resolves every symbol at load, so swap libgallium for a stub that defines the same
# symbols (never called: lp draws through shm), and LLVM can go.
g=$(ls /usr/lib/libgallium-*.so 2>/dev/null | head -1)
if [ -n "$g" ] && [ "$(stat -c %s "$g")" -gt 1000000 ]; then
	users=$(scanelf -nqR /usr/lib 2>/dev/null | grep "$(basename "$g")" | awk '{print $2}' | grep -v "^$g$")
	need=$(for u in $users; do nm -D --undefined-only "$u" | awk '{print $NF}'; done | sed 's/@.*//' | sort -u)
	# Defined symbols from nm (readelf's columns shift on arm64's [VARIANT_PCS] lines); TLS ones from readelf.
	readelf --dyn-syms -W "$g" | grep ' TLS ' | awk '{print $NF}' | sed 's/@.*//' | sort -u > /tmp/gtls
	nm -D --defined-only -S "$g" | sed 's/@.*//' > /tmp/gsyms
	echo "$need" | grep -v '^$' | while read -r sym; do
		line=$(grep -m1 " $sym$" /tmp/gsyms) || continue
		set -- $line
		if [ $# -eq 4 ]; then size=$(printf %d "0x$2"); type=$3; else size=8; type=$2; fi
		[ "$size" -gt 0 ] || size=8
		if grep -qx "$sym" /tmp/gtls; then echo "__thread char $sym[$size];"
		else case $type in T|t|W|w|i) echo "void $sym(void) {}" ;; *) echo "char $sym[$size];" ;; esac; fi
	done > /tmp/gstub.c
	echo "stub: $(wc -l < /tmp/gstub.c) symbols for: $users"
	grep glapi_tls /tmp/gstub.c || echo "(no glapi_tls in stub)"
	gcc -shared -fPIC -O1 -o /tmp/gstub.so /tmp/gstub.c -Wl,-soname,"$(basename "$g")"
	gname=$g
fi
for p in llvm22-libs mesa mesa-dri-gallium spirv-tools gtk+3.0 gdk-pixbuf libglycin glycin-image-rs glycin-svg \\
         gst-plugins-base gstreamer qt5-qtlocation libqt5designer qt5-qtdeclarative qt5-qtmultimedia qt5-qtwebchannel qt5-qtsensors \\
         cups-libs xdg-utils file libmagic shared-mime-info adwaita-icon-theme hicolor-icon-theme; do
	apk info -e "$p" >/dev/null 2>&1 || continue
	apk info -qL "$p" 2>/dev/null | while read -r f; do if [ -n "$f" ]; then rm -f "/$f"; fi; done || true
done
[ -n "\${gname:-}" ] && install -m 755 /tmp/gstub.so "$gname"
rm -rf /usr/lib/dri /usr/lib/gbm /usr/lib/xorg
apk del -q .build
cd /usr/lib/python3*/site-packages/PyQt5
for m in QtQuick QtQuickWidgets QtQml QtDesigner QtLocation QtPositioning QtMultimedia QtMultimediaWidgets QtWebChannel QtSensors QtSql QtTest QtXmlPatterns QtBluetooth QtNfc QtRemoteObjects QtSerialPort QtTextToSpeech QtHelp QtOpenGL QtX11Extras QtPrintSupport; do rm -f $m.*.so $m.pyi; done
rm -rf /usr/lib/qt5/qml /usr/lib/qt5/plugins/designer /usr/lib/qt5/plugins/sqldrivers /usr/lib/qt5/plugins/geoservices /usr/lib/qt5/plugins/position /usr/lib/qt5/plugins/mediaservice /usr/lib/qt5/plugins/audio /usr/lib/qt5/plugins/playlistformats /usr/lib/qt5/plugins/printsupport
find /usr/share/fonts -name '*.ttf' ! -name 'DejaVuSans.ttf' ! -name 'DejaVuSans-Bold.ttf' -delete
rm -rf /usr/share/doc /usr/share/man /usr/share/gtk-doc /usr/share/locale /usr/lib/python3*/test /usr/include
# Check that what lp loads still has every library it needs.
missing=$(for f in /usr/lib/libGLESv2.so.2 /usr/lib/libEGL.so.1 /usr/lib/qt5/plugins/platforms/libqwayland-generic.so /usr/lib/qt5/plugins/wayland-shell-integration/*.so \\
	/usr/lib/qt5/plugins/imageformats/*.so /usr/lib/qt5/plugins/iconengines/*.so \\
	/usr/lib/python3*/site-packages/PyQt5/Qt{Core,Gui,Widgets,Svg,Network}.*.so; do ldd "$f" 2>&1 | grep 'not found' | sed "s|^|$f: |"; done | sort -u)
[ -z "$missing" ] || { echo "MISSING LIBRARIES:"; echo "$missing"; exit 1; }
du -sh /usr/lib /usr/share 2>/dev/null`);

await sh("lp, relay, music, settings", `
install -m 755 /host/build/wlandr /usr/local/bin/wlandr
rm -rf /opt/lp && cp -r /host/vendor/pmp/src /opt/lp
rm -rf /home/user/Music && cp -r /host/music /home/user/Music
mkdir -p /home/user/.config/lp
cat > /home/user/.config/lp/music-player.conf <<'EOF'
[General]
library_root=/home/user/Music
dark_mode=true
mode=music

[hints]
show_tips=false
EOF
chown -R user:user /home/user/Music /home/user/.config
cat > /usr/local/bin/lp-session <<'EOF'
#!/bin/sh
# Start wland's relay (it connects to the page over vsock), then lp on it.
export XDG_RUNTIME_DIR=/tmp/xdg-$(id -u)
mkdir -p "$XDG_RUNTIME_DIR" && chmod 700 "$XDG_RUNTIME_DIR"
rm -f "$XDG_RUNTIME_DIR"/wayland-*
# HTTPS for lyrics and artwork, answered by the page (see /usr/local/bin/lp-net-proxy).
sudo -n /usr/local/bin/lp-net-proxy > /tmp/lp-net.log 2>&1 &
wlandr --link vsock:2:\${LP_VSOCK_PORT:-7000} --buffers kwshm --display wayland-0 > /tmp/wlandr.log 2>&1 &
for i in $(seq 100); do [ -S "$XDG_RUNTIME_DIR/wayland-0" ] && break; sleep 0.1; done
export WAYLAND_DISPLAY=wayland-0 QT_QPA_PLATFORM=wayland QT_WAYLAND_DISABLE_WINDOWDECORATION=1
cd /opt/lp
exec python3 app.py
EOF
chmod 755 /usr/local/bin/lp-session
python3 -m compileall -q /opt/lp || true
du -sh /opt/lp /home/user/Music`);

await sh("tidy", `
rm -rf /var/cache/apk/* /root/.cache /home/user/.cache /tmp/*
sync
# Zero the free space, so deleted files' old blocks don't end up in the template.
dd if=/dev/zero of=/data/.zero bs=1M 2>/dev/null || true
sync; rm -f /data/.zero; sync
df -h /data | tail -1`);

await vm.sync();
await vm.stop();
log("stopped");

// Export: every non-zero 4 KiB block of the image, as a gzipped kwsparse template.
const size = statSync(IMG).size;
const fd = openSync(IMG, "r");
const blocks: Array<[number, Uint8Array]> = [];
const buf = new Uint8Array(4096);
for (let i = 0; i < size / 4096; i++) {
	readSync(fd, buf, 0, 4096, i * 4096);
	if (buf.some((b) => b !== 0)) blocks.push([i, buf.slice()]);
}
closeSync(fd);
const raw = encodeKwsparse({ size, blockSize: 4096, blocks });
mkdirSync("site/public/disk", { recursive: true });
const gz = gzipSync(raw, { level: 9 });
writeFileSync(OUT, gz);
log(`exported ${OUT}: ${blocks.length} blocks (${(raw.length / 1048576).toFixed(0)} MiB raw, ${(gz.length / 1048576).toFixed(1)} MiB gzipped), disk ${Math.round(size / 1048576)} MiB`);
Deno.exit(0);
