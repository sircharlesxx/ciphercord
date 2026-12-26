import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// Builds one completely self-contained portable HTML file (JS + CSS + OpenPGP + GIFs inlined).
// Intentionally omits site-wide API keys so committed portable release artifacts stay key-free.
export default defineConfig({
  base: "./",
  plugins: [react(), viteSingleFile()],
  define: {
    __CC_R0__: "null",
    __CC_R1__: "null",
  },
  build: {
    outDir: "dist-singlefile",
    emptyOutDir: true,
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
  },
});
