#!/usr/bin/env node
// Get the inputs the disk build and the site need:
//   vendor/pmp                     Python-Music-Player (git clone, or pulled if it's there)
//   build/wlandr                   wland's relay for the guest (arm64, from the wland package)
//   site/public/distros/alpine.erofs   the Alpine image for the installed unkernel version
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { brotliDecompressSync } from "node:zlib";
import { fetchDistro } from "unkernel/node";

const REPO = process.env.LP_REPO ?? "https://github.com/johnmilley/Python-Music-Player.git";

if (existsSync("vendor/pmp/.git")) execFileSync("git", ["-C", "vendor/pmp", "pull", "-q", "--ff-only"], { stdio: "inherit" });
else execFileSync("git", ["clone", "-q", "--depth", "1", REPO, "vendor/pmp"], { stdio: "inherit" });
console.log("lp:", execFileSync("git", ["-C", "vendor/pmp", "log", "-1", "--format=%h %s"]).toString().trim());

mkdirSync("build", { recursive: true });
writeFileSync("build/wlandr", brotliDecompressSync(readFileSync("node_modules/wland/dist/wlandr-linux-arm64.br")), { mode: 0o755 });
console.log("build/wlandr ready");

mkdirSync("site/public/distros", { recursive: true });
copyFileSync(await fetchDistro("alpine"), "site/public/distros/alpine.erofs");
console.log("site/public/distros/alpine.erofs ready");
