/**
 * Media & Metadata Privacy Helpers:
 * - SHA-256 hashing for opaque MQTT room topics & unlinkable DM recipient hints
 * - External GIF/Image URL allowlist to block IP-grabber image links
 */

export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function hashRoomTopic(room) {
  const clean = String(room || "MAIN").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12) || "MAIN";
  const hex = await sha256Hex(`ciphercord-relay-v1:${clean}`);
  return `ccr1/${hex.slice(0, 32)}`;
}

export async function makeDmTargetHint(msgId, targetFingerprint) {
  const hex = await sha256Hex(`dm-hint:${msgId}:${String(targetFingerprint || "").toUpperCase()}`);
  return hex.slice(0, 16);
}

const TRUSTED_MEDIA_SUFFIXES = [
  ".klipy.com",
  ".giphy.com",
  ".tenor.com",
];

/**
 * Determines whether an image/GIF URL is safe to auto-load without leaking
 * the user's IP to an arbitrary third-party server controlled by a peer.
 */
export function classifyMediaUrl(url) {
  const s = String(url || "").trim();
  if (!s) return { safeAutoLoad: false, host: "", reason: "empty" };
  if (s.startsWith("data:image/")) {
    return { safeAutoLoad: true, host: "inline-e2ee", reason: "inline" };
  }
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return { safeAutoLoad: false, host: parsed.hostname || "unknown", reason: "protocol" };
    }
    const host = parsed.hostname.toLowerCase();
    const isTrustedCdn = TRUSTED_MEDIA_SUFFIXES.some(
      (suffix) => host === suffix.slice(1) || host.endsWith(suffix)
    );
    if (isTrustedCdn) {
      return { safeAutoLoad: true, host, reason: "trusted-cdn" };
    }
    return { safeAutoLoad: false, host, reason: "untrusted-external" };
  } catch (_) {
    return { safeAutoLoad: false, host: "invalid-url", reason: "invalid" };
  }
}
