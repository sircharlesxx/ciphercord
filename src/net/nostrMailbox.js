import { schnorr } from "@noble/curves/secp256k1.js";

/**
 * Zero-Server Async Encrypted Mailbox over Public Nostr Relays (NIP-01 + NIP-59 + NIP-40 + NIP-42).
 *
 * Privacy & security properties:
 *  - Every message envelope is ALREADY OpenPGP-encrypted & signed before entering this layer.
 *  - Each published Nostr event (kind 1059) is signed by a fresh one-time ephemeral secp256k1 keypair,
 *    so relays cannot correlate messages from the same sender.
 *  - Mailbox addresses (`#p` tags) are deterministic secp256k1 public keys derived from SHA-256 hashes
 *    of the recipient's PGP fingerprint (for DMs) or normalized room code (for channels).
 *  - Events carry a 14-day NIP-40 expiration tag and stay under public relay size limits (<= 60 KB).
 *  - Connects to multiple public relays in parallel for redundancy & automatic failover.
 */

export const DEFAULT_NOSTR_RELAYS = [
  "wss://relay.damus.io",
  "wss://nos.lol",
  "wss://relay.primal.net",
  "wss://nostr.mom",
];

export const MAILBOX_EVENT_KIND = 1059;
export const MAILBOX_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
export const MAILBOX_MAX_CONTENT_BYTES = 60_000;

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex) {
  if (typeof hex !== "string" || hex.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function sha256Bytes(data) {
  const input = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", input);
  return new Uint8Array(digest);
}

/**
 * Derive a deterministic Nostr secp256k1 keypair for a DM or Room mailbox.
 * - scope="dm":   id is the recipient's uppercase PGP fingerprint
 * - scope="room": id is the normalized room code (e.g., "MAIN")
 */
export async function deriveMailboxKeys(scope, id) {
  const cleanId = String(id || "").trim().toUpperCase();
  if (!cleanId) throw new Error("Mailbox id is required");
  const domain = scope === "dm" ? "ciphercord:nostr:dm:v1:" : "ciphercord:nostr:room:v1:";
  let privKey = await sha256Bytes(domain + cleanId);
  // Ensure scalar is valid (extremely rare fallback if hash >= curve order n)
  let pubKey = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      pubKey = schnorr.getPublicKey(privKey);
      break;
    } catch (_) {
      privKey = await sha256Bytes(new Uint8Array([...privKey, attempt + 1]));
    }
  }
  if (!pubKey) throw new Error("Could not derive mailbox keypair");
  return {
    privKey,
    pubKey,
    pubKeyHex: bytesToHex(pubKey),
  };
}

export async function computeNostrEventId(evt) {
  const serialized = JSON.stringify([
    0,
    evt.pubkey,
    evt.created_at,
    evt.kind,
    evt.tags,
    evt.content,
  ]);
  const hashBytes = await sha256Bytes(serialized);
  return { idBytes: hashBytes, idHex: bytesToHex(hashBytes) };
}

/**
 * Build & sign an ephemeral NIP-59 (kind 1059) mailbox envelope wrapping a CipherCord packet.
 */
export async function createMailboxEvent({ mailboxPubKeyHex, packet, nowSec = Math.floor(Date.now() / 1000) }) {
  const content = JSON.stringify(packet);
  if (new TextEncoder().encode(content).length > MAILBOX_MAX_CONTENT_BYTES) {
    return null;
  }
  const { secretKey, publicKey } = schnorr.keygen();
  const pubkey = bytesToHex(publicKey);
  // Small random backward jitter (0–15s) keeps timestamps safe for all relays while avoiding exact sync
  const created_at = Math.max(1, nowSec - Math.floor(Math.random() * 15));
  const expiration = nowSec + MAILBOX_TTL_SECONDS;
  const tags = [
    ["p", mailboxPubKeyHex],
    ["expiration", String(expiration)],
  ];
  const base = { pubkey, created_at, kind: MAILBOX_EVENT_KIND, tags, content };
  const { idBytes, idHex } = await computeNostrEventId(base);
  const sig = bytesToHex(schnorr.sign(idBytes, secretKey));
  return { id: idHex, ...base, sig };
}

/**
 * Build a NIP-42 AUTH response event (kind 22242) signed by a mailbox keypair.
 */
async function createAuthEvent({ relayUrl, challenge, privKey, pubKeyHex }) {
  const created_at = Math.floor(Date.now() / 1000);
  const base = {
    pubkey: pubKeyHex,
    created_at,
    kind: 22242,
    tags: [
      ["relay", relayUrl],
      ["challenge", String(challenge || "")],
    ],
    content: "",
  };
  const { idBytes, idHex } = await computeNostrEventId(base);
  const sig = bytesToHex(schnorr.sign(idBytes, privKey));
  return { id: idHex, ...base, sig };
}

/**
 * Verify a received Nostr event's SHA-256 id and BIP-340 Schnorr signature.
 */
export async function verifyNostrEvent(evt) {
  if (!evt || typeof evt !== "object") return false;
  if (typeof evt.id !== "string" || typeof evt.pubkey !== "string" || typeof evt.sig !== "string") return false;
  if (typeof evt.content !== "string" || !Array.isArray(evt.tags)) return false;
  if (evt.id.length !== 64 || evt.pubkey.length !== 64 || evt.sig.length !== 128) return false;
  try {
    const { idBytes, idHex } = await computeNostrEventId(evt);
    if (idHex !== evt.id) return false;
    return schnorr.verify(hexToBytes(evt.sig), idBytes, hexToBytes(evt.pubkey));
  } catch (_) {
    return false;
  }
}

export function createNostrMailbox({
  relays = DEFAULT_NOSTR_RELAYS,
  onEnvelope = () => {},
  onStateChange = () => {},
} = {}) {
  let destroyed = false;
  const relayUrls = Array.isArray(relays) && relays.length > 0 ? [...relays] : [...DEFAULT_NOSTR_RELAYS];
  const sockets = new Map(); // url -> { ws, open, backoffMs, retryTimer, authed, eose }
  const seenEventIds = new Set();
  const pendingPublishes = []; // queued events while waiting for first relay open

  let activeDmBox = null; // { privKey, pubKeyHex, fp }
  let activeRoomBox = null; // { privKey, pubKeyHex, roomCode }
  let subSeq = 0;
  let currentSubId = "";
  let fetchedCount = 0;
  let publishedCount = 0;
  let synced = false;

  function emitState() {
    if (destroyed) return;
    let relaysUp = 0;
    const relayStates = [];
    for (const url of relayUrls) {
      const entry = sockets.get(url);
      const up = !!(entry && entry.open);
      if (up) relaysUp++;
      relayStates.push({
        url,
        open: up,
        eose: !!(entry && entry.eose),
      });
    }
    onStateChange({
      enabled: true,
      relaysUp,
      relaysTotal: relayUrls.length,
      synced,
      fetchedCount,
      publishedCount,
      relays: relayStates,
      dmMailboxShort: activeDmBox ? activeDmBox.pubKeyHex.slice(0, 12) : "",
      roomMailboxShort: activeRoomBox ? activeRoomBox.pubKeyHex.slice(0, 12) : "",
    });
  }

  function getActiveTargets() {
    const out = [];
    if (activeDmBox) out.push(activeDmBox.pubKeyHex);
    if (activeRoomBox && (!activeDmBox || activeRoomBox.pubKeyHex !== activeDmBox.pubKeyHex)) {
      out.push(activeRoomBox.pubKeyHex);
    }
    return out;
  }

  function sendSubToRelay(url, entry) {
    if (!entry || !entry.open || !entry.ws || entry.ws.readyState !== 1) return;
    const targets = getActiveTargets();
    if (targets.length === 0) return;

    if (entry.subId) {
      try {
        entry.ws.send(JSON.stringify(["CLOSE", entry.subId]));
      } catch (_) {}
    }

    const sid = `cc_${++subSeq}`;
    entry.subId = sid;
    entry.eose = false;
    currentSubId = sid;

    const since = Math.floor(Date.now() / 1000) - MAILBOX_TTL_SECONDS;
    const filter = {
      kinds: [MAILBOX_EVENT_KIND],
      "#p": targets,
      since,
      limit: 200,
    };
    try {
      entry.ws.send(JSON.stringify(["REQ", sid, filter]));
    } catch (_) {}
  }

  function flushPendingToRelay(entry) {
    if (!entry || !entry.open || !entry.ws || entry.ws.readyState !== 1) return;
    const now = Date.now();
    for (const item of pendingPublishes) {
      if (now - item.ts > 60_000) continue;
      if (item.sentTo.has(entry.url)) continue;
      item.sentTo.add(entry.url);
      try {
        entry.ws.send(JSON.stringify(["EVENT", item.event]));
      } catch (_) {}
    }
  }

  async function handleRelayMessage(url, entry, rawData) {
    if (destroyed) return;
    let msg = null;
    try {
      msg = JSON.parse(typeof rawData === "string" ? rawData : String(rawData));
    } catch (_) {
      return;
    }
    if (!Array.isArray(msg) || msg.length < 2) return;
    const type = msg[0];

    if (type === "EVENT" && msg[2]) {
      const evt = msg[2];
      if (!evt || !evt.id || seenEventIds.has(evt.id)) return;
      if (evt.kind !== MAILBOX_EVENT_KIND) return;

      // Verify the event actually targets one of our active mailboxes
      const targets = new Set(getActiveTargets());
      const pTag = Array.isArray(evt.tags)
        ? evt.tags.find((t) => Array.isArray(t) && t[0] === "p" && targets.has(t[1]))
        : null;
      if (!pTag) return;

      const validSig = await verifyNostrEvent(evt);
      if (!validSig) return;

      seenEventIds.add(evt.id);
      if (seenEventIds.size > 2000) {
        seenEventIds.delete(seenEventIds.values().next().value);
      }

      let packet = null;
      try {
        packet = JSON.parse(evt.content);
      } catch (_) {
        return;
      }
      if (!packet || typeof packet !== "object" || typeof packet.kind !== "string") return;

      fetchedCount++;
      emitState();

      const mailboxScope = activeDmBox && pTag[1] === activeDmBox.pubKeyHex ? "dm" : "room";
      try {
        onEnvelope(packet, {
          relayUrl: url,
          eventId: evt.id,
          createdAt: evt.created_at,
          mailboxScope,
        });
      } catch (_) {}
      return;
    }

    if (type === "EOSE") {
      entry.eose = true;
      synced = true;
      emitState();
      return;
    }

    if (type === "OK" && msg[1]) {
      const accepted = !!msg[2];
      if (accepted) {
        publishedCount++;
        emitState();
      }
      return;
    }

    if (type === "AUTH" && typeof msg[1] === "string") {
      // Respond to NIP-42 AUTH challenge with our active DM or room mailbox keypair
      const signer = activeDmBox || activeRoomBox;
      if (!signer || entry.authed) return;
      try {
        const authEvt = await createAuthEvent({
          relayUrl: url,
          challenge: msg[1],
          privKey: signer.privKey,
          pubKeyHex: signer.pubKeyHex,
        });
        if (entry.ws && entry.ws.readyState === 1) {
          entry.ws.send(JSON.stringify(["AUTH", authEvt]));
          entry.authed = true;
          // Re-send subscription & queued publishes once authenticated
          setTimeout(() => {
            if (!destroyed && entry.open) {
              sendSubToRelay(url, entry);
              flushPendingToRelay(entry);
            }
          }, 250);
        }
      } catch (_) {}
    }
  }

  function connectRelay(url) {
    if (destroyed) return;
    if (typeof WebSocket === "undefined") return;

    const existing = sockets.get(url) || {
      url,
      ws: null,
      open: false,
      backoffMs: 2500,
      retryTimer: null,
      authed: false,
      eose: false,
      subId: "",
    };
    sockets.set(url, existing);

    if (existing.ws && (existing.ws.readyState === 0 || existing.ws.readyState === 1)) return;

    let ws;
    try {
      ws = new WebSocket(url);
    } catch (_) {
      scheduleReconnect(url, existing);
      return;
    }
    existing.ws = ws;
    existing.open = false;
    existing.authed = false;
    existing.eose = false;

    ws.onopen = () => {
      if (destroyed) {
        try {
          ws.close();
        } catch (_) {}
        return;
      }
      existing.open = true;
      existing.backoffMs = 2500;
      sendSubToRelay(url, existing);
      flushPendingToRelay(existing);
      emitState();
    };

    ws.onmessage = (ev) => {
      void handleRelayMessage(url, existing, ev.data);
    };

    ws.onerror = () => {};

    ws.onclose = () => {
      existing.open = false;
      existing.ws = null;
      existing.subId = "";
      emitState();
      if (!destroyed) scheduleReconnect(url, existing);
    };
  }

  function scheduleReconnect(url, entry) {
    if (destroyed || entry.retryTimer) return;
    const delay = Math.min(30_000, entry.backoffMs + Math.floor(Math.random() * 1500));
    entry.backoffMs = Math.min(30_000, Math.round(entry.backoffMs * 1.8));
    entry.retryTimer = setTimeout(() => {
      entry.retryTimer = null;
      connectRelay(url);
    }, delay);
  }

  function start() {
    if (destroyed) return;
    for (const url of relayUrls) {
      connectRelay(url);
    }
    emitState();
  }

  async function setSubscriptions({ myFingerprint, roomCode }) {
    if (destroyed) return;
    const fpClean = String(myFingerprint || "").trim().toUpperCase();
    const roomClean = String(roomCode || "").trim().toUpperCase();

    let changed = false;
    if (fpClean && (!activeDmBox || activeDmBox.fp !== fpClean)) {
      const keys = await deriveMailboxKeys("dm", fpClean);
      activeDmBox = { ...keys, fp: fpClean };
      changed = true;
    }
    if (roomClean && (!activeRoomBox || activeRoomBox.roomCode !== roomClean)) {
      const keys = await deriveMailboxKeys("room", roomClean);
      activeRoomBox = { ...keys, roomCode: roomClean };
      changed = true;
    }

    if (changed) {
      synced = false;
      for (const [url, entry] of sockets.entries()) {
        if (entry.open) sendSubToRelay(url, entry);
      }
      emitState();
    }
  }

  async function publishToMailbox({ scope, id, packet }) {
    if (destroyed || !id || !packet) return { ok: false, reason: "invalid" };
    try {
      const keys = await deriveMailboxKeys(scope, id);
      const event = await createMailboxEvent({ mailboxPubKeyHex: keys.pubKeyHex, packet });
      if (!event) {
        return { ok: false, reason: "too_large" };
      }

      // Mark our own published event id as seen so relays don't echo it back redundantly
      seenEventIds.add(event.id);

      const item = { event, ts: Date.now(), sentTo: new Set() };
      pendingPublishes.push(item);
      if (pendingPublishes.length > 40) pendingPublishes.shift();

      let sent = 0;
      for (const [url, entry] of sockets.entries()) {
        if (entry.open && entry.ws && entry.ws.readyState === 1) {
          item.sentTo.add(url);
          try {
            entry.ws.send(JSON.stringify(["EVENT", event]));
            sent++;
          } catch (_) {}
        }
      }
      return { ok: true, eventId: event.id, sentRelays: sent };
    } catch (err) {
      return { ok: false, reason: err?.message || "publish_failed" };
    }
  }

  function syncNow() {
    if (destroyed) return;
    synced = false;
    for (const [url, entry] of sockets.entries()) {
      if (entry.open) sendSubToRelay(url, entry);
      else connectRelay(url);
    }
    emitState();
  }

  function destroy() {
    destroyed = true;
    for (const entry of sockets.values()) {
      if (entry.retryTimer) clearTimeout(entry.retryTimer);
      if (entry.ws) {
        try {
          entry.ws.close();
        } catch (_) {}
      }
    }
    sockets.clear();
  }

  return {
    start,
    setSubscriptions,
    publishToMailbox,
    syncNow,
    destroy,
  };
}
