import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The contracts' Wasm is imported straight from the Rust build output
// (`make build` at the repo root), so the app always deploys the code in
// this commit. `base: "./"` keeps asset paths relative for GitHub Pages.
export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { fs: { allow: [".."] } },
  // Most of the bundle is the Stellar SDK (about 200 kB gzipped).
  build: { target: "es2022", assetsInlineLimit: 0, chunkSizeWarningLimit: 1200 },
});
