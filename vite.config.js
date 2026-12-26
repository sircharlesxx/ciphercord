import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Relative base ("./") ensures the static bundle works identically on IPFS gateways,
// Arweave, Tor mirrors, Codeberg Pages, GitHub Pages subpaths, and local previews.
export default defineConfig({
  base: "./",
  plugins: [react()],
});
