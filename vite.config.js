import crypto from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

function sha256Concat(...parts) {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

function packVector(raw, tag) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const plain = Buffer.from(trimmed, "utf8");
  const salt = crypto.randomBytes(16);
  const tagBytes = Buffer.from(tag, "utf8");

  const b0 = sha256Concat(salt, tagBytes, Buffer.from([0]));
  const b1 = sha256Concat(b0, salt, Buffer.from([1]));
  const b2 = sha256Concat(b1, salt, Buffer.from([2]));
  const b3 = sha256Concat(b2, salt, Buffer.from([3]));
  const stream = Buffer.concat([b0, b1, b2]);

  const n = plain.length;
  const masked = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    masked[i] = (plain[i] ^ stream[i % stream.length] ^ ((i * 31 + 17) & 0xff)) & 0xff;
  }

  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = (b3[i % 32] ^ b2[(i * 7) % 32]) % (i + 1);
    const tmp = perm[i];
    perm[i] = perm[j];
    perm[j] = tmp;
  }

  const shuffled = new Uint8Array(n);
  for (let pos = 0; pos < n; pos++) {
    shuffled[pos] = masked[perm[pos]];
  }

  return [
    salt.toString("base64url"),
    Buffer.from(shuffled).toString("base64url"),
  ];
}

// Relative base ("./") ensures the static bundle works identically on IPFS gateways,
// Arweave, Tor mirrors, Codeberg Pages, GitHub Pages subpaths, and local previews.
export default defineConfig({
  base: "./",
  plugins: [react()],
  define: {
    __CC_R0__: JSON.stringify(packVector(process.env.KLIPY_API_KEY, "cc.layout.v2:a")),
    __CC_R1__: JSON.stringify(packVector(process.env.GIPHY_API_KEY, "cc.layout.v2:b")),
  },
});
