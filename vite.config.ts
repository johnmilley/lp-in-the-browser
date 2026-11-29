import { defineConfig } from "vite";

// The site lives in site/; base "./" so it works from any sub-path (GitHub Pages).
export default defineConfig({
	root: "site",
	base: "./",
	// The SDKs load their .wasm next to themselves (new URL(..., import.meta.url)).
	optimizeDeps: { exclude: ["unkernel", "wland"] },
	build: { outDir: "../dist", emptyOutDir: true, target: "es2023", chunkSizeWarningLimit: 3000 },
});
