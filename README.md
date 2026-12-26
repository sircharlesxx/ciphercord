# CipherCord — End-to-End PGP Encrypted P2P Chat

A zero-server, Discord-inspired chat app powered by **OpenPGP/GPG end-to-end encryption** (`openpgp.js`) and a **distributed WebRTC P2P mesh** with zero third-party CDNs or central servers.

## Highlights

- **Zero-Server Distributed WebRTC Mesh (`src/net/p2pMesh.js`, `src/net/mqtt.js`, `src/net/voice.js`, `src/net/inviteCode.js`):**
  - Connects peers browser-to-browser via 3 public WebTorrent WSS trackers + pure-JS MQTT 3.1.1 over WSS (`wss://broker.emqx.io:8084/mqtt`) fallback.
  - Includes Android 5G / cellular radio hardening (demand-driven WebRTC, 1-PC/1-STUN sequential gathering with failover, 2-relay cap, `nc.type`-only handoff filtering, flap backoff + 20s circuit breaker, per-peer backoff).
  - Automatic RTT latency probing, anchor election, 1-hop NAT bridging, room shard overflow & consolidation (up to **100 shards** per room, 12 peers per shard), chunked reliable UTF-8 frames (`CCCS1|...`), BroadcastChannel multi-tab mode (`?mp=tabs`), manual compressed WebRTC invite codes (`?mp=rtc`), and P2P WebRTC Voice Channels with AudioWorklet noise-floor gate.
- **Real OpenPGP / GPG End-to-End Encryption (`src/crypto/pgp.js`):**
  - Auto-generates standards-compliant ECC Curve25519 (Ed25519/X25519) keypairs on launch (or RSA-4096 on demand), exportable/importable as GnuPG-compatible `.asc` armor.
  - **Channels:** Multi-recipient OpenPGP encryption to all connected peers + detached cryptographic signing.
  - **Direct Messages (DMs):** Strictly 1-to-1 OpenPGP encrypted to `[recipientPublicKey, myPublicKey]` — even 1-hop bridge peers only see opaque `-----BEGIN PGP MESSAGE-----` ciphertext.
  - Built-in **PGP Wire Packet Inspector** on every message to verify raw armored ciphertext and signature status.
- **GIF Support (`src/components/GifPicker.jsx`, `public/gifs/`):**
  - 16 built-in animated reaction GIFs (zero API keys, works offline).
  - Favorite/star GIFs, paste any `.gif` URL, drag-and-drop or upload local `.gif` files encrypted inside OpenPGP over WebRTC DataChannels, plus optional Tenor v2 / Giphy API key integration in Settings.

## Run Locally

```bash
npm install
npm run dev
```

### Quick 2-Tab Local E2EE Test

Open `http://localhost:5173/?mp=tabs` in **two browser tabs**. CipherCord automatically gives the second tab its own distinct OpenPGP keypair so you can immediately exchange keys, chat in channels, send 1-to-1 encrypted DMs, and send GIFs between tabs!

## Tests

```bash
npx vitest run
npm run build
```
