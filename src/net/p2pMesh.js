/**
 * Zero-Server Distributed WebRTC Mesh Netcode for CipherCord.
 *
 * - 3 public WebTorrent WSS trackers + pure-JS MQTT 3.1.1 over WSS fallback
 * - Android 5G / cellular radio hardening (demand-driven WebRTC, 1-PC/1-STUN
 *   sequential gathering with failover, 2-relay cap, nc.type-only handoff filtering,
 *   flap backoff + 20s circuit breaker, per-peer exponential backoff)
 * - Deterministic SDP glare resolution, duplicate-offer protection, half-open pruning
 * - Room-wide MQTT shard directory, overflow routing (up to 100 shards), and consolidation
 * - RTT latency probing (rolling 5-sample median), anchor election, and 1-hop NAT bridging
 * - Chunked reliable UTF-8 transport (`CCCS1|...`) for OpenPGP-encrypted payloads & GIFs
 * - Fallback transports: BroadcastChannel (`tabs`) and manual compressed WebRTC (`rtc`)
 */

import {
  mqttConnectPkt,
  mqttSubscribePkt,
  mqttUnsubscribePkt,
  mqttPublishPkt,
  mqttDecodePackets,
} from "./mqtt.js";
import { encodeInviteCode, decodeInviteCode } from "./inviteCode.js";
import { createVoiceEngine } from "./voice.js";
import { hashRoomTopic } from "../utils/mediaPrivacy.js";

export const DEFAULT_TRACKERS = [
  "wss://tracker.openwebtorrent.com",
  "wss://tracker.webtorrent.dev",
  "wss://tracker.files.fm:7073/announce",
];
export const MQTT_SIGNAL_URL = "wss://broker.emqx.io:8084/mqtt";
export const RELAY_BROKERS = [
  "wss://broker.emqx.io:8084/mqtt",
  "wss://broker.hivemq.com:8884/mqtt",
];
export const DEFAULT_STUN = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const VER = 1;
const VER_BRIDGED = 129; // VER | 0x80: 1-hop bridged packet via lowest-RTT mutual neighbor
const T_HELLO = 2;
const T_BYE = 3;
const T_PING = 5;
const T_PONG = 6;
const T_META = 7;
const T_FULL = 8;
const T_SHARD_MOVE = 10;

const LEN = {
  [T_HELLO]: 12,
  [T_BYE]: 12,
  [T_PING]: 16,
  [T_PONG]: 16,
  [T_META]: 66, // 12 hdr + 6 meta + 8 * 6 direct peers = 66 B
  [T_FULL]: 12,
  [T_SHARD_MOVE]: 16,
};

const MAX_BINARY_MSG = 128;
export const MAX_SHARDS = 100; // Shards 0..99 (S0000..S9900) => up to 1,200 concurrent users per room
const MESH_MAX_REMOTES = 11; // Up to 12 users per shard before overflow
const RELAY_MAX_REMOTES = 63; // Up to 64 users per room in Privacy Relay mode
const LEGACY_MAX_REMOTES = 15;
const PEER_TIMEOUT_MS = 14000;
const KEEPALIVE_MS = 2500;
const PROBE_INTERVAL_MS = 2500;
const CHUNK_LEN = 10000;
const MAX_CHUNKS = 96; // Up to ~960 KB per encrypted payload (messages + encrypted GIFs)

export function makeRoomKey(room) {
  return (room || "MAIN").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8).padEnd(8, "_");
}

export function makeInfoHash(room, shard) {
  return ("CCRD1-" + makeRoomKey(room) + "-S" + String(shard).padStart(2, "0") + "00").slice(0, 20);
}

export function toUtf8B64(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function fromUtf8B64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function splitChunkFrames(myId, seq, obj, bridged = 0) {
  const encoded = toUtf8B64(JSON.stringify(obj));
  const total = Math.max(1, Math.ceil(encoded.length / CHUNK_LEN));
  if (total > MAX_CHUNKS) {
    throw new Error(`Encrypted payload exceeds P2P chunk limit (${total} > ${MAX_CHUNKS})`);
  }
  const frames = [];
  for (let i = 0; i < total; i++) {
    const part = encoded.slice(i * CHUNK_LEN, (i + 1) * CHUNK_LEN);
    frames.push(`CCCS1|${myId}|${seq}|${bridged ? 1 : 0}|${i}|${total}|${part}`);
  }
  return frames;
}

export function parseChunkFrame(raw) {
  if (typeof raw !== "string" || !raw.startsWith("CCCS1|")) return null;
  const parts = raw.split("|");
  if (parts.length !== 7) return null;
  const fromId = Number(parts[1]) >>> 0;
  const seq = Number(parts[2]) >>> 0;
  const bridged = (Number(parts[3]) | 0) !== 0;
  const idx = Number(parts[4]) | 0;
  const total = Number(parts[5]) | 0;
  const chunk = parts[6];
  if (!fromId || !seq || total < 1 || total > MAX_CHUNKS || idx < 0 || idx >= total) return null;
  if (chunk.length > 14000) return null;
  return { fromId, seq, bridged, idx, total, chunk };
}

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

export function createP2PNet(callbacks = {}) {
  let params;
  try {
    params = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
  } catch (_) {
    params = new URLSearchParams("");
  }

  const mpParam = (params.get("mp") || "").toLowerCase();
  const mpSafeParam = (params.get("mp_safe") || "").toLowerCase();
  const stunRaw = params.get("mp_stun") || "";
  const stunUrl = /^stuns?:[A-Za-z0-9.-]{1,120}(:\d{1,5})?$/.test(stunRaw) ? stunRaw : "";
  const trackersParam = (params.get("mp_trackers") || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^wss:\/\/[A-Za-z0-9._:/-]{4,120}$/.test(s));
  const TRACKER_URLS = trackersParam.length ? trackersParam.slice(0, 6) : DEFAULT_TRACKERS;
  const roomFromUrl = (params.get("mp_room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
  const shardRaw = params.get("mp_shard");
  const shardFromUrl =
    shardRaw !== null && /^\d+$/.test(shardRaw.trim())
      ? Math.max(0, Math.min(MAX_SHARDS - 1, parseInt(shardRaw.trim(), 10)))
      : 0;

  const rnd = new Uint32Array(2);
  crypto.getRandomValues(rnd);
  const myId = (rnd[0] || 1) >>> 0;
  const myPeerId =
    "-CC01-" +
    (rnd[0].toString(16).padStart(8, "0") + rnd[1].toString(16).padStart(8, "0")).slice(0, 14);

  const isTouchHint = (() => {
    try {
      return !!(typeof window !== "undefined" && window.matchMedia && window.matchMedia("(pointer: coarse)").matches);
    } catch (_) {
      return false;
    }
  })();
  const isAndroidHint = (() => {
    try {
      return /Android/i.test(navigator.userAgent || "");
    } catch (_) {
      return false;
    }
  })();

  function getNetConnection() {
    try {
      return navigator.connection || navigator.mozConnection || navigator.webkitConnection || null;
    } catch (_) {
      return null;
    }
  }
  function isAndroidDevice() {
    try {
      if (/Android/i.test(navigator.userAgent || "")) return true;
    } catch (_) {}
    return isAndroidHint;
  }
  function isAndroidCellularConstrained() {
    if (mpSafeParam === "1" || mpSafeParam === "true") return true;
    if (mpSafeParam === "0" || mpSafeParam === "false") return false;
    const nc = getNetConnection();
    if (nc && (nc.type === "cellular" || nc.saveData)) return true;
    if (isAndroidDevice()) {
      return !(nc && (nc.type === "wifi" || nc.type === "ethernet"));
    }
    return false;
  }
  function isCellularOrMobile() {
    if (isAndroidCellularConstrained()) return true;
    if (isAndroidDevice()) return true;
    return isTouchHint;
  }

  const initialKind =
    mpParam === "tabs"
      ? "tabs"
      : mpParam === "rtc"
      ? "rtc"
      : mpParam === "mesh"
      ? "mesh"
      : "relay";

  const net = {
    onlinePref: mpParam !== "off" && mpParam !== "0",
    transport: null,
    transportKind: initialKind,
    room: roomFromUrl || "MAIN",
    shard: shardFromUrl,
    status: "Connecting to Privacy Relay (IP Hidden)...",
    joinedAt: performance.now(),
    peers: new Map(), // senderId (u32) -> { id, last, conn, directOpen, rttMs, rttSamples, avgRttMs, directCount, directMap, mobile, bridgedVia, connectedAt }
    seq: 0,
    chunkSeq: 0,
    lastSendAt: 0,
    anchorId: myId,
    anchorRttMs: -1,
    stats: { sent: 0, recv: 0, dropped: 0, relayed: 0 },
  };

  const voice = createVoiceEngine(() => emitState());

  const maxRemotes = () =>
    net.transportKind === "relay"
      ? RELAY_MAX_REMOTES
      : net.transportKind === "mesh"
      ? MESH_MAX_REMOTES
      : LEGACY_MAX_REMOTES;

  function emitState() {
    if (typeof callbacks.onStateChange === "function") {
      callbacks.onStateChange(getSnapshot());
    }
  }

  function setStatus(s) {
    net.status = s;
    emitState();
  }

  function header(type, len) {
    const buf = new ArrayBuffer(len);
    const v = new DataView(buf);
    net.seq = (net.seq + 1) & 0xffff;
    v.setUint8(0, VER);
    v.setUint8(1, type);
    v.setUint16(2, net.seq, true);
    v.setUint32(4, myId, true);
    v.setUint32(8, Math.floor(performance.now()) >>> 0, true);
    return [buf, v];
  }

  function computeOwnAvgRtt() {
    const rtts = [];
    for (const p of net.peers.values()) {
      if (p.directOpen && Number.isFinite(p.rttMs) && p.rttMs >= 0) rtts.push(p.rttMs);
    }
    if (!rtts.length) return -1;
    let sum = 0;
    for (const r of rtts) sum += r;
    return Math.round(sum / rtts.length);
  }

  function encodeMeta() {
    const [buf, v] = header(T_META, LEN[T_META]);
    let mflags = 0;
    if (isTouchHint) mflags |= 1;
    if (net.peers.size >= maxRemotes()) mflags |= 4;
    v.setUint8(12, mflags);
    v.setUint8(13, 0);
    const avg = computeOwnAvgRtt();
    v.setUint16(14, avg >= 0 ? clamp(avg, 0, 65534) : 65535, true);
    const directPeers = [...net.peers.entries()].filter(([, p]) => p.directOpen).slice(0, 8);
    v.setUint8(16, directPeers.length);
    v.setUint8(17, 0);
    for (let i = 0; i < 8; i++) {
      const off = 18 + i * 6;
      if (i < directPeers.length) {
        const [pid, p] = directPeers[i];
        v.setUint32(off, pid >>> 0, true);
        v.setUint16(off + 4, p.rttMs >= 0 ? clamp(Math.round(p.rttMs), 0, 65534) : 65535, true);
      } else {
        v.setUint32(off, 0, true);
        v.setUint16(off + 4, 65535, true);
      }
    }
    return buf;
  }

  function updateAnchorElection() {
    const candidates = [
      {
        id: myId,
        direct: [...net.peers.values()].filter((p) => p.directOpen).length,
        avg: computeOwnAvgRtt(),
        mobile: isTouchHint,
      },
    ];
    for (const [id, p] of net.peers) {
      candidates.push({
        id,
        direct: p.directCount || (p.directOpen ? 1 : 0),
        avg: p.avgRttMs >= 0 ? p.avgRttMs : p.rttMs >= 0 ? p.rttMs : -1,
        mobile: !!p.mobile,
      });
    }
    candidates.sort((a, b) => {
      if (b.direct !== a.direct) return b.direct - a.direct;
      const aRtt = a.avg >= 0 ? a.avg + (a.mobile ? 25 : 0) : 99999;
      const bRtt = b.avg >= 0 ? b.avg + (b.mobile ? 25 : 0) : 99999;
      if (aRtt !== bRtt) return aRtt - bRtt;
      return a.id - b.id;
    });
    const best = candidates[0];
    net.anchorId = best ? best.id : myId;
    net.anchorRttMs = best && best.avg >= 0 ? best.avg : computeOwnAvgRtt();
  }

  function drop() {
    net.stats.dropped++;
  }

  function sendBuf(buf, reliable) {
    if (!net.transport) return;
    const n = net.transport.send(buf, reliable, null);
    if (n > 0) net.stats.sent++;
  }

  function sendHello() {
    if (!net.transport) return;
    if (net.transport.kind === "relay") net.transport.sendControl("HELLO");
    else sendBuf(header(T_HELLO, LEN[T_HELLO])[0], true);
  }
  function sendMeta() {
    if (!net.transport) return;
    if (net.transport.kind === "relay") net.transport.sendControl("PING");
    else sendBuf(encodeMeta(), true);
  }
  function sendBye() {
    if (!net.transport) return;
    if (net.transport.kind === "relay") net.transport.sendControl("BYE");
    else sendBuf(header(T_BYE, LEN[T_BYE])[0], true);
  }

  function removePeer(id) {
    const p = net.peers.get(id);
    if (!p) return;
    net.peers.delete(id);
    if (net.transport && net.transport.isHost) {
      const [buf, v] = header(T_BYE, LEN[T_BYE]);
      v.setUint32(4, id, true);
      net.transport.send(buf, true, p.conn);
    }
    updateAnchorElection();
    if (net.transport && typeof net.transport.onMembershipChanged === "function") {
      net.transport.onMembershipChanged();
    }
    if (typeof callbacks.onPeerLeave === "function") callbacks.onPeerLeave(id);
    emitState();
  }

  function maybeBridgePacket(data, srcId, srcPeer, srcConn, type, reliable) {
    if (!net.transport || net.transport.kind !== "mesh") return;
    if (type !== T_META) return;
    const now = performance.now();
    if (now - srcPeer.connectedAt < 2000) return;
    const srcRtt = srcPeer.rttMs >= 0 ? srcPeer.rttMs : 120;
    let bridgedBuf = null;
    for (const [dstId, dstPeer] of net.peers) {
      if (dstId === srcId || !dstPeer.directOpen || !dstPeer.conn || dstPeer.conn === srcConn) continue;
      if (now - dstPeer.connectedAt < 2000) continue;
      if (dstPeer.directMap && dstPeer.directMap.has(srcId)) continue;
      if (srcPeer.directMap && srcPeer.directMap.has(dstId)) continue;
      const myCost = srcRtt + (dstPeer.rttMs >= 0 ? dstPeer.rttMs : 120);
      const myBucket = Math.floor(myCost / 25);
      let betterExists = false;
      for (const [midId, midPeer] of net.peers) {
        if (midId === srcId || midId === dstId || !midPeer.directOpen || !midPeer.directMap) continue;
        const r1 = midPeer.directMap.get(srcId);
        const r2 = midPeer.directMap.get(dstId);
        if (r1 !== undefined && r2 !== undefined) {
          const otherCost = (r1 < 65535 ? r1 : 120) + (r2 < 65535 ? r2 : 120);
          const otherBucket = Math.floor(otherCost / 25);
          if (otherBucket < myBucket || (otherBucket === myBucket && midId < myId)) {
            betterExists = true;
            break;
          }
        }
      }
      if (betterExists) continue;
      if (!bridgedBuf) {
        bridgedBuf = data.slice(0);
        new DataView(bridgedBuf).setUint8(0, VER_BRIDGED);
      }
      const ch = reliable || dstPeer.conn.st.readyState !== "open" ? dstPeer.conn.ev : dstPeer.conn.st;
      try {
        if (ch && ch.readyState === "open") {
          ch.send(bridgedBuf);
          net.stats.relayed++;
        }
      } catch (_) {}
    }
  }

  // ---- Reliable Chunked UTF-8 Transport (for PGP ciphertext, keys & encrypted GIFs) ----
  const chunkAssemblies = new Map();
  const chunkSeen = new Set();

  function maybeBridgeChunk(msg, srcId, srcConn) {
    if (!net.transport || net.transport.kind !== "mesh") return;
    const srcPeer = net.peers.get(srcId);
    const now = performance.now();
    for (const [dstId, dstPeer] of net.peers) {
      if (dstId === srcId || !dstPeer.directOpen || !dstPeer.conn || dstPeer.conn === srcConn) continue;
      if (now - dstPeer.connectedAt < 1500) continue;
      if (dstPeer.directMap && dstPeer.directMap.has(srcId)) continue;
      if (srcPeer && srcPeer.directMap && srcPeer.directMap.has(dstId)) continue;
      const ch = dstPeer.conn.ev && dstPeer.conn.ev.readyState === "open" ? dstPeer.conn.ev : dstPeer.conn.st;
      try {
        if (ch && ch.readyState === "open") {
          ch.send(msg);
          net.stats.relayed++;
        }
      } catch (_) {}
    }
  }

  function handleChunkFrame(raw, conn) {
    const parsed = parseChunkFrame(raw);
    if (!parsed) return drop();
    const { fromId, seq, bridged, idx, total, chunk } = parsed;
    if (fromId === myId) return;

    const seenKey = `${fromId}:${seq}`;
    if (chunkSeen.has(seenKey)) return;

    const now = performance.now();

    // Update liveness on peer if known
    const knownPeer = net.peers.get(fromId);
    if (knownPeer) knownPeer.last = now;

    if (!bridged) {
      if (net.transport && net.transport.isHost) {
        try {
          net.transport.send(raw, true, conn);
        } catch (_) {}
      } else if (net.transport && net.transport.kind === "mesh") {
        const bMsg = `CCCS1|${fromId}|${seq}|1|${idx}|${total}|${chunk}`;
        maybeBridgeChunk(bMsg, fromId, conn);
      }
    }

    // Evict stale incomplete chunk assemblies
    for (const [k, ent] of chunkAssemblies) {
      if (now - ent.at > 20000) chunkAssemblies.delete(k);
    }

    let entry = chunkAssemblies.get(seenKey);
    if (!entry || entry.total !== total) {
      entry = { total, parts: new Array(total), got: 0, at: now };
      chunkAssemblies.set(seenKey, entry);
    }
    entry.at = now;
    if (entry.parts[idx] === undefined) {
      entry.parts[idx] = chunk;
      entry.got++;
    }
    if (entry.got < entry.total) return;

    chunkAssemblies.delete(seenKey);
    chunkSeen.add(seenKey);
    if (chunkSeen.size > 400) {
      chunkSeen.delete(chunkSeen.values().next().value);
    }

    try {
      const obj = JSON.parse(fromUtf8B64(entry.parts.join("")));
      if (!obj || typeof obj !== "object") return;
      net.stats.recv++;
      if (typeof callbacks.onMessage === "function") {
        callbacks.onMessage(obj, fromId, bridged);
      }
    } catch (_) {
      drop();
    }
  }

  function onWire(data, conn, reliable) {
    if (typeof data === "string" && data.startsWith("CCCS1|")) {
      handleChunkFrame(data, conn);
      return;
    }
    if (!(data instanceof ArrayBuffer) || data.byteLength < 12 || data.byteLength > MAX_BINARY_MSG) {
      return drop();
    }
    const v = new DataView(data);
    const ver = v.getUint8(0);
    const type = v.getUint8(1);
    const isMesh = !!(net.transport && net.transport.kind === "mesh");
    const bridged = ver === VER_BRIDGED && isMesh;
    if ((ver !== VER && !bridged) || LEN[type] !== data.byteLength) return drop();
    if (bridged && type !== T_META) return drop();
    const id = v.getUint32(4, true);
    if (id === 0 || id === myId) return drop();

    if (!bridged && conn && !conn.boundId && (conn.bindsId || reliable)) {
      conn.boundId = id;
      if (conn.pc) voice.bindPcPeerId(conn.pc, id);
    }
    if (!bridged && conn && conn.bindsId && conn.boundId !== id) return drop();

    if (type === T_PING) {
      if (bridged || !conn) return drop();
      const txMs = v.getUint32(12, true);
      const [pbuf, pv] = header(T_PONG, LEN[T_PONG]);
      pv.setUint32(12, txMs, true);
      try {
        if (conn.ev && conn.ev.readyState === "open") conn.ev.send(pbuf);
      } catch (_) {}
      return;
    }
    if (type === T_PONG) {
      if (bridged || !conn) return drop();
      const echoed = v.getUint32(12, true);
      const nowMs = Math.floor(performance.now()) >>> 0;
      const rtt = clamp((nowMs - echoed) >>> 0, 0, 9999);
      const existing = net.peers.get(id);
      if (existing) {
        existing.rttSamples.push(rtt);
        if (existing.rttSamples.length > 5) existing.rttSamples.shift();
        const sorted = [...existing.rttSamples].sort((a, b) => a - b);
        existing.rttMs = sorted[Math.floor(sorted.length / 2)];
        existing.last = performance.now();
        updateAnchorElection();
        emitState();
      }
      return;
    }
    if (type === T_FULL) {
      if (isMesh && net.transport && typeof net.transport.onShardFull === "function") {
        net.transport.onShardFull();
      }
      return;
    }
    if (type === T_SHARD_MOVE) {
      if (bridged || !isMesh) return drop();
      const targetShard = v.getUint8(12);
      if (targetShard < MAX_SHARDS && net.transport && typeof net.transport.onAnchorShardMove === "function") {
        net.transport.onAnchorShardMove(targetShard, id);
      }
      return;
    }

    let metaInfo = null;
    if (type === T_META) {
      const mflags = v.getUint8(12);
      const avgRtt = v.getUint16(14, true);
      const dCount = v.getUint8(16);
      if (dCount > 8) return drop();
      const dMap = new Map();
      for (let i = 0; i < dCount; i++) {
        const off = 18 + i * 6;
        const pid = v.getUint32(off, true);
        const prtt = v.getUint16(off + 4, true);
        if (pid > 0) dMap.set(pid, prtt);
      }
      metaInfo = {
        mobile: (mflags & 1) !== 0,
        full: (mflags & 4) !== 0,
        avgRttMs: avgRtt < 65535 ? avgRtt : -1,
        directCount: dCount,
        directMap: dMap,
      };
    }

    let peer = net.peers.get(id);
    if (type === T_BYE) {
      if (conn && !conn.bindsId && conn.boundId === id && net.transport && net.transport.kind === "rtc") {
        leave();
        return setStatus("Host disconnected. Create or paste a new invite code to reconnect.");
      }
      if (peer) removePeer(id);
      return;
    }

    if (bridged && peer && peer.directOpen) return;

    const now = performance.now();
    let isNewPeer = false;
    if (!peer) {
      if (net.peers.size >= maxRemotes()) {
        if (isMesh && conn && conn.ev && conn.ev.readyState === "open") {
          try {
            conn.ev.send(header(T_FULL, LEN[T_FULL])[0]);
          } catch (_) {}
          setTimeout(() => {
            try {
              if (conn.pc) conn.pc.close();
            } catch (_) {}
          }, 120);
        }
        return drop();
      }
      isNewPeer = true;
      peer = {
        id,
        last: now,
        conn: bridged ? null : conn,
        directOpen: !bridged && !!conn,
        rttMs: -1,
        rttSamples: [],
        avgRttMs: -1,
        directCount: 0,
        directMap: new Map(),
        mobile: false,
        full: false,
        bridgedVia: bridged && conn ? conn.boundId || 1 : 0,
        connectedAt: now,
      };
      net.peers.set(id, peer);
      if (isMesh) {
        setStatus(`Connected (${net.peers.size + 1} peers | Room ${net.room} #${net.shard + 1})`);
      } else if (net.transportKind === "tabs") {
        setStatus(`Browser Tabs (${net.peers.size + 1} tabs | Room ${net.room})`);
      }
      sendHello();
      sendMeta();
      updateAnchorElection();
    } else if (!bridged && conn && !peer.directOpen) {
      peer.conn = conn;
      peer.directOpen = true;
      peer.bridgedVia = 0;
      peer.connectedAt = now;
    }

    peer.last = now;
    if (metaInfo) {
      peer.mobile = metaInfo.mobile;
      peer.full = metaInfo.full;
      peer.avgRttMs = metaInfo.avgRttMs;
      peer.directCount = metaInfo.directCount;
      peer.directMap = metaInfo.directMap;
      updateAnchorElection();
    }
    net.stats.recv++;

    if (!bridged && isMesh && type === T_META) {
      maybeBridgePacket(data, id, peer, conn, type, reliable);
    }

    if (isNewPeer && typeof callbacks.onPeerJoin === "function") {
      callbacks.onPeerJoin(id, peer);
    }
    emitState();
  }

  // ---- Transport 1: BroadcastChannel (tabs of one browser, same origin; zero network) ----
  function tabsTransport(room) {
    const ch = new BroadcastChannel("ciphercord-mp-v1:" + room);
    ch.onmessage = (e) => onWire(e.data, null, true);
    return {
      kind: "tabs",
      isHost: false,
      send(buf) {
        ch.postMessage(buf);
        return 1;
      },
      sendToPeer(_targetId, buf) {
        ch.postMessage(buf);
        return 1;
      },
      close() {
        ch.close();
      },
      connCount() {
        return 1;
      },
    };
  }

  function iceGathered(pc, timeoutMs) {
    if (pc.iceGatheringState === "complete") return Promise.resolve(true);
    if (pc.signalingState === "closed") return Promise.resolve(false);
    return new Promise((res) => {
      let doneFlag = false;
      let graceTimer = null;
      let gotSrflx = false;
      const finish = () => {
        if (doneFlag) return;
        doneFlag = true;
        clearTimeout(timer);
        if (graceTimer) clearTimeout(graceTimer);
        pc.removeEventListener("icegatheringstatechange", onChange);
        pc.removeEventListener("icecandidate", onCand);
        pc.removeEventListener("signalingstatechange", onSig);
        res(gotSrflx);
      };
      const onChange = () => {
        if (pc.iceGatheringState === "complete") finish();
      };
      const onSig = () => {
        if (pc.signalingState === "closed") finish();
      };
      const onCand = (e) => {
        if (!e.candidate) {
          finish();
          return;
        }
        if (
          e.candidate.candidate &&
          (e.candidate.candidate.includes("typ srflx") || e.candidate.candidate.includes("typ relay"))
        ) {
          gotSrflx = true;
          if (!graceTimer) {
            graceTimer = setTimeout(finish, isAndroidCellularConstrained() ? 450 : 350);
          }
        }
      };
      const timer = setTimeout(finish, timeoutMs || 2500);
      pc.addEventListener("icegatheringstatechange", onChange);
      pc.addEventListener("icecandidate", onCand);
      pc.addEventListener("signalingstatechange", onSig);
    });
  }

  // ---- Transport 2: Manual copy/paste WebRTC signaling ----
  function rtcTransport(isHost) {
    const conns = [];
    const t = {
      kind: "rtc",
      isHost,
      conns,
      pending: null,
      send(buf, reliable, except) {
        let n = 0;
        for (const c of conns) {
          if (c === except || !c.open) continue;
          const ch = reliable || c.st.readyState !== "open" ? c.ev : c.st;
          try {
            if (ch.readyState === "open") {
              ch.send(buf);
              n++;
            }
          } catch (_) {}
        }
        return n;
      },
      sendToPeer(targetId, buf) {
        for (const c of conns) {
          if (!c.open) continue;
          if (c.boundId === targetId && c.ev && c.ev.readyState === "open") {
            try {
              c.ev.send(buf);
              return 1;
            } catch (_) {}
          }
        }
        return t.send(buf, true, null);
      },
      close() {
        for (const c of conns) {
          voice.dropVoicePc(c.pc);
          try {
            c.pc.close();
          } catch (_) {}
        }
        conns.length = 0;
      },
      connCount() {
        return conns.filter((c) => c.open).length;
      },
      newConn() {
        const pc = new RTCPeerConnection({
          iceServers: stunUrl ? [{ urls: stunUrl }] : [DEFAULT_STUN[0]],
          bundlePolicy: "max-bundle",
          rtcpMuxPolicy: "require",
          iceCandidatePoolSize: 0,
        });
        voice.attachVoiceHandlers(pc, isHost);
        const st = pc.createDataChannel("st", { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
        const ev = pc.createDataChannel("ev", { negotiated: true, id: 1, ordered: true });
        const c = { pc, st, ev, open: false, bindsId: isHost, boundId: 0 };
        for (const ch of [st, ev]) {
          ch.binaryType = "arraybuffer";
          ch.onmessage = (e) => onWire(e.data, c, ch === ev);
        }
        ev.onopen = () => {
          c.open = true;
          setStatus("Connected (Manual WebRTC)");
          sendHello();
          sendMeta();
          emitState();
        };
        const closed = () => {
          if (!c.open && conns.indexOf(c) < 0) return;
          c.open = false;
          if (net.transport !== t) return;
          const i = conns.indexOf(c);
          if (i >= 0) conns.splice(i, 1);
          for (const [id, p] of [...net.peers]) if (p.conn === c || !isHost) removePeer(id);
          setStatus(conns.length ? "Connected (Manual WebRTC)" : "WebRTC connection closed");
        };
        ev.onclose = closed;
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed") setStatus("WebRTC failed (no route between devices)");
          if (pc.connectionState === "failed" || pc.connectionState === "closed") closed();
        };
        conns.push(c);
        return c;
      },
    };
    return t;
  }

  // ---- Transport 3: Zero-server distributed WebRTC Mesh via public WebTorrent trackers + MQTT WSS ----
  function meshTransport(room, initialShard) {
    let closed = false;
    let signalingSuspended = false;
    let cleanCloses = 0;
    let zombieCloses = 0;
    let netResetTimer = null;
    let pendingDemandTimer = null;
    let migrateTimer = null;
    let shard = initialShard | 0;
    let infoHash = makeInfoHash(room, shard);
    const MAX_SHARD_SIZE = MESH_MAX_REMOTES + 1;
    const DIR_TTL_MS = 14000;
    const roomKey = makeRoomKey(room);
    const dirTopic = "ciphercord/v1/dir/" + roomKey;
    let nextMqttPktId = 10;
    const nextPktId = () => {
      const id = nextMqttPktId++;
      if (nextMqttPktId > 65000) nextMqttPktId = 10;
      return id;
    };
    let shardJoinedAt = performance.now();
    let shardSwitches = 0;
    let lastShardSwitchAt = 0;
    let lastDirPubAt = 0;
    let lastDirReqReplyAt = 0;
    let lastDirSeenForMyShardAt = 0;
    let lastRemoteSignalOnShardAt = 0;
    let pendingConsolidateTarget = null;
    let pendingConsolidateSince = 0;
    let fullShardDetectedSince = 0;
    let sawFirstSignal = false;
    let trackersUp = 0;
    let stunCursor = 0;
    let remotePeerSeenUntil = 0;
    let pcCreatedCount = 0;
    let lastPcCreatedAt = 0;
    let activeGentleGather = 0;
    let flapCooldownUntil = 0;
    let flapCount = 0;
    let linkDownForFlap = false;
    let flapRecordedOnDown = false;
    const pcCreationTimes = [];
    const peerFailState = new Map();
    const flapTimes = [];
    const lastPresenceReplyAt = new Map();
    const dirReports = new Map();

    const conns = new Map(); // remotePeerId -> conn record
    const pendingOffers = new Map(); // offer_id -> { pc, st, ev, createdAt, sdp }
    const trackerStates = [
      ...TRACKER_URLS.map((url, idx) => ({
        idx,
        url,
        isMqtt: false,
        ws: null,
        ready: false,
        backoffMs: 4000,
        nextRetryAt: 0,
        lastAnnounceAt: 0,
        connectTimer: null,
        lastRxAt: 0,
        lastReadyAt: 0,
        lastPingSentAt: 0,
        awaitingPong: false,
        pendingAnnounceAt: 0,
      })),
      {
        idx: TRACKER_URLS.length,
        url: MQTT_SIGNAL_URL,
        isMqtt: true,
        ws: null,
        ready: false,
        backoffMs: 4000,
        nextRetryAt: 0,
        lastAnnounceAt: 0,
        connectTimer: null,
        lastRxAt: 0,
        lastReadyAt: 0,
        lastPingSentAt: 0,
        awaitingPong: false,
        pendingAnnounceAt: 0,
      },
    ];

    const isGentle = () => isAndroidCellularConstrained();
    const activePeerDemand = () => performance.now() < remotePeerSeenUntil;
    const notePeerDemand = (ttlMs = 90000) => {
      remotePeerSeenUntil = Math.max(remotePeerSeenUntil, performance.now() + ttlMs);
    };
    const activeIceServers = () => {
      const gentle = isGentle();
      if (stunUrl) return gentle ? [{ urls: stunUrl }] : [{ urls: stunUrl }, DEFAULT_STUN[0]];
      if (gentle) return [DEFAULT_STUN[stunCursor % DEFAULT_STUN.length]];
      return [DEFAULT_STUN[0], DEFAULT_STUN[1]];
    };
    const signalTargetCount = () => (isGentle() ? Math.min(2, trackerStates.length) : trackerStates.length);
    const offerPoolTarget = () =>
      isGentle() ? (activePeerDemand() ? 1 : 0) : isCellularOrMobile() ? 2 : 4;

    function isPeerBackedOff(peerId) {
      if (!peerId) return false;
      const st = peerFailState.get(peerId);
      return !!(st && performance.now() < st.nextTryAt);
    }
    function recordPeerFailure(peerId) {
      if (!peerId) return;
      const cur = peerFailState.get(peerId) || { fails: 0, nextTryAt: 0 };
      cur.fails++;
      const waitMs = Math.min(60000, 5000 * Math.pow(2, Math.min(4, cur.fails - 1)));
      cur.nextTryAt = performance.now() + waitMs;
      peerFailState.set(peerId, cur);
    }
    function clearPeerFailure(peerId) {
      if (peerId) peerFailState.delete(peerId);
    }
    function canAllocatePeerConn() {
      if (closed || signalingSuspended) return false;
      if (!isGentle()) return true;
      const now = performance.now();
      if (now < flapCooldownUntil) return false;
      while (pcCreationTimes.length && now - pcCreationTimes[0] > 30000) pcCreationTimes.shift();
      if (pcCreationTimes.length >= 4) return false;
      if (now - lastPcCreatedAt < 500) return false;
      return true;
    }
    function markPeerConnAllocated() {
      const now = performance.now();
      lastPcCreatedAt = now;
      pcCreatedCount++;
      pcCreationTimes.push(now);
    }
    function makePeerConn() {
      markPeerConnAllocated();
      return new RTCPeerConnection({
        iceServers: activeIceServers(),
        bundlePolicy: "max-bundle",
        rtcpMuxPolicy: "require",
        iceCandidatePoolSize: 0,
      });
    }
    function currentFlapDelay(recentFlaps, gentle) {
      if (recentFlaps >= 4) return gentle ? 12000 : 2500;
      if (recentFlaps === 3) return gentle ? 7000 : 2000;
      if (recentFlaps === 2) return gentle ? 3000 : 1200;
      return gentle ? 1200 : 700;
    }
    function recordFlap(increment) {
      const now = performance.now();
      while (flapTimes.length && now - flapTimes[0] > 60000) flapTimes.shift();
      if (increment !== false) {
        flapTimes.push(now);
        flapCount++;
      }
      const gentle = isGentle();
      const recentFlaps = flapTimes.length;
      const delayMs = currentFlapDelay(recentFlaps, gentle);
      if (recentFlaps >= 4 && gentle) {
        flapCooldownUntil = Math.max(flapCooldownUntil, now + 20000);
        setStatus("5G signal settling (cooling down WebRTC)...");
      }
      return { delayMs, recentFlaps };
    }

    function openConnCount() {
      let n = 0;
      for (const c of conns.values()) if (c.open) n++;
      return n;
    }
    function readyOfferCount() {
      let n = 0;
      for (const c of pendingOffers.values()) if (c.sdp) n++;
      return n;
    }
    function openWsCount() {
      let n = 0;
      for (const s of trackerStates) if (s.ws) n++;
      return n;
    }
    function updateTrackersUp() {
      trackersUp = trackerStates.filter((x) => x.ready).length;
    }

    function closePeerConn(c) {
      if (!c) return;
      c.open = false;
      if (c.disconnectTimer) {
        clearTimeout(c.disconnectTimer);
        c.disconnectTimer = null;
      }
      if (c.st) {
        c.st.onmessage = null;
        c.st.onopen = null;
        c.st.onclose = null;
        try {
          c.st.close();
        } catch (_) {}
      }
      if (c.ev) {
        c.ev.onmessage = null;
        c.ev.onopen = null;
        c.ev.onclose = null;
        try {
          c.ev.close();
        } catch (_) {}
      }
      if (c.pc) {
        c.pc.onconnectionstatechange = null;
        c.pc.oniceconnectionstatechange = null;
        c.pc.ontrack = null;
        voice.dropVoicePc(c.pc);
        try {
          c.pc.close();
        } catch (_) {}
      }
    }

    function closeTrackerSocket(stEntry, code, reason, isZombie) {
      if (stEntry.connectTimer) {
        clearTimeout(stEntry.connectTimer);
        stEntry.connectTimer = null;
      }
      const ws = stEntry.ws;
      stEntry.ws = null;
      stEntry.ready = false;
      stEntry.awaitingPong = false;
      stEntry.pendingAnnounceAt = 0;
      if (ws) {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        if (stEntry.isMqtt && ws.readyState === WebSocket.OPEN) {
          try {
            ws.send(new Uint8Array([0xe0, 0x00]));
          } catch (_) {}
        }
        if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) {
          try {
            ws.close(code || 1000, reason || "");
          } catch (_) {}
        }
        if (isZombie) zombieCloses++;
        else cleanCloses++;
      }
      updateTrackersUp();
    }

    function scheduleRetry(stEntry, baseOverride) {
      const base = baseOverride || stEntry.backoffMs;
      const delay = Math.round(base * (0.75 + Math.random() * 0.5));
      stEntry.nextRetryAt = performance.now() + delay;
      if (!baseOverride) {
        stEntry.backoffMs = Math.min(60000, stEntry.backoffMs * 2);
      }
    }

    function sendPingToConn(c) {
      if (!c || !c.open || !c.ev || c.ev.readyState !== "open") return;
      const [buf, v] = header(T_PING, LEN[T_PING]);
      v.setUint32(12, Math.floor(performance.now()) >>> 0, true);
      try {
        c.ev.send(buf);
      } catch (_) {}
    }

    function attachDataChannels(c, remotePeerId) {
      c.remotePeerId = remotePeerId || c.remotePeerId || "";
      c.wasOpened = false;
      c.disconnectTimer = null;
      c.cleaned = false;
      c.st.binaryType = "arraybuffer";
      c.ev.binaryType = "arraybuffer";
      c.st.onmessage = (e) => onWire(e.data, c, false);
      c.ev.onmessage = (e) => onWire(e.data, c, true);
      c.ev.onopen = () => {
        if (closed || net.transport !== t) return;
        c.open = true;
        c.wasOpened = true;
        clearPeerFailure(c.remotePeerId);
        remotePeerSeenUntil = 0;
        if (isGentle()) {
          if (pendingDemandTimer) {
            clearTimeout(pendingDemandTimer);
            pendingDemandTimer = null;
          }
          for (const [oid, po] of [...pendingOffers]) {
            if (po !== c) {
              pendingOffers.delete(oid);
              closePeerConn(po);
            }
          }
        }
        if (c.disconnectTimer) {
          clearTimeout(c.disconnectTimer);
          c.disconnectTimer = null;
        }
        net.joinedAt = Math.min(net.joinedAt, performance.now());
        sendHello();
        sendMeta();
        setTimeout(() => sendPingToConn(c), 150);
        setStatus(`Connected (${net.peers.size + 1} peers | Room ${room} #${shard + 1})`);
        publishShardDir(true);
        emitState();
      };
      const teardown = () => {
        if (c.cleaned) return;
        c.cleaned = true;
        if (!c.wasOpened && c.remotePeerId) recordPeerFailure(c.remotePeerId);
        closePeerConn(c);
        if (c.offerId && pendingOffers.get(c.offerId) === c) pendingOffers.delete(c.offerId);
        if (c.remotePeerId && conns.get(c.remotePeerId) === c) conns.delete(c.remotePeerId);
        if (c.boundId) {
          const p = net.peers.get(c.boundId);
          if (p && p.conn === c) removePeer(c.boundId);
        }
        if (!closed && net.transport === t) {
          setStatus(
            openConnCount()
              ? `Connected (${net.peers.size + 1} peers | Room ${room} #${shard + 1})`
              : `Listening on Room ${room} (Shard ${shard + 1})...`
          );
          publishShardDir(true);
          emitState();
        }
      };
      c.ev.onclose = teardown;
      const handleState = () => {
        if (c.cleaned) return;
        const cs = c.pc.connectionState;
        const ice = c.pc.iceConnectionState;
        if (cs === "failed" || cs === "closed" || ice === "failed" || ice === "closed") {
          teardown();
          return;
        }
        if (cs === "connected" || ice === "connected" || ice === "completed") {
          if (c.disconnectTimer) {
            clearTimeout(c.disconnectTimer);
            c.disconnectTimer = null;
          }
          return;
        }
        if ((cs === "disconnected" || ice === "disconnected") && !c.disconnectTimer) {
          const disconnectGraceMs = isCellularOrMobile() ? 10000 : 5000;
          c.disconnectTimer = setTimeout(() => {
            c.disconnectTimer = null;
            if (!c.cleaned && (c.pc.connectionState === "disconnected" || c.pc.iceConnectionState === "disconnected")) {
              teardown();
            }
          }, disconnectGraceMs);
        }
      };
      c.pc.onconnectionstatechange = handleState;
      c.pc.oniceconnectionstatechange = handleState;
    }

    let offerPoolPromise = null;
    async function prepareOfferPool(targetCount) {
      if (closed || signalingSuspended) return;
      if (offerPoolPromise) {
        await offerPoolPromise;
        if (closed || signalingSuspended) return;
      }
      const gentle = isGentle();
      const mobile = isCellularOrMobile();
      if (gentle) {
        if (!activePeerDemand() || performance.now() < flapCooldownUntil) return;
      }
      const effectiveTarget = gentle ? Math.min(1, targetCount) : mobile ? Math.min(2, targetCount) : Math.min(4, targetCount);
      const readyOffers = [...pendingOffers.values()].filter((c) => !!c.sdp).length;
      const needed = Math.max(0, effectiveTarget - readyOffers);
      if (needed === 0) return;

      async function createOneOffer() {
        if (closed || signalingSuspended || (gentle && activeGentleGather > 0) || !canAllocatePeerConn()) return false;
        activeGentleGather++;
        const offerIdBytes = new Uint32Array(3);
        crypto.getRandomValues(offerIdBytes);
        const offerId = Array.from(offerIdBytes, (x) => x.toString(16).padStart(8, "0")).join("").slice(0, 20);
        const pc = makePeerConn();
        voice.attachVoiceHandlers(pc, true);
        const st = pc.createDataChannel("st", { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
        const ev = pc.createDataChannel("ev", { negotiated: true, id: 1, ordered: true });
        const c = { pc, st, ev, open: false, wasOpened: false, bindsId: true, boundId: 0, offerId, createdAt: performance.now(), sdp: "" };
        attachDataChannels(c, null);
        pendingOffers.set(offerId, c);
        try {
          await pc.setLocalDescription(await pc.createOffer());
          const gotSrflx = await iceGathered(pc, gentle ? 2500 : 1800);
          if (gentle && !gotSrflx && !stunUrl) {
            stunCursor = (stunCursor + 1) % DEFAULT_STUN.length;
          }
          if (closed || signalingSuspended || !pc.localDescription || !pendingOffers.has(offerId) || (gentle && !activePeerDemand())) {
            pendingOffers.delete(offerId);
            closePeerConn(c);
            return false;
          }
          c.sdp = pc.localDescription.sdp;
          return true;
        } catch (_) {
          pendingOffers.delete(offerId);
          closePeerConn(c);
          return false;
        } finally {
          activeGentleGather = Math.max(0, activeGentleGather - 1);
        }
      }

      offerPoolPromise = (async () => {
        if (gentle || mobile) {
          for (let i = 0; i < needed; i++) {
            if (closed || signalingSuspended) break;
            await createOneOffer();
            if (i + 1 < needed && !closed && !signalingSuspended) {
              await new Promise((r) => setTimeout(r, 250));
            }
          }
        } else {
          for (let i = 0; i < needed; i += 2) {
            if (closed || signalingSuspended) break;
            const batch = [createOneOffer()];
            if (i + 1 < needed) batch.push(createOneOffer());
            await Promise.all(batch);
          }
        }
      })();
      try {
        await offerPoolPromise;
      } finally {
        offerPoolPromise = null;
      }
    }

    function sendAnnounce(stEntry, forceOffers) {
      if (closed || signalingSuspended || !stEntry.ws || stEntry.ws.readyState !== WebSocket.OPEN) return;
      if (stEntry.ws.bufferedAmount > 65536) {
        closeTrackerSocket(stEntry, 4003, "backpressure", true);
        scheduleRetry(stEntry);
        return;
      }
      const now = performance.now();
      const gentle = isGentle();
      const minGap = forceOffers ? (gentle ? 800 : 300) : gentle ? 3000 : 1200;
      if (now - stEntry.lastAnnounceAt < minGap) return;
      const roomSlotsLeft = Math.max(0, MESH_MAX_REMOTES - openConnCount());
      const offersPayload = [];
      if (roomSlotsLeft > 0) {
        const ready = [];
        for (const entry of pendingOffers) {
          if (entry[1].sdp) ready.push(entry);
        }
        if (ready.length === 0) {
          if (!gentle) return;
          if (now - stEntry.lastAnnounceAt < (forceOffers ? 2500 : 12000)) return;
        } else {
          const rot = (stEntry.idx || 0) % ready.length;
          const limit = Math.min(4, ready.length);
          for (let k = 0; k < limit; k++) {
            const [oid, c] = ready[(rot + k) % ready.length];
            offersPayload.push({ offer_id: oid, offer: { type: "offer", sdp: c.sdp } });
          }
        }
      }
      const payload = {
        action: "announce",
        info_hash: infoHash,
        peer_id: myPeerId,
        numwant: roomSlotsLeft > 0 ? 5 : 0,
        uploaded: 0,
        downloaded: 0,
        left: 1,
      };
      if (offersPayload.length && (forceOffers || roomSlotsLeft > 0)) payload.offers = offersPayload;
      try {
        if (stEntry.isMqtt) {
          stEntry.ws.send(mqttPublishPkt("ciphercord/v1/" + infoHash, JSON.stringify(payload)));
        } else {
          stEntry.ws.send(JSON.stringify(payload));
          stEntry.pendingAnnounceAt = performance.now();
        }
        stEntry.lastAnnounceAt = performance.now();
      } catch (_) {}
    }

    function getReadyMqttEntry() {
      return trackerStates.find((x) => x.isMqtt && x.ready && x.ws && x.ws.readyState === WebSocket.OPEN) || null;
    }

    function publishShardDir(force, overrideObj) {
      if (closed && !overrideObj) return;
      if (!overrideObj && signalingSuspended) return;
      const stEntry = getReadyMqttEntry();
      if (!stEntry) return;
      const now = performance.now();
      if (!overrideObj) {
        const isSolo = openConnCount() === 0;
        const anchorFallback = now - lastDirSeenForMyShardAt > 10000;
        if (!isSolo && net.anchorId !== myId && !anchorFallback) return;
        const minGap = force ? 800 : isGentle() ? 6500 : 4500;
        if (now - lastDirPubAt < minGap) return;
      }
      const memberSet = new Set([myPeerId]);
      for (const c of conns.values()) {
        if (c && c.open && c.remotePeerId && memberSet.size < MAX_SHARD_SIZE) {
          memberSet.add(c.remotePeerId);
        }
      }
      const members = [...memberSet].sort();
      const size = Math.min(MAX_SHARD_SIZE, Math.max(members.length, net.peers.size + 1));
      const obj = overrideObj || {
        t: "sdir",
        room: roomKey,
        shard,
        from: myPeerId,
        members,
        size,
        full: size >= MAX_SHARD_SIZE,
      };
      try {
        stEntry.ws.send(mqttPublishPkt(dirTopic, JSON.stringify(obj)));
        if (!overrideObj) lastDirPubAt = now;
      } catch (_) {}
    }

    function handleDirMsg(stEntry, raw) {
      if (closed || !raw) return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== "object" || msg.room !== roomKey) return;
      if (typeof msg.from !== "string" || !msg.from || msg.from === myPeerId || msg.from.length > 32) return;
      const now = performance.now();
      if (msg.t === "sdir_req") {
        if (now - lastDirReqReplyAt >= 1200) {
          lastDirReqReplyAt = now;
          publishShardDir(true);
        }
        return;
      }
      if (msg.t === "sdir") {
        if (!Number.isInteger(msg.shard) || msg.shard < 0 || msg.shard >= MAX_SHARDS) return;
        if (msg.leaving || msg.size === 0 || (Array.isArray(msg.members) && msg.members.length === 0)) {
          dirReports.delete(msg.from);
          return;
        }
        const validMembers = Array.isArray(msg.members)
          ? msg.members.filter((m) => typeof m === "string" && m.length > 0 && m.length <= 32).slice(0, MAX_SHARD_SIZE)
          : [msg.from];
        if (validMembers.length === 0) validMembers.push(msg.from);
        const rawSize = Number(msg.size);
        const size = Math.max(1, Math.min(MAX_SHARD_SIZE, Number.isFinite(rawSize) ? rawSize | 0 : validMembers.length));
        dirReports.set(msg.from, {
          shard: msg.shard,
          members: new Set(validMembers),
          size: Math.max(size, validMembers.length),
          at: now,
        });
        if (msg.shard === shard) {
          lastDirSeenForMyShardAt = now;
        }
      }
    }

    function computeShardSummary() {
      const now = performance.now();
      for (const [fid, rep] of dirReports) {
        if (now - rep.at > DIR_TTL_MS) dirReports.delete(fid);
      }
      const memberLatest = new Map();
      const shardMeta = new Map();
      for (const rep of dirReports.values()) {
        for (const m of rep.members) {
          const prev = memberLatest.get(m);
          if (!prev || rep.at >= prev.at) memberLatest.set(m, { shard: rep.shard, at: rep.at });
        }
        const sm = shardMeta.get(rep.shard);
        if (!sm || rep.at >= sm.freshestAt) {
          shardMeta.set(rep.shard, { shard: rep.shard, freshestSize: rep.size, freshestAt: rep.at });
        }
      }
      const localMembers = new Set([myPeerId]);
      memberLatest.set(myPeerId, { shard, at: now + 1 });
      for (const c of conns.values()) {
        if (c && c.open && c.remotePeerId) {
          localMembers.add(c.remotePeerId);
          memberLatest.set(c.remotePeerId, { shard, at: now + 1 });
        }
      }
      const shardMap = new Map();
      const ensure = (s) => {
        let ent = shardMap.get(s);
        if (!ent) {
          const sm = shardMeta.get(s);
          ent = { shard: s, members: new Set(), count: 0, freshestSize: sm ? sm.freshestSize : 0 };
          shardMap.set(s, ent);
        }
        return ent;
      };
      ensure(shard);
      for (const [pid, info] of memberLatest) {
        ensure(info.shard).members.add(pid);
      }
      const myLocalSize = Math.min(MAX_SHARD_SIZE, Math.max(localMembers.size, net.peers.size + 1));
      const shards = [];
      let totalKnownPeers = 0;
      let myShardCount = myLocalSize;
      for (const ent of shardMap.values()) {
        if (ent.shard === shard) {
          ent.count = Math.min(MAX_SHARD_SIZE, Math.max(myLocalSize, ent.members.size));
          myShardCount = ent.count;
        } else {
          ent.count = Math.min(MAX_SHARD_SIZE, Math.max(ent.members.size, ent.freshestSize || 0));
        }
        if (ent.count > 0) {
          shards.push({ shard: ent.shard, count: ent.count });
          totalKnownPeers += ent.count;
        }
      }
      shards.sort((a, b) => a.shard - b.shard);
      return { shards, totalKnownPeers, myShardCount };
    }

    function pickOverflowShard(summary) {
      const partial = (summary && summary.shards ? summary.shards : [])
        .filter((s) => s.shard !== shard && s.count > 0 && s.count < MAX_SHARD_SIZE)
        .sort((a, b) => b.count - a.count || a.shard - b.shard);
      if (partial.length > 0) return partial[0].shard;
      const fullSet = new Set(
        (summary && summary.shards ? summary.shards : [])
          .filter((s) => s.count >= MAX_SHARD_SIZE)
          .map((s) => s.shard)
      );
      for (let i = 0; i < MAX_SHARDS; i++) {
        if (i !== shard && !fullSet.has(i)) return i;
      }
      return (shard + 1) % MAX_SHARDS;
    }

    function pickConsolidationTarget(summary, readOnly) {
      if (closed || signalingSuspended) return null;
      const now = performance.now();
      if (now - lastShardSwitchAt < 12000) return null;
      if (isGentle() && (now < flapCooldownUntil || activeGentleGather > 0)) return null;
      for (const c of conns.values()) {
        if (!c.open && now - (c.createdAt || 0) < 6000) return null;
      }

      if (openConnCount() === 0) {
        let seesFullRemoteOnMyShard = false;
        for (const rep of dirReports.values()) {
          if (now - rep.at < DIR_TTL_MS && rep.shard === shard && rep.size >= MAX_SHARD_SIZE && !rep.members.has(myPeerId)) {
            seesFullRemoteOnMyShard = true;
            break;
          }
        }
        if (seesFullRemoteOnMyShard) {
          const since = fullShardDetectedSince || now;
          if (!readOnly && !fullShardDetectedSince) fullShardDetectedSince = now;
          if (now - since >= 4000) {
            return { target: pickOverflowShard(summary), reason: "full", dwellMs: 0 };
          }
        } else if (!readOnly) {
          fullShardDetectedSince = 0;
        }
      } else if (!readOnly) {
        fullShardDetectedSince = 0;
      }

      if (summary.shards.length >= 2 && summary.totalKnownPeers <= MAX_SHARD_SIZE) {
        const best = [...summary.shards].sort((a, b) => b.count - a.count || a.shard - b.shard)[0];
        if (best && best.shard !== shard) {
          return { target: best.shard, reason: "consolidate", dwellMs: openConnCount() === 0 ? 2500 : 6000 };
        }
      }

      const nonFull = summary.shards.filter((s) => s.count < MAX_SHARD_SIZE);
      if (nonFull.length >= 2) {
        const donor = [...nonFull].sort((a, b) => a.count - b.count || b.shard - a.shard)[0];
        if (donor && donor.shard === shard) {
          const receiver = nonFull
            .filter((s) => s.shard !== donor.shard && s.count + donor.count <= MAX_SHARD_SIZE)
            .sort((a, b) => b.count - a.count || a.shard - b.shard)[0];
          if (receiver) {
            return { target: receiver.shard, reason: "consolidate", dwellMs: openConnCount() === 0 ? 3000 : 7000 };
          }
        }
      }

      if (
        shard > 0 &&
        openConnCount() === 0 &&
        summary.myShardCount <= 1 &&
        summary.shards.length <= 1 &&
        now - shardJoinedAt >= 18000 &&
        now - lastRemoteSignalOnShardAt >= 15000
      ) {
        return { target: 0, reason: "return", dwellMs: 0 };
      }
      return null;
    }

    function switchShard(targetShard, reason) {
      if (closed || !Number.isInteger(targetShard) || targetShard < 0 || targetShard >= MAX_SHARDS || targetShard === shard) return;
      if (migrateTimer) {
        clearTimeout(migrateTimer);
        migrateTimer = null;
      }
      if (pendingDemandTimer) {
        clearTimeout(pendingDemandTimer);
        pendingDemandTimer = null;
      }
      const now = performance.now();
      const oldShard = shard;
      const oldInfoHash = infoHash;

      for (const stEntry of trackerStates) {
        if (!stEntry.ready || !stEntry.ws || stEntry.ws.readyState !== WebSocket.OPEN) continue;
        if (!stEntry.isMqtt) {
          try {
            stEntry.ws.send(
              JSON.stringify({
                action: "announce",
                event: "stopped",
                info_hash: oldInfoHash,
                peer_id: myPeerId,
                uploaded: 0,
                downloaded: 0,
                left: 0,
              })
            );
          } catch (_) {}
        } else {
          try {
            stEntry.ws.send(mqttUnsubscribePkt(nextPktId(), "ciphercord/v1/" + oldInfoHash));
          } catch (_) {}
          if (reason !== "full") {
            publishShardDir(true, {
              t: "sdir",
              room: roomKey,
              shard: oldShard,
              from: myPeerId,
              members: [],
              size: 0,
              leaving: true,
            });
          }
        }
      }

      for (const c of conns.values()) closePeerConn(c);
      conns.clear();
      for (const id of [...net.peers.keys()]) removePeer(id);
      for (const c of pendingOffers.values()) closePeerConn(c);
      pendingOffers.clear();
      peerFailState.clear();

      shard = targetShard;
      net.shard = shard;
      infoHash = makeInfoHash(room, shard);
      shardJoinedAt = now;
      lastShardSwitchAt = now;
      shardSwitches++;
      pendingConsolidateTarget = null;
      pendingConsolidateSince = 0;
      fullShardDetectedSince = 0;
      lastDirSeenForMyShardAt = 0;
      lastRemoteSignalOnShardAt = 0;
      remotePeerSeenUntil = 0;
      updateAnchorElection();

      const mqttEntry = getReadyMqttEntry();
      if (mqttEntry) {
        try {
          mqttEntry.ws.send(mqttSubscribePkt(nextPktId(), "ciphercord/v1/" + infoHash));
        } catch (_) {}
      }
      publishShardDir(true);

      if (isGentle()) {
        let targetHasPeers = false;
        for (const rep of dirReports.values()) {
          if (now - rep.at < DIR_TTL_MS && rep.shard === shard && rep.size > 0) {
            targetHasPeers = true;
            break;
          }
        }
        if (targetHasPeers) notePeerDemand(45000);
      }

      prepareOfferPool(offerPoolTarget()).then(() => {
        if (closed || signalingSuspended) return;
        for (const stEntry of trackerStates) {
          if (!stEntry.ready) continue;
          stEntry.lastAnnounceAt = 0;
          sendAnnounce(stEntry, offerPoolTarget() > 0);
        }
      });
      setStatus(
        reason === "full"
          ? `Shard full, switching to Shard ${shard + 1}...`
          : reason === "return"
          ? `Returning to Shard ${shard + 1}...`
          : `Merging into Shard ${shard + 1}...`
      );
      emitState();
    }

    function sendSignalObj(stEntry, obj) {
      if (closed || !stEntry.ws || stEntry.ws.readyState !== WebSocket.OPEN) return;
      const raw = JSON.stringify(obj);
      if (stEntry.isMqtt) {
        stEntry.ws.send(mqttPublishPkt("ciphercord/v1/" + infoHash, raw));
      } else {
        stEntry.ws.send(raw);
      }
    }

    async function handleTrackerMsg(stEntry, raw) {
      if (closed) return;
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch (_) {
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg["failure reason"]) {
        stEntry.lastError = String(msg["failure reason"]);
        return;
      }
      if (msg.info_hash && msg.info_hash !== infoHash) return;
      if (msg.to_peer_id && msg.to_peer_id !== myPeerId) return;
      if (!msg.peer_id && (typeof msg.incomplete === "number" || typeof msg.complete === "number")) {
        const swarmCount = (Number(msg.incomplete) || 0) + (Number(msg.complete) || 0);
        if (swarmCount > openConnCount() + 1 && openConnCount() < MESH_MAX_REMOTES) {
          notePeerDemand();
          if (isGentle() && readyOfferCount() === 0 && !pendingDemandTimer && performance.now() >= flapCooldownUntil) {
            pendingDemandTimer = setTimeout(async () => {
              pendingDemandTimer = null;
              if (closed || signalingSuspended || net.transport !== t) return;
              if (
                openConnCount() < MESH_MAX_REMOTES &&
                readyOfferCount() === 0 &&
                performance.now() >= flapCooldownUntil &&
                activePeerDemand()
              ) {
                await prepareOfferPool(1);
                if (closed || signalingSuspended || net.transport !== t || readyOfferCount() === 0) return;
                for (const s of trackerStates) {
                  if (s.ready) sendAnnounce(s, true);
                }
              }
            }, 1400);
          }
        }
        if (swarmCount > MESH_MAX_REMOTES + 1 && openConnCount() === 0 && sawFirstSignal && performance.now() - shardJoinedAt >= 16000) {
          switchShard(pickOverflowShard(computeShardSummary()), "full");
        }
      }
      if (!msg.peer_id || msg.peer_id === myPeerId) return;
      lastRemoteSignalOnShardAt = performance.now();
      const knownOpen = conns.get(msg.peer_id);
      if (!(knownOpen && knownOpen.open)) notePeerDemand();

      const halfOpenMs = isCellularOrMobile() ? 9000 : 4500;

      // MQTT broadcast fan-out
      if (Array.isArray(msg.offers) && msg.offers.length && !msg.offer) {
        if (isPeerBackedOff(msg.peer_id)) return;
        const existing = conns.get(msg.peer_id);
        const staleHalfOpen =
          existing &&
          !existing.open &&
          (performance.now() - (existing.createdAt || 0) >= halfOpenMs ||
            existing.pc.connectionState === "failed" ||
            existing.pc.connectionState === "closed");
        const canAnswer = myPeerId > msg.peer_id || (isGentle() && pendingOffers.size === 0);
        if (canAnswer && (!existing || staleHalfOpen) && openConnCount() < MESH_MAX_REMOTES) {
          let h = 0;
          for (let i = 0; i < myPeerId.length; i++) h = (h * 31 + myPeerId.charCodeAt(i)) | 0;
          const pick = msg.offers[Math.abs(h) % msg.offers.length];
          if (pick && pick.offer && pick.offer_id) {
            await handleTrackerMsg(
              stEntry,
              JSON.stringify({
                info_hash: infoHash,
                peer_id: msg.peer_id,
                offer_id: pick.offer_id,
                offer: pick.offer,
              })
            );
          }
        } else if (myPeerId < msg.peer_id && (!existing || !existing.open)) {
          if (pendingOffers.size > 0) {
            sendAnnounce(stEntry, true);
          } else if (isGentle() && performance.now() >= flapCooldownUntil) {
            await prepareOfferPool(1);
            if (!closed && !signalingSuspended && readyOfferCount() > 0) sendAnnounce(stEntry, true);
          }
        }
        return;
      }

      // Lightweight presence announce
      if (!msg.offer && !msg.answer && (!Array.isArray(msg.offers) || !msg.offers.length)) {
        if (isPeerBackedOff(msg.peer_id)) return;
        const existing = conns.get(msg.peer_id);
        const staleHalfOpen =
          existing &&
          !existing.open &&
          (performance.now() - (existing.createdAt || 0) >= halfOpenMs ||
            existing.pc.connectionState === "failed" ||
            existing.pc.connectionState === "closed");
        if ((!existing || staleHalfOpen) && openConnCount() < MESH_MAX_REMOTES) {
          if (!isGentle() && readyOfferCount() > 0) {
            sendAnnounce(stEntry, true);
          } else if (isGentle() && performance.now() >= flapCooldownUntil) {
            if (myPeerId < msg.peer_id) {
              if (readyOfferCount() === 0) await prepareOfferPool(1);
              if (!closed && !signalingSuspended && readyOfferCount() > 0) sendAnnounce(stEntry, true);
            } else if (stEntry.isMqtt && !msg.to_peer_id) {
              const nowPr = performance.now();
              const prevPr = lastPresenceReplyAt.get(msg.peer_id) || 0;
              if (nowPr - prevPr > 5000) {
                lastPresenceReplyAt.set(msg.peer_id, nowPr);
                try {
                  sendSignalObj(stEntry, {
                    action: "announce",
                    info_hash: infoHash,
                    peer_id: myPeerId,
                    to_peer_id: msg.peer_id,
                    numwant: 5,
                  });
                } catch (_) {}
              }
            }
          }
        }
        return;
      }

      // Incoming WebRTC offer
      if (msg.offer && msg.offer.type === "offer" && typeof msg.offer.sdp === "string" && msg.offer_id) {
        if (openConnCount() >= MESH_MAX_REMOTES) return;
        if (isPeerBackedOff(msg.peer_id)) return;
        if (myPeerId < msg.peer_id && pendingOffers.size > 0) return;
        const existing = conns.get(msg.peer_id);
        if (existing) {
          if (existing.open || myPeerId < msg.peer_id) return;
          if (existing.offerId && existing.offerId === msg.offer_id) return;
          if (
            performance.now() - (existing.createdAt || 0) < halfOpenMs &&
            existing.pc.connectionState !== "failed" &&
            existing.pc.connectionState !== "closed"
          ) {
            return;
          }
          closePeerConn(existing);
          conns.delete(msg.peer_id);
        }
        if (isGentle()) {
          if (activeGentleGather > 0) return;
          if (pendingDemandTimer) {
            clearTimeout(pendingDemandTimer);
            pendingDemandTimer = null;
          }
          for (const [oid, po] of [...pendingOffers]) {
            pendingOffers.delete(oid);
            closePeerConn(po);
          }
        }
        if (!canAllocatePeerConn()) return;
        activeGentleGather++;
        let pc = null;
        let c = null;
        try {
          pc = makePeerConn();
          voice.attachVoiceHandlers(pc, false);
          const st = pc.createDataChannel("st", { negotiated: true, id: 0, ordered: false, maxRetransmits: 0 });
          const ev = pc.createDataChannel("ev", { negotiated: true, id: 1, ordered: true });
          c = { pc, st, ev, open: false, wasOpened: false, bindsId: true, boundId: 0, offerId: msg.offer_id, createdAt: performance.now() };
          attachDataChannels(c, msg.peer_id);
          conns.set(msg.peer_id, c);
          await pc.setRemoteDescription({ type: "offer", sdp: msg.offer.sdp });
          await voice.ensureAnswererAudio(pc);
          await pc.setLocalDescription(await pc.createAnswer());
          const gotSrflx = await iceGathered(pc, isGentle() ? 3000 : 2400);
          if (isGentle() && !gotSrflx && !stunUrl) {
            stunCursor = (stunCursor + 1) % DEFAULT_STUN.length;
          }
          if (closed || signalingSuspended || !pc.localDescription) return;
          const answerObj = {
            action: "announce",
            info_hash: infoHash,
            peer_id: myPeerId,
            to_peer_id: msg.peer_id,
            offer_id: msg.offer_id,
            answer: { type: "answer", sdp: pc.localDescription.sdp },
          };
          let sent = false;
          if (stEntry.ws && stEntry.ws.readyState === WebSocket.OPEN) {
            sendSignalObj(stEntry, answerObj);
            sent = true;
          }
          const mqttEntry = trackerStates.find((x) => x.isMqtt && x.ready && x.ws && x.ws.readyState === WebSocket.OPEN);
          if (mqttEntry && mqttEntry !== stEntry) {
            sendSignalObj(mqttEntry, answerObj);
            sent = true;
          }
          if (!sent) {
            const fallbackEntry = trackerStates.find((x) => x.ready && x.ws && x.ws.readyState === WebSocket.OPEN);
            if (fallbackEntry) sendSignalObj(fallbackEntry, answerObj);
          }
        } catch (_) {
          if (c && conns.get(msg.peer_id) === c) conns.delete(msg.peer_id);
          if (c) closePeerConn(c);
        } finally {
          activeGentleGather = Math.max(0, activeGentleGather - 1);
        }
        return;
      }

      // Incoming answer to pre-generated offer
      if (msg.answer && msg.answer.type === "answer" && typeof msg.answer.sdp === "string" && msg.offer_id) {
        const c = pendingOffers.get(msg.offer_id);
        if (!c || c.pc.signalingState !== "have-local-offer") return;
        const dup = conns.get(msg.peer_id);
        if (dup && dup !== c) {
          if (dup.open || myPeerId > msg.peer_id) {
            pendingOffers.delete(msg.offer_id);
            closePeerConn(c);
            return;
          }
          closePeerConn(dup);
        }
        pendingOffers.delete(msg.offer_id);
        c.remotePeerId = msg.peer_id;
        c.createdAt = performance.now();
        conns.set(msg.peer_id, c);
        try {
          await c.pc.setRemoteDescription({ type: "answer", sdp: msg.answer.sdp });
        } catch (_) {
          if (conns.get(msg.peer_id) === c) conns.delete(msg.peer_id);
          closePeerConn(c);
        }
      }
    }

    function connectTracker(stEntry) {
      if (closed || signalingSuspended || stEntry.ws || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      try {
        const ws = stEntry.isMqtt ? new WebSocket(stEntry.url, ["mqtt"]) : new WebSocket(stEntry.url);
        if (stEntry.isMqtt) ws.binaryType = "arraybuffer";
        stEntry.ws = ws;
        stEntry.ready = false;
        stEntry.awaitingPong = false;
        stEntry.pendingAnnounceAt = 0;
        if (stEntry.connectTimer) clearTimeout(stEntry.connectTimer);
        stEntry.connectTimer = setTimeout(() => {
          if (stEntry.ws === ws && ws.readyState === WebSocket.CONNECTING) {
            closeTrackerSocket(stEntry, 4000, "connect-timeout", true);
            if (!closed && !signalingSuspended) scheduleRetry(stEntry);
            emitState();
          }
        }, 10000);
        ws.onopen = async () => {
          if (stEntry.connectTimer) {
            clearTimeout(stEntry.connectTimer);
            stEntry.connectTimer = null;
          }
          if (closed || signalingSuspended || stEntry.ws !== ws) {
            if (stEntry.ws === ws) closeTrackerSocket(stEntry, 1000, "closed", false);
            else {
              ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
              try {
                ws.close(1000, "closed");
              } catch (_) {}
            }
            return;
          }
          const now = performance.now();
          stEntry.lastRxAt = now;
          if (stEntry.isMqtt) {
            try {
              ws.send(mqttConnectPkt("cc_" + myPeerId.slice(6), isGentle() ? 45 : 30));
            } catch (_) {}
            return;
          }
          stEntry.ready = true;
          stEntry.lastReadyAt = now;
          if (!sawFirstSignal) {
            sawFirstSignal = true;
            shardJoinedAt = now;
          }
          updateTrackersUp();
          const sigTarget = signalTargetCount();
          setStatus(
            openConnCount()
              ? `Connected (${net.peers.size + 1} peers | Room ${room} #${shard + 1})`
              : `Room ${room} ready (Signal ${Math.min(trackersUp, sigTarget)}/${sigTarget})`
          );
          const initTarget = offerPoolTarget();
          if (openConnCount() < MESH_MAX_REMOTES && initTarget > 0) await prepareOfferPool(initTarget);
          if (closed || signalingSuspended || stEntry.ws !== ws) return;
          sendAnnounce(stEntry, true);
          emitState();
        };
        ws.onmessage = async (e) => {
          if (stEntry.ws !== ws || closed) return;
          const now = performance.now();
          stEntry.lastRxAt = now;
          stEntry.pendingAnnounceAt = 0;
          if (stEntry.isMqtt && e.data instanceof ArrayBuffer) {
            for (const pkt of mqttDecodePackets(e.data)) {
              if (pkt.type === 2) {
                stEntry.ready = true;
                stEntry.lastReadyAt = now;
                if (!sawFirstSignal) {
                  sawFirstSignal = true;
                  shardJoinedAt = now;
                }
                updateTrackersUp();
                try {
                  ws.send(mqttSubscribePkt(nextPktId(), "ciphercord/v1/" + infoHash));
                  ws.send(mqttSubscribePkt(nextPktId(), dirTopic));
                } catch (_) {}
                publishShardDir(true);
                try {
                  ws.send(mqttPublishPkt(dirTopic, JSON.stringify({ t: "sdir_req", room: roomKey, from: myPeerId })));
                } catch (_) {}
                const sigTarget = signalTargetCount();
                setStatus(
                  openConnCount()
                    ? `Connected (${net.peers.size + 1} peers | Room ${room} #${shard + 1})`
                    : `Room ${room} ready (Signal ${Math.min(trackersUp, sigTarget)}/${sigTarget})`
                );
                const initTarget = offerPoolTarget();
                if (openConnCount() < MESH_MAX_REMOTES && initTarget > 0) await prepareOfferPool(initTarget);
                if (closed || signalingSuspended || stEntry.ws !== ws) return;
                sendAnnounce(stEntry, true);
                emitState();
              } else if (pkt.type === 13) {
                stEntry.awaitingPong = false;
              } else if (pkt.type === 3 && pkt.text) {
                if (pkt.topic === dirTopic) handleDirMsg(stEntry, pkt.text);
                else handleTrackerMsg(stEntry, pkt.text);
              }
            }
          } else if (typeof e.data === "string") {
            handleTrackerMsg(stEntry, e.data);
          }
        };
        const onDown = () => {
          if (stEntry.ws !== ws) return;
          closeTrackerSocket(stEntry, 1000, "down", false);
          if (!closed && !signalingSuspended && (typeof navigator === "undefined" || navigator.onLine !== false)) {
            scheduleRetry(stEntry);
          }
          emitState();
        };
        ws.onerror = onDown;
        ws.onclose = onDown;
      } catch (_) {
        closeTrackerSocket(stEntry, 1000, "err", false);
        if (!closed && !signalingSuspended && (typeof navigator === "undefined" || navigator.onLine !== false)) {
          scheduleRetry(stEntry);
        }
      }
    }

    const startGentle = isGentle();
    const startMobile = isCellularOrMobile();
    const startNow = performance.now();
    for (const stEntry of trackerStates) {
      if (startGentle) {
        if (stEntry.idx === 0) connectTracker(stEntry);
        else if (stEntry.isMqtt) stEntry.nextRetryAt = startNow + 1200;
        else stEntry.nextRetryAt = startNow + 6000;
      } else if (!startMobile || stEntry.isMqtt || stEntry.idx === 0) {
        connectTracker(stEntry);
      } else {
        stEntry.nextRetryAt = startNow + stEntry.idx * 600;
      }
    }

    const maintTimer = setInterval(async () => {
      if (closed || net.transport !== t || signalingSuspended || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
      const now = performance.now();
      const gentle = isGentle();
      const mobile = isCellularOrMobile();
      const offerTarget = offerPoolTarget();
      const offerTtlMs = gentle ? 120000 : mobile ? 90000 : 45000;
      const effOfferTtlMs = gentle && !activePeerDemand() ? 8000 : offerTtlMs;
      for (const [oid, c] of [...pendingOffers]) {
        if (now - c.createdAt > effOfferTtlMs) {
          pendingOffers.delete(oid);
          closePeerConn(c);
        }
      }
      const staleConnMs = mobile ? 16000 : 10000;
      for (const [pid, c] of [...conns]) {
        if (!c.open && now - (c.createdAt || 0) > staleConnMs) {
          conns.delete(pid);
          recordPeerFailure(pid);
          closePeerConn(c);
        }
      }
      const slotsLeft = Math.max(0, MESH_MAX_REMOTES - openConnCount());
      if (slotsLeft > 0 && offerTarget > 0 && readyOfferCount() < offerTarget) {
        await prepareOfferPool(offerTarget);
        if (closed || signalingSuspended) return;
      }
      let primaryKeep = null;
      if (slotsLeft === 0) {
        primaryKeep = trackerStates.find((x) => x.isMqtt && x.ready) || trackerStates.find((x) => x.ready) || null;
      }
      let wtSocketActive = trackerStates.some((x) => !x.isMqtt && x.ws);
      for (const stEntry of trackerStates) {
        if (slotsLeft === 0 && primaryKeep && stEntry !== primaryKeep) {
          if (stEntry.ws) closeTrackerSocket(stEntry, 1000, "shard-full", false);
          continue;
        }
        if (stEntry.ready && now - stEntry.lastReadyAt >= 8000) {
          stEntry.backoffMs = 4000;
        }
        if (!stEntry.ws && now >= stEntry.nextRetryAt) {
          if (stEntry.isMqtt || !gentle || !wtSocketActive) {
            connectTracker(stEntry);
            if (!stEntry.isMqtt && stEntry.ws) wtSocketActive = true;
          }
          continue;
        }
        if (stEntry.ws && stEntry.ws.readyState === WebSocket.OPEN && stEntry.ws.bufferedAmount > 65536) {
          closeTrackerSocket(stEntry, 4003, "backpressure", true);
          scheduleRetry(stEntry);
          continue;
        }
        if (stEntry.ready) {
          if (stEntry.isMqtt) {
            if (stEntry.awaitingPong && now - stEntry.lastPingSentAt > 8000) {
              closeTrackerSocket(stEntry, 4001, "ping-timeout", true);
              scheduleRetry(stEntry);
              continue;
            }
            const mqttPingMs = gentle ? 25000 : 18000;
            if (!stEntry.awaitingPong && now - stEntry.lastRxAt >= mqttPingMs && stEntry.ws && stEntry.ws.readyState === WebSocket.OPEN) {
              try {
                stEntry.ws.send(new Uint8Array([0xc0, 0x00]));
                stEntry.awaitingPong = true;
                stEntry.lastPingSentAt = now;
              } catch (_) {}
            }
          } else if (stEntry.pendingAnnounceAt > 0 && now - stEntry.pendingAnnounceAt > 15000) {
            closeTrackerSocket(stEntry, 4002, "announce-timeout", true);
            scheduleRetry(stEntry);
            continue;
          }
          const announcePeriod = gentle
            ? !activePeerDemand()
              ? 15000
              : openConnCount() === 0
              ? 10000
              : slotsLeft > 0
              ? 20000
              : 75000
            : mobile
            ? openConnCount() === 0
              ? 8000
              : slotsLeft > 0
              ? 18000
              : 75000
            : openConnCount() === 0
            ? 4500
            : slotsLeft > 0
            ? now - shardJoinedAt < 45000
              ? 6500
              : 15000
            : 60000;
          if (now - stEntry.lastAnnounceAt >= announcePeriod) {
            sendAnnounce(stEntry, slotsLeft > 0);
          }
        }
      }
      publishShardDir(false);
      const dirSummary = computeShardSummary();
      const plan = pickConsolidationTarget(dirSummary);
      if (!plan) {
        pendingConsolidateTarget = null;
        pendingConsolidateSince = 0;
      } else {
        if (pendingConsolidateTarget !== plan.target) {
          pendingConsolidateTarget = plan.target;
          pendingConsolidateSince = now;
        }
        if (now - pendingConsolidateSince >= plan.dwellMs) {
          if (openConnCount() > 0 && plan.reason === "consolidate") {
            if (net.anchorId === myId) {
              if (!migrateTimer) {
                const [mbuf, mv] = header(T_SHARD_MOVE, LEN[T_SHARD_MOVE]);
                mv.setUint8(12, plan.target & 0xff);
                t.send(mbuf, true, null);
                const targetCopy = plan.target;
                migrateTimer = setTimeout(() => {
                  migrateTimer = null;
                  if (!closed && !signalingSuspended) switchShard(targetCopy, "consolidate");
                }, 180);
              }
            } else if (now - pendingConsolidateSince >= plan.dwellMs + 6000) {
              switchShard(plan.target, "consolidate");
            }
          } else {
            switchShard(plan.target, plan.reason);
          }
        }
      }
      emitState();
    }, 3000);

    const pingTimer = setInterval(() => {
      if (closed || net.transport !== t) return;
      for (const c of conns.values()) sendPingToConn(c);
      if (conns.size > 0) sendMeta();
    }, PROBE_INTERVAL_MS);

    const t = {
      kind: "mesh",
      isHost: false,
      get shard() {
        return shard;
      },
      onShardFull() {
        if (!closed && net.peers.size === 0) switchShard(pickOverflowShard(computeShardSummary()), "full");
      },
      onMembershipChanged() {
        publishShardDir(true);
      },
      onAnchorShardMove(targetShard, senderId) {
        if (closed || !Number.isInteger(targetShard) || targetShard < 0 || targetShard >= MAX_SHARDS || targetShard === shard) return;
        if (performance.now() - lastShardSwitchAt < 12000) return;
        if (senderId && senderId !== net.anchorId && !net.peers.has(senderId)) return;
        switchShard(targetShard, "consolidate");
      },
      switchShard,
      get trackersUp() {
        return trackersUp;
      },
      get signalTarget() {
        return signalTargetCount();
      },
      openWsCount,
      markLinkRestored() {
        linkDownForFlap = false;
      },
      debugMetrics() {
        const stunUrls = activeIceServers();
        const summary = computeShardSummary();
        return {
          openWebSockets: openWsCount(),
          pendingOffers: pendingOffers.size,
          signalingSuspended,
          cleanCloses,
          zombieCloses,
          cellularSafe: isGentle(),
          activePeerDemand: activePeerDemand(),
          pcCreatedCount,
          flapCount,
          flapProtected: performance.now() < flapCooldownUntil,
          signalTarget: signalTargetCount(),
          stunServer: (stunUrls[0] && stunUrls[0].urls) || "",
          knownPeers: summary.totalKnownPeers,
          knownShards: summary.shards,
          shardSwitches,
          relays: trackerStates.map((s) => ({
            url: s.url,
            isMqtt: s.isMqtt,
            ready: s.ready,
            connected: !!s.ws,
          })),
        };
      },
      suspendSignaling(reason) {
        if (closed) return;
        signalingSuspended = true;
        if ((reason === "offline" || reason === "net-none") && !linkDownForFlap) {
          linkDownForFlap = true;
          flapRecordedOnDown = true;
          recordFlap(true);
        }
        if (netResetTimer) {
          clearTimeout(netResetTimer);
          netResetTimer = null;
        }
        if (pendingDemandTimer) {
          clearTimeout(pendingDemandTimer);
          pendingDemandTimer = null;
        }
        for (const stEntry of trackerStates) closeTrackerSocket(stEntry, 1000, reason || "suspend", false);
        for (const c of pendingOffers.values()) closePeerConn(c);
        pendingOffers.clear();
        emitState();
      },
      resumeSignaling(reason) {
        if (closed || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
        if (netResetTimer) {
          clearTimeout(netResetTimer);
          netResetTimer = null;
        }
        const gentle = isGentle();
        const wasSuspended = signalingSuspended;
        signalingSuspended = false;
        linkDownForFlap = false;
        const now = performance.now();
        if (wasSuspended) {
          for (const stEntry of trackerStates) {
            stEntry.backoffMs = 4000;
            stEntry.lastAnnounceAt = 0;
            stEntry.nextRetryAt =
              now + (gentle ? (stEntry.isMqtt ? 1200 : stEntry.idx === 0 ? 0 : 6000) : stEntry.isMqtt ? 0 : stEntry.idx * 250);
          }
        }
        for (const stEntry of trackerStates) {
          if (gentle) {
            if (!stEntry.ws && stEntry.idx === 0) connectTracker(stEntry);
          } else if (!stEntry.ws && (stEntry.idx === 0 || stEntry.isMqtt || now >= stEntry.nextRetryAt)) {
            connectTracker(stEntry);
          }
        }
        const target = offerPoolTarget();
        if (openConnCount() < MESH_MAX_REMOTES && target > 0 && (!gentle || performance.now() >= flapCooldownUntil)) {
          void prepareOfferPool(target);
        }
        emitState();
      },
      resetForNetworkChange(reason) {
        if (closed) return;
        t.suspendSignaling(reason || "net-change");
        for (const [pid, c] of [...conns]) {
          const cs = c.pc ? c.pc.connectionState : "closed";
          const ice = c.pc ? c.pc.iceConnectionState : "closed";
          if (cs === "disconnected" || cs === "failed" || cs === "closed" || ice === "disconnected" || ice === "failed" || ice === "closed") {
            conns.delete(pid);
            closePeerConn(c);
            if (c.boundId) removePeer(c.boundId);
          }
        }
        const isRecoveryFromDown = reason === "online" && flapRecordedOnDown;
        flapRecordedOnDown = false;
        const { delayMs } = recordFlap(!isRecoveryFromDown);
        netResetTimer = setTimeout(() => {
          netResetTimer = null;
          if (!closed) t.resumeSignaling(reason || "net-change");
        }, delayMs);
      },
      send(buf, reliable, except) {
        let n = 0;
        for (const c of conns.values()) {
          if (c === except || !c.open) continue;
          const ch = reliable || c.st.readyState !== "open" ? c.ev : c.st;
          try {
            if (ch.readyState === "open") {
              ch.send(buf);
              n++;
            }
          } catch (_) {}
        }
        return n;
      },
      sendToPeer(targetId, buf) {
        const peer = net.peers.get(targetId);
        if (peer && peer.directOpen && peer.conn && peer.conn.ev && peer.conn.ev.readyState === "open") {
          try {
            peer.conn.ev.send(buf);
            return 1;
          } catch (_) {}
        }
        // If target is bridged or not direct, send over mesh so 1-hop bridge delivers opaque PGP ciphertext
        return t.send(buf, true, null);
      },
      close() {
        closed = true;
        signalingSuspended = true;
        if (netResetTimer) {
          clearTimeout(netResetTimer);
          netResetTimer = null;
        }
        if (pendingDemandTimer) {
          clearTimeout(pendingDemandTimer);
          pendingDemandTimer = null;
        }
        if (migrateTimer) {
          clearTimeout(migrateTimer);
          migrateTimer = null;
        }
        peerFailState.clear();
        clearInterval(maintTimer);
        clearInterval(pingTimer);
        for (const stEntry of trackerStates) {
          if (stEntry.ready && stEntry.ws && stEntry.ws.readyState === WebSocket.OPEN) {
            if (!stEntry.isMqtt) {
              try {
                stEntry.ws.send(
                  JSON.stringify({
                    action: "announce",
                    event: "stopped",
                    info_hash: infoHash,
                    peer_id: myPeerId,
                    uploaded: 0,
                    downloaded: 0,
                    left: 0,
                  })
                );
              } catch (_) {}
            } else {
              try {
                stEntry.ws.send(
                  mqttPublishPkt(
                    dirTopic,
                    JSON.stringify({
                      t: "sdir",
                      room: roomKey,
                      shard,
                      from: myPeerId,
                      members: [],
                      size: 0,
                      leaving: true,
                    })
                  )
                );
              } catch (_) {}
            }
          }
        }
        for (const stEntry of trackerStates) closeTrackerSocket(stEntry, 1000, "close", false);
        for (const c of pendingOffers.values()) closePeerConn(c);
        pendingOffers.clear();
        for (const c of conns.values()) closePeerConn(c);
        conns.clear();
      },
      connCount() {
        return openConnCount();
      },
    };
    return t;
  }

  // ---- Transport 4: Privacy Relay (Zero WebRTC, Zero Peer IP Exposure, SHA-256 Hashed Topics) ----
  // Routes OpenPGP-encrypted CCCS1 frames through TLS-encrypted public MQTT-over-WSS brokers.
  // No RTCPeerConnection, STUN, or SDP/ICE candidates are ever created, so chat peers cannot
  // discover each other's IP addresses. Works in Tor Browser and behind strict corporate NATs.
  function relayTransport(room) {
    let closed = false;
    let suspended = false;
    let brokerIdx = 0;
    let ws = null;
    let ready = false;
    let topic = "";
    let connectTimer = null;
    let retryTimer = null;
    let backoffMs = 2500;
    let lastRxAt = 0;
    let awaitingPong = false;
    let lastPingAt = 0;
    let nextPkt = 20;
    const queuedFrames = [];

    function nextId() {
      const id = nextPkt++;
      if (nextPkt > 65000) nextPkt = 20;
      return id;
    }

    function publishText(text) {
      if (closed || suspended || !ready || !ws || ws.readyState !== WebSocket.OPEN || !topic) {
        if (!closed && typeof text === "string" && text.startsWith("CCCS1|") && queuedFrames.length < 120) {
          queuedFrames.push(text);
        }
        return 0;
      }
      try {
        ws.send(mqttPublishPkt(topic, text));
        return 1;
      } catch (_) {
        return 0;
      }
    }

    function sendControl(kind) {
      publishText(`CCREL1|${kind}|${myId}`);
    }

    function handleRelayPayload(text) {
      if (closed || typeof text !== "string") return;
      if (text.startsWith("CCCS1|")) {
        handleChunkFrame(text, null);
        return;
      }
      if (!text.startsWith("CCREL1|")) return;
      const parts = text.split("|");
      if (parts.length !== 3) return;
      const kind = parts[1];
      const peerId = Number(parts[2]) >>> 0;
      if (!peerId || peerId === myId) return;

      if (kind === "BYE") {
        if (net.peers.has(peerId)) removePeer(peerId);
        return;
      }
      if (kind !== "HELLO" && kind !== "PING") return;

      const now = performance.now();
      let peer = net.peers.get(peerId);
      let isNew = false;
      if (!peer) {
        if (net.peers.size >= RELAY_MAX_REMOTES) return;
        isNew = true;
        peer = {
          id: peerId,
          last: now,
          conn: null,
          directOpen: false,
          relay: true,
          rttMs: -1,
          rttSamples: [],
          avgRttMs: -1,
          directCount: 0,
          directMap: new Map(),
          mobile: false,
          full: false,
          bridgedVia: 0,
          connectedAt: now,
        };
        net.peers.set(peerId, peer);
        setStatus(`Privacy Relay • IP Hidden (${net.peers.size + 1} peers | Room ${room})`);
        sendControl("HELLO");
      } else {
        peer.last = now;
      }
      net.stats.recv++;
      if (isNew && typeof callbacks.onPeerJoin === "function") {
        callbacks.onPeerJoin(peerId, peer);
      }
      emitState();
    }

    function closeSocket() {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      const cur = ws;
      ws = null;
      ready = false;
      awaitingPong = false;
      if (cur) {
        cur.onopen = cur.onmessage = cur.onerror = cur.onclose = null;
        if (cur.readyState === WebSocket.OPEN) {
          try {
            cur.send(new Uint8Array([0xe0, 0x00]));
          } catch (_) {}
        }
        try {
          cur.close(1000, "close");
        } catch (_) {}
      }
    }

    function scheduleReconnect(rotateBroker) {
      if (closed || suspended || retryTimer) return;
      if (rotateBroker) brokerIdx = (brokerIdx + 1) % RELAY_BROKERS.length;
      const delay = backoffMs;
      backoffMs = Math.min(30000, Math.round(backoffMs * 1.7));
      retryTimer = setTimeout(() => {
        retryTimer = null;
        connect();
      }, delay);
    }

    function connect() {
      if (closed || suspended || ws || !topic) return;
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      const url = RELAY_BROKERS[brokerIdx % RELAY_BROKERS.length];
      try {
        const sock = new WebSocket(url, ["mqtt"]);
        sock.binaryType = "arraybuffer";
        ws = sock;
        ready = false;
        connectTimer = setTimeout(() => {
          if (ws === sock && sock.readyState === WebSocket.CONNECTING) {
            closeSocket();
            scheduleReconnect(true);
            emitState();
          }
        }, 7000);

        sock.onopen = () => {
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          if (closed || suspended || ws !== sock) {
            closeSocket();
            return;
          }
          lastRxAt = performance.now();
          try {
            sock.send(mqttConnectPkt("ccr_" + myPeerId.slice(6), 45));
          } catch (_) {}
        };

        sock.onmessage = (e) => {
          if (ws !== sock || closed || !(e.data instanceof ArrayBuffer)) return;
          lastRxAt = performance.now();
          for (const pkt of mqttDecodePackets(e.data)) {
            if (pkt.type === 2) {
              ready = true;
              backoffMs = 2500;
              try {
                sock.send(mqttSubscribePkt(nextId(), topic));
              } catch (_) {}
              setStatus(
                net.peers.size > 0
                  ? `Privacy Relay • IP Hidden (${net.peers.size + 1} peers | Room ${room})`
                  : `Privacy Relay • IP Hidden (Room ${room})`
              );
              sendControl("HELLO");
              // Flush any queued encrypted frames
              while (queuedFrames.length > 0 && ready) {
                publishText(queuedFrames.shift());
              }
              emitState();
            } else if (pkt.type === 13) {
              awaitingPong = false;
            } else if (pkt.type === 3 && pkt.topic === topic && pkt.text) {
              handleRelayPayload(pkt.text);
            }
          }
        };

        const onDown = () => {
          if (ws !== sock) return;
          closeSocket();
          if (!closed && !suspended) {
            setStatus("Reconnecting Privacy Relay (IP Hidden)...");
            scheduleReconnect(true);
          }
          emitState();
        };
        sock.onerror = onDown;
        sock.onclose = onDown;
      } catch (_) {
        closeSocket();
        scheduleReconnect(true);
      }
    }

    void hashRoomTopic(room).then((hashed) => {
      if (closed) return;
      topic = hashed;
      connect();
    });

    const pingTimer = setInterval(() => {
      if (closed || suspended) return;
      const now = performance.now();
      if (ready && ws && ws.readyState === WebSocket.OPEN) {
        if (awaitingPong && now - lastPingAt > 9000) {
          closeSocket();
          scheduleReconnect(true);
          return;
        }
        if (!awaitingPong && now - lastRxAt >= 20000) {
          try {
            ws.send(new Uint8Array([0xc0, 0x00]));
            awaitingPong = true;
            lastPingAt = now;
          } catch (_) {}
        }
      }
    }, 5000);

    return {
      kind: "relay",
      isHost: false,
      get trackersUp() {
        return ready ? 1 : 0;
      },
      get signalTarget() {
        return 1;
      },
      sendControl,
      send(buf) {
        if (typeof buf !== "string") return 0;
        return publishText(buf);
      },
      sendToPeer(_targetId, buf) {
        if (typeof buf !== "string") return 0;
        return publishText(buf);
      },
      suspendSignaling() {
        suspended = true;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        closeSocket();
        emitState();
      },
      resumeSignaling() {
        if (closed) return;
        suspended = false;
        if (!ws && topic) connect();
        emitState();
      },
      resetForNetworkChange() {
        if (closed) return;
        closeSocket();
        backoffMs = 1200;
        scheduleReconnect(false);
      },
      debugMetrics() {
        return {
          openWebSockets: ws ? 1 : 0,
          pendingOffers: 0,
          signalingSuspended: suspended,
          cellularSafe: true,
          signalTarget: 1,
          stunServer: "None (IP Hidden)",
          knownPeers: net.peers.size + 1,
          knownShards: [{ shard: 0, count: net.peers.size + 1 }],
          shardSwitches: 0,
          topicHash: topic,
          relays: RELAY_BROKERS.map((url, idx) => ({
            url,
            isMqtt: true,
            ready: ready && idx === brokerIdx % RELAY_BROKERS.length,
            connected: !!ws && idx === brokerIdx % RELAY_BROKERS.length,
          })),
        };
      },
      close() {
        closed = true;
        suspended = true;
        clearInterval(pingTimer);
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        sendControl("BYE");
        closeSocket();
      },
      connCount() {
        return ready ? 1 : 0;
      },
    };
  }

  // ---- Session lifecycle ----
  let hiddenSuspendTimer = null;
  let suspendedByPagehide = false;
  let netChangeDebounce = null;

  function leave() {
    if (hiddenSuspendTimer) {
      clearTimeout(hiddenSuspendTimer);
      hiddenSuspendTimer = null;
    }
    if (netChangeDebounce) {
      clearTimeout(netChangeDebounce);
      netChangeDebounce = null;
    }
    suspendedByPagehide = false;
    sendBye();
    if (net.transport) {
      try {
        net.transport.close();
      } catch (_) {}
    }
    net.transport = null;
    for (const id of [...net.peers.keys()]) removePeer(id);
    net.anchorId = myId;
    net.anchorRttMs = -1;
    setStatus("Offline");
  }

  function joinRelay(room) {
    leave();
    const r = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "MAIN";
    net.transportKind = "relay";
    net.room = r;
    net.shard = 0;
    net.joinedAt = performance.now();
    net.transport = relayTransport(r);
    setStatus(`Connecting Privacy Relay (IP Hidden | Room ${r})...`);
    emitState();
  }

  function joinMesh(room, startShard = 0) {
    leave();
    const initShard = typeof startShard === "number" && Number.isInteger(startShard) ? Math.max(0, Math.min(MAX_SHARDS - 1, startShard)) : 0;
    net.transportKind = "mesh";
    net.room = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "MAIN";
    net.shard = initShard;
    net.joinedAt = performance.now();
    net.transport = meshTransport(net.room, initShard);
    setStatus(`Connecting Direct WebRTC Mesh (Room ${net.room} #${initShard + 1})...`);
    emitState();
  }

  function joinTabs(room) {
    leave();
    const r = String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "MAIN";
    if (typeof BroadcastChannel !== "function") return setStatus("Browser lacks BroadcastChannel.");
    net.transportKind = "tabs";
    net.room = r;
    net.joinedAt = performance.now();
    net.transport = tabsTransport(r);
    setStatus(`Browser Tabs Mode (Room ${r}) — open another tab to chat`);
    sendHello();
    sendMeta();
    emitState();
  }

  async function rtcCreateInvite() {
    if (!net.transport || net.transport.kind !== "rtc" || !net.transport.isHost) {
      leave();
      net.transportKind = "rtc";
      net.transport = rtcTransport(true);
    }
    const t = net.transport;
    if (t.conns.length >= maxRemotes()) throw new Error("Room is full.");
    if (t.pending && !t.pending.open) {
      try {
        t.pending.pc.close();
      } catch (_) {}
      const idx = t.conns.indexOf(t.pending);
      if (idx >= 0) t.conns.splice(idx, 1);
    }
    const c = t.newConn();
    t.pending = c;
    setStatus("Creating manual WebRTC invite...");
    await c.pc.setLocalDescription(await c.pc.createOffer());
    await iceGathered(c.pc, 5000);
    const code = await encodeInviteCode("o", c.pc.localDescription.sdp);
    setStatus("Invite code ready — send to peer, then paste their reply.");
    return code;
  }

  async function rtcAcceptReply(replyText) {
    const t = net.transport;
    if (!t || t.kind !== "rtc" || !t.isHost || !t.pending) {
      throw new Error("Create an invite code first.");
    }
    const sdp = await decodeInviteCode(replyText, "a");
    await t.pending.pc.setRemoteDescription({ type: "answer", sdp });
    t.pending = null;
    setStatus("Connecting via manual WebRTC...");
  }

  async function rtcMakeReply(inviteText) {
    const sdp = await decodeInviteCode(inviteText, "o");
    leave();
    net.transportKind = "rtc";
    net.transport = rtcTransport(false);
    const c = net.transport.newConn();
    setStatus("Generating WebRTC reply code...");
    await c.pc.setRemoteDescription({ type: "offer", sdp });
    await voice.ensureAnswererAudio(c.pc);
    await c.pc.setLocalDescription(await c.pc.createAnswer());
    await iceGathered(c.pc, 5000);
    const code = await encodeInviteCode("a", c.pc.localDescription.sdp);
    setStatus("Reply code ready — send it back to host.");
    return code;
  }

  // ---- High-level reliable chunked send API ----
  function broadcastJson(obj) {
    if (!net.transport) return 0;
    net.chunkSeq = (net.chunkSeq + 1) >>> 0;
    const frames = splitChunkFrames(myId, net.chunkSeq, obj, 0);
    let sentMax = 0;
    for (const f of frames) {
      const c = net.transport.send(f, true, null) || 0;
      if (c > sentMax) sentMax = c;
      net.stats.sent++;
    }
    return sentMax;
  }

  function sendJsonToPeer(targetId, obj) {
    if (!net.transport) return 0;
    net.chunkSeq = (net.chunkSeq + 1) >>> 0;
    const frames = splitChunkFrames(myId, net.chunkSeq, obj, 0);
    let sentMax = 0;
    for (const f of frames) {
      const c =
        typeof net.transport.sendToPeer === "function"
          ? net.transport.sendToPeer(targetId, f) || 0
          : net.transport.send(f, true, null) || 0;
      if (c > sentMax) sentMax = c;
      net.stats.sent++;
    }
    return sentMax;
  }

  // ---- Keepalive + Peer timeout + Network/Visibility listeners ----
  const keepaliveTimer = setInterval(() => {
    const now = performance.now();
    const kaInterval = net.transportKind === "relay" ? 5000 : KEEPALIVE_MS;
    const timeoutMs = net.transportKind === "relay" ? 18000 : PEER_TIMEOUT_MS;
    if (net.transport && now - net.lastSendAt > kaInterval - 100) {
      sendMeta();
      net.lastSendAt = now;
    }
    for (const [id, p] of [...net.peers]) {
      if (now - p.last > timeoutMs) removePeer(id);
    }
  }, KEEPALIVE_MS);

  const handlePageLeave = (e) => {
    if (hiddenSuspendTimer) {
      clearTimeout(hiddenSuspendTimer);
      hiddenSuspendTimer = null;
    }
    if (netChangeDebounce) {
      clearTimeout(netChangeDebounce);
      netChangeDebounce = null;
    }
    sendBye();
    if (net.transport) {
      if (e && e.type === "pagehide") suspendedByPagehide = true;
      try {
        net.transport.close();
      } catch (_) {}
      net.transport = null;
    }
  };

  const handleVisibility = () => {
    if (document.visibilityState === "hidden") {
      if (hiddenSuspendTimer) clearTimeout(hiddenSuspendTimer);
      hiddenSuspendTimer = setTimeout(() => {
        hiddenSuspendTimer = null;
        if (document.visibilityState === "hidden" && net.transport && net.transport.suspendSignaling && isAndroidCellularConstrained()) {
          net.transport.suspendSignaling("hidden");
          setStatus("Paused in background");
        }
      }, 15000);
    } else if (document.visibilityState === "visible") {
      if (hiddenSuspendTimer) {
        clearTimeout(hiddenSuspendTimer);
        hiddenSuspendTimer = null;
      }
      if (suspendedByPagehide && net.onlinePref && !net.transport) {
        suspendedByPagehide = false;
        if (net.transportKind === "tabs") joinTabs(net.room);
        else if (net.transportKind === "mesh") joinMesh(net.room);
        else if (net.transportKind !== "rtc") joinRelay(net.room);
      } else if (net.transport && net.transport.resumeSignaling) {
        net.transport.resumeSignaling("visible");
      }
    }
  };

  const handleOffline = () => {
    if (netChangeDebounce) {
      clearTimeout(netChangeDebounce);
      netChangeDebounce = null;
    }
    if (net.transport && net.transport.suspendSignaling) {
      net.transport.suspendSignaling("offline");
      setStatus("Offline (waiting for network...)");
    }
  };

  const handleOnline = () => {
    if (netChangeDebounce) clearTimeout(netChangeDebounce);
    if (net.transport && net.transport.markLinkRestored) net.transport.markLinkRestored();
    const delay = isAndroidCellularConstrained() ? 1500 : 800;
    netChangeDebounce = setTimeout(() => {
      netChangeDebounce = null;
      if (document.visibilityState !== "hidden" && net.transport && net.transport.resetForNetworkChange) {
        net.transport.resetForNetworkChange("online");
      }
    }, delay);
  };

  let ncListener = null;
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", handlePageLeave);
    window.addEventListener("beforeunload", handlePageLeave);
    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);

    const nc = getNetConnection();
    if (nc && typeof nc.addEventListener === "function") {
      const normType = (ty) => {
        const s = String(ty || "").toLowerCase();
        return s && s !== "unknown" && s !== "other" ? s : "";
      };
      let lastType = normType(nc.type);
      ncListener = () => {
        const ty = normType(nc.type);
        if (document.visibilityState === "hidden" || !net.onlinePref) {
          if (ty) lastType = ty;
          return;
        }
        if (ty === "none") {
          lastType = "none";
          if (netChangeDebounce) {
            clearTimeout(netChangeDebounce);
            netChangeDebounce = null;
          }
          if (net.transport && net.transport.suspendSignaling) {
            net.transport.suspendSignaling("net-none");
            setStatus("Offline (waiting for network...)");
          }
          return;
        }
        if (!ty) return;
        if (!lastType) {
          lastType = ty;
          return;
        }
        if (ty === lastType) return;
        const prevType = lastType;
        lastType = ty;
        if (net.transport && net.transport.markLinkRestored) net.transport.markLinkRestored();
        if (netChangeDebounce) clearTimeout(netChangeDebounce);
        const delay = isAndroidCellularConstrained() ? 3500 : 1800;
        netChangeDebounce = setTimeout(() => {
          netChangeDebounce = null;
          if (document.visibilityState !== "hidden" && net.transport && net.transport.resetForNetworkChange) {
            net.transport.resetForNetworkChange(`net-change:${prevType}->${ty}`);
          }
        }, delay);
      };
      nc.addEventListener("change", ncListener);
    }
  }

  function getSnapshot() {
    const m =
      net.transport && typeof net.transport.debugMetrics === "function"
        ? net.transport.debugMetrics()
        : {
            openWebSockets: 0,
            pendingOffers: 0,
            signalingSuspended: false,
            cellularSafe: isAndroidCellularConstrained(),
            signalTarget: 0,
            stunServer: "",
            knownPeers: net.peers.size + 1,
            knownShards: [{ shard: net.shard, count: net.peers.size + 1 }],
            shardSwitches: 0,
            relays: [],
          };
    const activeKind = net.transport ? net.transport.kind : net.transportKind;
    return {
      myId,
      myPeerId,
      room: net.room,
      shard: net.shard,
      transportKind: activeKind,
      ipHidden: activeKind === "relay" || activeKind === "tabs",
      connected: !!net.transport,
      status: net.status,
      avgRttMs: computeOwnAvgRtt(),
      anchorId: net.anchorId,
      isAnchor: net.anchorId === myId,
      trackersUp: net.transport && typeof net.transport.trackersUp === "number" ? net.transport.trackersUp : 0,
      signalTarget: m.signalTarget,
      peers: [...net.peers.values()].map((p) => ({
        id: p.id,
        directOpen: p.directOpen,
        relay: !!p.relay,
        rttMs: p.rttMs,
        bridgedVia: p.bridgedVia,
        mobile: p.mobile,
      })),
      stats: { ...net.stats },
      metrics: m,
      voice: voice.getState(),
    };
  }

  function start() {
    if (!net.onlinePref) {
      setStatus("Offline");
      return;
    }
    if (mpParam === "tabs") joinTabs(net.room);
    else if (mpParam === "rtc") setStatus("Manual WebRTC mode — create or paste an invite code");
    else if (mpParam === "mesh") joinMesh(net.room, shardFromUrl);
    else joinRelay(net.room);
  }

  function destroy() {
    clearInterval(keepaliveTimer);
    leave();
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", handlePageLeave);
      window.removeEventListener("beforeunload", handlePageLeave);
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      const nc = getNetConnection();
      if (nc && ncListener && typeof nc.removeEventListener === "function") {
        nc.removeEventListener("change", ncListener);
      }
    }
  }

  return {
    myId,
    myPeerId,
    start,
    destroy,
    leave,
    joinRelay,
    joinMesh,
    joinTabs,
    rtcCreateInvite,
    rtcAcceptReply,
    rtcMakeReply,
    broadcastJson,
    sendJsonToPeer,
    getSnapshot,
    voice,
  };
}
