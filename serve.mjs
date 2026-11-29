#!/usr/bin/env node
// A zero-dependency static file server for Terminal Lab, for classrooms
// without internet or a web host:
//
//   node serve.mjs [dir] [--port 8080] [--host 0.0.0.0]
//
// dir defaults to the folder this file is in (so a copy of the built site with
// serve.mjs inside it runs with just `node serve.mjs`). It answers HTTP Range
// requests, which the lab needs for the Linux disk image (python's http.server
// does not), and serves .wasm as application/wasm.
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args.splice(i, 2)[1] : def; };
const port = Number(opt("--port", process.env.PORT ?? 8080));
const host = opt("--host", "0.0.0.0");
const here = fileURLToPath(new URL(".", import.meta.url));
const exists = (f) => { try { return statSync(f).isFile(); } catch { return false; } };
// No dir given: the build (dist/) when run from the project folder, else this folder.
const root = resolve(args[0] ?? (exists(join(here, "dist", "index.html")) ? join(here, "dist") : here));

const TYPES = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
	".wasm": "application/wasm", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
	".woff2": "font/woff2", ".woff": "font/woff", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
	".md": "text/markdown; charset=utf-8", ".erofs": "application/octet-stream",
};

createServer((req, res) => {
	let path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
	if (path.endsWith("/")) path += "index.html";
	const file = normalize(join(root, path));
	if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403).end(); return; }
	let st;
	try { st = statSync(file); if (!st.isFile()) throw 0; } catch { res.writeHead(404, { "content-type": "text/plain" }).end("Not found"); return; }

	const headers = {
		"content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
		"accept-ranges": "bytes",
		"cache-control": path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
		"last-modified": st.mtime.toUTCString(),
	};
	const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
	if (range) {
		let start = range[1] === "" ? st.size - Number(range[2]) : Number(range[1]);
		let end = range[1] === "" || range[2] === "" ? st.size - 1 : Math.min(Number(range[2]), st.size - 1);
		if (start < 0) start = 0;
		if (start > end || start >= st.size) { res.writeHead(416, { "content-range": `bytes */${st.size}` }).end(); return; }
		res.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${st.size}`, "content-length": end - start + 1 });
		if (req.method === "HEAD") { res.end(); return; }
		createReadStream(file, { start, end }).pipe(res);
		return;
	}
	res.writeHead(200, { ...headers, "content-length": st.size });
	if (req.method === "HEAD") { res.end(); return; }
	createReadStream(file).pipe(res);
}).listen(port, host, () => {
	console.log(`Terminal Lab is being served from ${root}\n`);
	console.log(`  On this computer:  http://localhost:${port}/`);
	if (host === "0.0.0.0") {
		for (const list of Object.values(networkInterfaces()))
			for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) console.log(`  On the network:    http://${a.address}:${port}/`);
	}
	console.log("\nStudents open one of these addresses in Chrome, Edge, Firefox or Safari. Press Ctrl+C to stop.");
});
