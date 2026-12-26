import crypto from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Lightly obfuscate build-time API keys with a fresh random 16-byte XOR mask per build
 * so the raw key string never appears in plaintext in compiled JS bundles.
 * Uses non-VITE_ env vars (KLIPY_API_KEY / GIPHY_API_KEY) so Vite never exposes them
 * on import.meta.env.
 */
function sealBuildKey(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const bytes = Buffer.from(trimmed, "utf8");
  const mask = crypto.randomBytes(16);
  const payload = Array.from(bytes, (b, i) => b ^ mask[i % mask.length]);
  return { m: Array.from(mask), p: payload };
}

// Relative base ("./") ensures the static bundle works identically on IPFS gateways,
// Arweave, Tor mirrors, Codeberg Pages, GitHub Pages subpaths, and local previews.
export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    __CC_KLIPY_BLOB__: JSON.stringify(sealBuildKey(process.env.KLIPY_API_KEY)),
    __CC_GIPHY_BLOB__: JSON.stringify(sealBuildKey(process.env.GIPHY_API_KEY)),
  },
});
