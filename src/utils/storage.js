/**
 * Local persistence helpers for CipherCord identity, servers/rooms, channels,
 * trusted PGP contacts, favorite GIFs, and user preferences.
 */

const PREFIX = "ciphercord_v1_";

export const AVATAR_COLORS = [
  "#5865f2",
  "#23a55a",
  "#f0b232",
  "#f23f43",
  "#eb459e",
  "#00a8fc",
  "#9b59b6",
  "#1abc9c",
];

export const DEFAULT_SERVERS = [
  {
    id: "srv-main",
    name: "CipherCord HQ",
    roomCode: "MAIN",
    iconText: "CC",
    accent: "#5865f2",
    channels: [
      { id: "general", name: "general", type: "text", topic: "End-to-end OpenPGP encrypted P2P lobby — messages never touch a central server." },
      { id: "encrypted-ops", name: "encrypted-ops", type: "text", topic: "High-assurance PGP verified discussions & key fingerprints." },
      { id: "gifs-and-memes", name: "gifs-and-memes", type: "text", topic: "Drop encrypted GIFs, reactions, and media over WebRTC DataChannels." },
      { id: "voice-lounge", name: "General Voice", type: "voice", topic: "Native P2P WebRTC Voice with AudioWorklet noise gate" },
    ],
  },
];

export function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

export function saveJson(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch (_) {}
}

export function randomDefaultUsername() {
  const adj = ["Cipher", "Vector", "Shadow", "Nova", "Signal", "Pulse", "Ghost", "Mesh"];
  const noun = ["Fox", "Node", "Wolf", "Hawk", "Owl", "Lynx", "Rook", "Spark"];
  const num = Math.floor(10 + Math.random() * 89);
  return `${adj[Math.floor(Math.random() * adj.length)]}${noun[Math.floor(Math.random() * noun.length)]}${num}`;
}

export function randomAvatarColor() {
  return AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
}

export function getInitials(name) {
  const s = String(name || "?").trim();
  const parts = s.split(/\s+/);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return s.slice(0, 2).toUpperCase();
}
