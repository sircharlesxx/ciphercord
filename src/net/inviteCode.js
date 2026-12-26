/**
 * Compressed copy/paste WebRTC SDP invite & reply code encoder/decoder
 * for strict firewall / air-gapped manual WebRTC pairing (`?mp=rtc`).
 */

function b64u(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function unb64u(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pipeBytes(bytes, stream, cap) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) {
      try { reader.cancel(); } catch (_) {}
      throw new Error("Invite code too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

export async function encodeInviteCode(kind, sdp) {
  const json = new TextEncoder().encode(JSON.stringify({ v: 1, t: kind, s: sdp }));
  if (typeof CompressionStream === "function") {
    try {
      return "CC1." + b64u(await pipeBytes(json, new CompressionStream("deflate-raw"), 65536));
    } catch (_) {}
  }
  return "CC0." + b64u(json);
}

export async function decodeInviteCode(text, kind) {
  const code = String(text || "").replace(/\s+/g, "");
  const m = /^CC([01])\.([A-Za-z0-9_-]{16,16000})$/.exec(code);
  if (!m) throw new Error("That does not look like a CipherCord invite code.");
  let bytes = unb64u(m[2]);
  if (m[1] === "1") {
    if (typeof DecompressionStream !== "function") {
      throw new Error("This browser cannot read compressed codes.");
    }
    bytes = await pipeBytes(bytes, new DecompressionStream("deflate-raw"), 32768);
  }
  let obj;
  try {
    obj = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (_) {
    throw new Error("Invite code is damaged.");
  }
  if (
    !obj ||
    typeof obj !== "object" ||
    obj.v !== 1 ||
    typeof obj.s !== "string" ||
    obj.s.length > 24000 ||
    !obj.s.startsWith("v=0")
  ) {
    throw new Error("Invite code is damaged.");
  }
  if (obj.t !== kind) {
    throw new Error(
      kind === "o"
        ? "That is a reply code; paste the invite code."
        : "That is an invite code; paste the reply code."
    );
  }
  return obj.s;
}
