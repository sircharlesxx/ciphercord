import { useEffect, useMemo, useRef, useState, useCallback } from "react";
import { createP2PNet } from "./net/p2pMesh.js";
import { createNostrMailbox } from "./net/nostrMailbox.js";
import {
  generatePgpIdentity,
  importPgpKeypair,
  parsePublicKey,
  signIdentityProof,
  verifyIdentityProof,
  encryptAndSignPayload,
  decryptAndVerifyPayload,
  shortKeyId,
} from "./crypto/pgp.js";
import {
  DEFAULT_SERVERS,
  loadJson,
  saveJson,
  randomDefaultUsername,
  randomAvatarColor,
} from "./utils/storage.js";
import { isGifUrl } from "./utils/sanitize.js";
import { makeDmTargetHint } from "./utils/mediaPrivacy.js";
import { Video, ShieldAlert } from "lucide-react";
import ServerRail from "./components/ServerRail.jsx";
import ChannelSidebar from "./components/ChannelSidebar.jsx";
import ChatArea from "./components/ChatArea.jsx";
import MediaStage from "./components/MediaStage.jsx";
import MemberList from "./components/MemberList.jsx";
import ModalDialog from "./components/ModalDialog.jsx";
import PgpInspectorModal from "./components/PgpInspectorModal.jsx";
import UserPopoutModal from "./components/UserPopoutModal.jsx";
import SettingsModal from "./components/SettingsModal.jsx";
import NetworkModal from "./components/NetworkModal.jsx";
import CreateRoomModal from "./components/CreateRoomModal.jsx";

function makeMsgId() {
  const arr = new Uint32Array(2);
  crypto.getRandomValues(arr);
  return `m_${Date.now().toString(36)}_${arr[0].toString(16)}${arr[1].toString(16)}`;
}

/**
 * Determine whether this tab should use persistent localStorage identity
 * or a distinct per-tab sessionStorage identity (so opening 2 tabs in one
 * browser automatically gives them separate PGP keypairs for instant E2EE chat).
 */
function resolveTabIdentityStore() {
  const params = new URLSearchParams(window.location.search);
  const profileSlot = (params.get("profile") || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 20);
  if (profileSlot) {
    return {
      isEphemeralTab: false,
      keySuffix: `_${profileSlot}`,
      storage: localStorage,
      forcedName: profileSlot,
    };
  }

  // Check if another tab already holds the primary localStorage lease
  const tabId = sessionStorage.getItem("cc_tab_id") || `tab_${Math.random().toString(36).slice(2, 10)}`;
  sessionStorage.setItem("cc_tab_id", tabId);

  const leaseRaw = localStorage.getItem("ciphercord_v1_primary_lease");
  let lease = null;
  try {
    lease = leaseRaw ? JSON.parse(leaseRaw) : null;
  } catch (_) {}

  const now = Date.now();
  const isSecondary =
    sessionStorage.getItem("cc_secondary_tab") === "1" ||
    (lease && lease.tabId !== tabId && now - lease.ts < 8000);

  if (isSecondary) {
    sessionStorage.setItem("cc_secondary_tab", "1");
    return {
      isEphemeralTab: true,
      keySuffix: "",
      storage: sessionStorage,
      forcedName: "",
    };
  }

  localStorage.setItem("ciphercord_v1_primary_lease", JSON.stringify({ tabId, ts: now }));
  return {
    isEphemeralTab: false,
    keySuffix: "",
    storage: localStorage,
    forcedName: "",
    tabId,
  };
}

export default function App() {
  const tabStoreRef = useRef(null);
  if (!tabStoreRef.current) tabStoreRef.current = resolveTabIdentityStore();
  const tabStore = tabStoreRef.current;

  const readScoped = useCallback(
    (k, fallback) => {
      try {
        const raw = tabStore.storage.getItem("ciphercord_v1_" + k + tabStore.keySuffix);
        return raw ? JSON.parse(raw) : fallback;
      } catch (_) {
        return fallback;
      }
    },
    [tabStore]
  );

  const writeScoped = useCallback(
    (k, val) => {
      try {
        tabStore.storage.setItem("ciphercord_v1_" + k + tabStore.keySuffix, JSON.stringify(val));
      } catch (_) {}
    },
    [tabStore]
  );

  // User profile & PGP identity
  const [profile, setProfile] = useState(() =>
    readScoped("profile", {
      username: tabStore.forcedName || randomDefaultUsername(),
      bio: "End-to-end encrypted on CipherCord P2P",
      avatarColor: randomAvatarColor(),
    })
  );
  const [identity, setIdentity] = useState(() => readScoped("identity", null));
  const [passphrase, setPassphrase] = useState("");

  // Servers, channels, active navigation
  const [servers, setServers] = useState(() => loadJson("servers", DEFAULT_SERVERS));
  const [mode, setMode] = useState("server"); // "server" | "dm"
  const [activeServerId, setActiveServerId] = useState(() => loadJson("servers", DEFAULT_SERVERS)[0]?.id || "srv-main");
  const [activeChannelId, setActiveChannelId] = useState("general");
  const [activeDmFp, setActiveDmFp] = useState(null);

  // Messages keyed by `${roomCode}:${channelId}` or `dm:${peerFingerprint}`
  const [messagesByKey, setMessagesByKey] = useState(() => readScoped("messages", {}));
  const [unreadChannels, setUnreadChannels] = useState({});
  const [unreadDms, setUnreadDms] = useState({});

  // Known peers / contacts keyed by PGP fingerprint
  const [contacts, setContacts] = useState(() => readScoped("contacts", {}));
  // Live online mapping: fingerprint -> { netId, rttMs, bridged, voiceChannelId }
  const [onlineByFp, setOnlineByFp] = useState({});
  // Reverse lookup: netId -> fingerprint
  const netIdToFpRef = useRef(new Map());

  // Typing users keyed by conversationKey -> Map<username, expiryMs>
  const [typingByKey, setTypingByKey] = useState({});

  // GIF favorites & optional external API key
  const [favoriteGifs, setFavoriteGifs] = useState(() => loadJson("fav_gifs", []));
  const [gifApiConfig, setGifApiConfig] = useState(() => loadJson("gif_api", { provider: "klipy", apiKey: "" }));

  // UI controls & modals (member list starts closed on mobile so chat is immediately usable)
  const [showMembers, setShowMembers] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth > 960 : true
  );
  const [showChatWithStage, setShowChatWithStage] = useState(true);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [inspectMessage, setInspectMessage] = useState(null);
  const [popoutUser, setPopoutUser] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState("pgp");
  const [networkOpen, setNetworkOpen] = useState(false);
  const [createModal, setCreateModal] = useState(null); // "server" | "channel" | "contact" | null
  const [pendingVoiceChannelId, setPendingVoiceChannelId] = useState(null);
  const [toast, setToast] = useState("");

  // P2P Network state
  const [netState, setNetState] = useState({
    myId: 0,
    myPeerId: "",
    room: "MAIN",
    shard: 0,
    transportKind: "relay",
    ipHidden: true,
    connected: false,
    status: "Bootstrapping PGP & Privacy Relay...",
    avgRttMs: -1,
    anchorId: 0,
    isAnchor: true,
    trackersUp: 0,
    signalTarget: 4,
    peers: [],
    stats: { sent: 0, recv: 0, dropped: 0, relayed: 0 },
    metrics: {},
    voice: {
      inVoiceChannel: false,
      voiceChannelId: null,
      micOn: false,
      deafened: false,
      camOn: false,
      screenOn: false,
      screenPreset: "crisp",
      camPreset: "hd",
      localVideoStream: null,
      remoteVideos: [],
      remoteStreams: 0,
      stats: { codec: "", width: 0, height: 0, fps: 0, kbps: 0 },
      err: "",
    },
  });

  const netRef = useRef(null);
  const mailboxRef = useRef(null);
  const publishedIdRoomsRef = useRef(new Set());
  const returnToRelayOnLeaveRef = useRef(false);
  const identityRef = useRef(identity);
  const profileRef = useRef(profile);
  const passphraseRef = useRef(passphrase);
  const contactsRef = useRef(contacts);
  const serversRef = useRef(servers);
  const activeRef = useRef({ mode, activeServerId, activeChannelId, activeDmFp });
  const seenMsgIdsRef = useRef(new Set());
  const toastTimerRef = useRef(null);

  identityRef.current = identity;
  profileRef.current = profile;
  passphraseRef.current = passphrase;
  contactsRef.current = contacts;
  serversRef.current = servers;
  activeRef.current = { mode, activeServerId, activeChannelId, activeDmFp };

  const showToast = useCallback((text) => {
    setToast(text);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(""), 3200);
  }, []);

  // Keep primary tab lease fresh so secondary tabs get distinct PGP identities
  useEffect(() => {
    if (tabStore.isEphemeralTab || !tabStore.tabId) return;
    const id = setInterval(() => {
      try {
        localStorage.setItem("ciphercord_v1_primary_lease", JSON.stringify({ tabId: tabStore.tabId, ts: Date.now() }));
      } catch (_) {}
    }, 3000);
    return () => clearInterval(id);
  }, [tabStore]);

  // Persist local state
  useEffect(() => writeScoped("profile", profile), [profile, writeScoped]);
  useEffect(() => {
    if (identity) writeScoped("identity", identity);
  }, [identity, writeScoped]);
  useEffect(() => writeScoped("contacts", contacts), [contacts, writeScoped]);
  useEffect(() => {
    const compact = {};
    for (const [k, list] of Object.entries(messagesByKey)) {
      if (!Array.isArray(list) || list.length === 0) continue;
      compact[k] = list
        .filter((m) => m && !m.system)
        .slice(-80)
        .map((m) => ({
          ...m,
          // Keep URL GIFs, skip oversized inline data URLs from localStorage quota
          gif: m.gif && m.gif.isDataUrl && (m.gif.url || "").length > 40000 ? null : m.gif,
        }));
    }
    writeScoped("messages", compact);
  }, [messagesByKey, writeScoped]);
  useEffect(() => saveJson("servers", servers), [servers]);
  useEffect(() => saveJson("fav_gifs", favoriteGifs), [favoriteGifs]);
  useEffect(() => saveJson("gif_api", gifApiConfig), [gifApiConfig]);

  // Generate OpenPGP ECC Curve25519 keypair automatically on first launch
  useEffect(() => {
    if (identity) return;
    let cancelled = false;
    (async () => {
      try {
        const fresh = await generatePgpIdentity({ username: profile.username, algorithm: "ecc" });
        if (cancelled) return;
        setIdentity(fresh);
        if (tabStore.isEphemeralTab) {
          showToast(`New tab identity generated: ${profile.username} (${fresh.keyId})`);
        } else {
          showToast(`Generated OpenPGP keypair ${fresh.keyId}`);
        }
      } catch (e) {
        console.error("PGP keygen failed:", e);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [identity, profile.username, tabStore.isEphemeralTab, showToast]);

  const activeServer = useMemo(
    () => servers.find((s) => s.id === activeServerId) || servers[0],
    [servers, activeServerId]
  );

  const activeChannel = useMemo(() => {
    const chs = activeServer?.channels || [];
    return chs.find((c) => c.id === activeChannelId && c.type === "text") || chs.find((c) => c.type === "text") || chs[0];
  }, [activeServer, activeChannelId]);

  const activeConvKey = useMemo(() => {
    if (mode === "dm") return activeDmFp ? `dm:${activeDmFp}` : "dm:none";
    return `${activeServer?.roomCode || "MAIN"}:${activeChannel?.id || "general"}`;
  }, [mode, activeDmFp, activeServer, activeChannel]);

  const appendMessage = useCallback((convKey, msg) => {
    setMessagesByKey((prev) => {
      const list = prev[convKey] || [];
      if (list.some((m) => m.id === msg.id)) return prev;
      const merged = [...list, msg];
      merged.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
      return { ...prev, [convKey]: merged.slice(-250) };
    });
  }, []);

  // Broadcast signed PGP Identity handshake to peer(s) and mirror once per room to the Nostr room mailbox
  const announceIdentity = useCallback(async (targetNetId = null, forcePublishMailbox = false) => {
    const id = identityRef.current;
    const prof = profileRef.current;
    const net = netRef.current;
    if (!id || !net) return;
    const srv = serversRef.current.find((s) => s.id === activeRef.current.activeServerId) || serversRef.current[0];
    const roomCode = srv?.roomCode || "MAIN";
    const ts = Date.now();
    const challengeText = `CIPHERCORD-ID|${id.fingerprint}|${prof.username}|${ts}`;
    try {
      const proofSig = await signIdentityProof({
        challengeText,
        privateKeyArmored: id.privateKeyArmored,
        passphrase: passphraseRef.current,
      });
      const voiceSnap = net.voice.getState();
      const pkt = {
        kind: "cc_identity",
        username: prof.username,
        bio: prof.bio || "",
        avatarColor: prof.avatarColor,
        publicKeyArmored: id.publicKeyArmored,
        fingerprint: id.fingerprint,
        voiceChannelId: voiceSnap.voiceChannelId,
        sharingScreen: !!voiceSnap.screenOn,
        roomCode,
        channels: (srv?.channels || []).filter((c) => c.type === "text").map((c) => ({ id: c.id, name: c.name, topic: c.topic })),
        ts,
        proofSig,
      };
      if (targetNetId) net.sendJsonToPeer(targetNetId, pkt);
      else net.broadcastJson(pkt);

      // Publish our signed PGP public key card once per room to the Nostr room mailbox
      // so offline/returning peers can verify our signature and send us offline DMs.
      const idPublishKey = `${roomCode}:${id.fingerprint}:${prof.username}`;
      if (
        !targetNetId &&
        mailboxRef.current &&
        (forcePublishMailbox || !publishedIdRoomsRef.current.has(idPublishKey))
      ) {
        publishedIdRoomsRef.current.add(idPublishKey);
        const dirPkt = { ...pkt, voiceChannelId: null, sharingScreen: false };
        void mailboxRef.current.publishToMailbox({ scope: "room", id: roomCode, packet: dirPkt });
      }
    } catch (e) {
      console.warn("Identity announce failed:", e);
    }
  }, []);

  // Handle incoming P2P chunked messages (live OR replayed asynchronously from Nostr encrypted mailbox)
  const handleIncomingP2P = useCallback(
    async (obj, fromNetId, bridged, fromMailbox = false) => {
      const myIdObj = identityRef.current;
      if (!obj || typeof obj !== "object") return;

      // 1. Signed PGP Identity Handshake (live peer OR Nostr room directory card)
      if (obj.kind === "cc_identity") {
        if (!obj.publicKeyArmored || !obj.fingerprint || !obj.proofSig) return;
        try {
          const parsed = await parsePublicKey(obj.publicKeyArmored);
          if (parsed.fingerprint !== String(obj.fingerprint).toUpperCase()) return;
          if (myIdObj && parsed.fingerprint === myIdObj.fingerprint) return;
          const challengeText = `CIPHERCORD-ID|${parsed.fingerprint}|${obj.username}|${obj.ts}`;
          const valid = await verifyIdentityProof({
            challengeText,
            signatureArmored: obj.proofSig,
            publicKeyArmored: obj.publicKeyArmored,
          });
          if (!valid) return;

          const roomTag = String(obj.roomCode || "MAIN").toUpperCase();
          setContacts((prev) => {
            const existing = prev[parsed.fingerprint];
            const prevRooms = Array.isArray(existing?.rooms) ? existing.rooms : [];
            const nextRooms = prevRooms.includes(roomTag) ? prevRooms : [...prevRooms, roomTag];
            // For older mailbox cards, don't overwrite a newer profile update
            const incomingTs = Number(obj.ts) || Date.now();
            if (fromMailbox && existing?.lastSeen && existing.lastSeen > incomingTs) {
              if (nextRooms.length === prevRooms.length) return prev;
              return { ...prev, [parsed.fingerprint]: { ...existing, rooms: nextRooms } };
            }
            return {
              ...prev,
              [parsed.fingerprint]: {
                fingerprint: parsed.fingerprint,
                username: String(obj.username || "Peer").slice(0, 32),
                bio: String(obj.bio || "").slice(0, 140),
                avatarColor: obj.avatarColor || existing?.avatarColor || randomAvatarColor(),
                publicKeyArmored: obj.publicKeyArmored,
                trusted: existing?.trusted || false,
                rooms: nextRooms,
                lastSeen: fromMailbox ? Math.max(existing?.lastSeen || 0, incomingTs) : Date.now(),
              },
            };
          });

          // Sync any peer-created channels in the same room
          if (Array.isArray(obj.channels) && obj.roomCode) {
            setServers((prev) =>
              prev.map((srv) => {
                if (srv.roomCode !== obj.roomCode) return srv;
                const existingIds = new Set(srv.channels.map((c) => c.id));
                const additions = [];
                for (const c of obj.channels) {
                  if (c && typeof c.id === "string" && typeof c.name === "string" && !existingIds.has(c.id)) {
                    existingIds.add(c.id);
                    additions.push({
                      id: c.id.slice(0, 32),
                      name: c.name.slice(0, 32),
                      type: "text",
                      topic: String(c.topic || "").slice(0, 120),
                    });
                  }
                }
                if (additions.length === 0) return srv;
                return { ...srv, channels: [...srv.channels, ...additions] };
              })
            );
          }

          // Mailbox identity cards populate offline Contacts & PGP keys without marking the peer live-online
          if (fromMailbox) return;

          const prevFp = netIdToFpRef.current.get(fromNetId);
          const isNewForSession = prevFp !== parsed.fingerprint;
          netIdToFpRef.current.set(fromNetId, parsed.fingerprint);

          setOnlineByFp((prev) => ({
            ...prev,
            [parsed.fingerprint]: {
              netId: fromNetId,
              bridged: !!bridged,
              voiceChannelId: obj.voiceChannelId || null,
              sharingScreen: !!obj.sharingScreen,
            },
          }));

          if (isNewForSession) {
            void announceIdentity(fromNetId);
          }
        } catch (err) {
          console.warn("Rejected invalid PGP identity:", err);
        }
        return;
      }

      // 1b. Identity repair request when a peer received a message before our key arrived
      if (obj.kind === "cc_id_req") {
        if (fromMailbox) return;
        if (!obj.targetFp || (myIdObj && String(obj.targetFp).toUpperCase() === myIdObj.fingerprint)) {
          void announceIdentity(fromNetId || null);
        }
        return;
      }

      // 2. Typing indicator (live only)
      if (obj.kind === "cc_typing") {
        if (fromMailbox) return;
        const senderFp = netIdToFpRef.current.get(fromNetId);
        const peer = senderFp ? contactsRef.current[senderFp] : null;
        if (!peer) return;
        if (obj.scope === "dm" && obj.targetHint && myIdObj) {
          const expected = await makeDmTargetHint(obj.nonce || "typing", myIdObj.fingerprint);
          if (obj.targetHint !== expected) return;
        }
        const convKey =
          obj.scope === "dm"
            ? `dm:${senderFp}`
            : `${obj.roomCode || "MAIN"}:${obj.channelId || "general"}`;
        setTypingByKey((prev) => {
          const nextMap = { ...(prev[convKey] || {}), [peer.username]: Date.now() + 3500 };
          return { ...prev, [convKey]: nextMap };
        });
        return;
      }

      // 3. Encrypted Channel Message OR Encrypted 1-to-1 DM
      if (obj.kind === "cc_chan_msg" || obj.kind === "cc_dm_msg") {
        if (!myIdObj || !obj.pgpArmor || !obj.msgId) return;
        if (seenMsgIdsRef.current.has(obj.msgId)) return;

        const senderFp = String(obj.senderFp || netIdToFpRef.current.get(fromNetId) || "").toUpperCase();
        const isSelfSent = senderFp === myIdObj.fingerprint;

        if (obj.kind === "cc_dm_msg" && !isSelfSent) {
          if (obj.targetHint) {
            const expectedHint = await makeDmTargetHint(obj.msgId, myIdObj.fingerprint);
            if (obj.targetHint !== expectedHint) return;
          } else if (obj.targetFp && obj.targetFp !== myIdObj.fingerprint) {
            return;
          }
        }

        const senderContact = isSelfSent ? null : contactsRef.current[senderFp];
        const verifyPubKey = isSelfSent ? myIdObj.publicKeyArmored : senderContact?.publicKeyArmored || null;

        // If we received a live message from a peer whose PGP public key we don't have yet,
        // immediately request their identity & share ours so future messages are mutually verified & encrypted.
        if (!fromMailbox && !isSelfSent && senderFp && !senderContact?.publicKeyArmored && netRef.current) {
          if (fromNetId) {
            netRef.current.sendJsonToPeer(fromNetId, { kind: "cc_id_req", targetFp: senderFp });
          } else {
            netRef.current.broadcastJson({ kind: "cc_id_req", targetFp: senderFp });
          }
          void announceIdentity(fromNetId || null);
        }

        try {
          const { payload, verified } = await decryptAndVerifyPayload({
            armoredCiphertext: obj.pgpArmor,
            myPrivateKeyArmored: myIdObj.privateKeyArmored,
            passphrase: passphraseRef.current,
            senderPublicKeyArmored: verifyPubKey,
          });

          seenMsgIdsRef.current.add(obj.msgId);
          if (seenMsgIdsRef.current.size > 1000) {
            seenMsgIdsRef.current.delete(seenMsgIdsRef.current.values().next().value);
          }

          if (payload.type === "reaction") {
            const dmPeerFp = isSelfSent ? payload.peerFp || senderFp : senderFp;
            const targetKey =
              payload.scope === "dm"
                ? `dm:${dmPeerFp}`
                : `${payload.roomCode || "MAIN"}:${payload.channelId || "general"}`;
            setMessagesByKey((prev) => {
              const list = prev[targetKey] || [];
              return {
                ...prev,
                [targetKey]: list.map((m) => {
                  if (m.id !== payload.targetMsgId) return m;
                  const rx = { ...(m.reactions || {}) };
                  const arr = new Set(rx[payload.emoji] || []);
                  if (arr.has(senderFp)) arr.delete(senderFp);
                  else arr.add(senderFp);
                  rx[payload.emoji] = [...arr];
                  return { ...m, reactions: rx };
                }),
              };
            });
            return;
          }

          const dmThreadFp = isSelfSent ? String(payload.peerFp || "").toUpperCase() : senderFp;
          if (obj.kind === "cc_dm_msg" && !dmThreadFp) return;

          const convKey =
            obj.kind === "cc_dm_msg"
              ? `dm:${dmThreadFp}`
              : `${payload.roomCode || obj.roomCode || "MAIN"}:${payload.channelId || obj.channelId || "general"}`;

          appendMessage(convKey, {
            id: obj.msgId,
            text: payload.text || "",
            gif: payload.gif || null,
            replyTo: payload.replyTo || null,
            timestamp: payload.timestamp || Date.now(),
            authorName: isSelfSent
              ? profileRef.current.username
              : senderContact?.username || payload.authorName || "Peer",
            authorColor: isSelfSent
              ? profileRef.current.avatarColor
              : senderContact?.avatarColor || payload.authorColor || "#5865f2",
            authorFp: senderFp,
            authorPubKey: verifyPubKey,
            verified,
            pgpArmor: obj.pgpArmor,
            recipientCount: obj.recipientCount || 2,
            reactions: {},
            fromOfflineMailbox: !!fromMailbox,
          });

          // Clear typing indicator for sender
          if (!fromMailbox && senderContact?.username) {
            setTypingByKey((prev) => {
              if (!prev[convKey]) return prev;
              const copy = { ...prev[convKey] };
              delete copy[senderContact.username];
              return { ...prev, [convKey]: copy };
            });
          }

          // Track unread counters for messages from other users when looking elsewhere
          if (!isSelfSent) {
            const cur = activeRef.current;
            if (obj.kind === "cc_dm_msg") {
              if (cur.mode !== "dm" || cur.activeDmFp !== dmThreadFp) {
                setUnreadDms((prev) => ({ ...prev, [dmThreadFp]: (prev[dmThreadFp] || 0) + 1 }));
              }
            } else {
              const curSrv = serversRef.current.find((s) => s.id === cur.activeServerId);
              const chanKey = `${curSrv?.id || "srv-main"}:${payload.channelId || obj.channelId || "general"}`;
              if (cur.mode !== "server" || cur.activeChannelId !== (payload.channelId || obj.channelId)) {
                setUnreadChannels((prev) => ({ ...prev, [chanKey]: (prev[chanKey] || 0) + 1 }));
              }
            }
          }
        } catch (_) {
          // If a live channel message couldn't be decrypted, the sender likely missed our PGP key — re-announce it!
          if (!fromMailbox && obj.kind === "cc_chan_msg" && fromNetId) {
            void announceIdentity(fromNetId);
          }
        }
      }
    },
    [announceIdentity, appendMessage]
  );

  // Boot zero-server P2P WebRTC / Privacy Relay netcode
  useEffect(() => {
    const net = createP2PNet({
      onStateChange: (snap) => setNetState(snap),
      onPeerJoin: (peerNetId) => {
        void announceIdentity(peerNetId);
      },
      onPeerLeave: (peerNetId) => {
        const fp = netIdToFpRef.current.get(peerNetId);
        netIdToFpRef.current.delete(peerNetId);
        if (fp) {
          setOnlineByFp((prev) => {
            if (!prev[fp]) return prev;
            const next = { ...prev };
            delete next[fp];
            return next;
          });
        }
      },
      onMessage: (obj, fromId, bridged) => {
        void handleIncomingP2P(obj, fromId, bridged, false);
      },
    });
    netRef.current = net;
    net.start();
    return () => {
      net.destroy();
      netRef.current = null;
    };
  }, [announceIdentity, handleIncomingP2P]);

  // Silently sync offline DMs & channel history in the background
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if ((params.get("mp") || "").toLowerCase() === "tabs") {
      return;
    }
    const mb = createNostrMailbox({
      onEnvelope: (pkt) => {
        void handleIncomingP2P(pkt, 0, false, true);
      },
    });
    mailboxRef.current = mb;
    mb.start();
    return () => {
      mb.destroy();
      mailboxRef.current = null;
    };
  }, [handleIncomingP2P]);

  // Re-announce identity & sync history when mobile/desktop tab wakes from background
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void announceIdentity();
        mailboxRef.current?.syncNow();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [announceIdentity]);

  // Keep Nostr mailbox subscriptions synced with our PGP fingerprint + active room code
  const activeRoomCode = activeServer?.roomCode || "MAIN";
  useEffect(() => {
    if (!identity?.fingerprint || !mailboxRef.current) return;
    void mailboxRef.current.setSubscriptions({
      myFingerprint: identity.fingerprint,
      roomCode: activeRoomCode,
    });
  }, [identity?.fingerprint, activeRoomCode]);

  // Announce identity as soon as keypair finishes generating or room switches
  useEffect(() => {
    if (identity && netRef.current) {
      void announceIdentity();
    }
  }, [identity, activeRoomCode, announceIdentity]);

  // Keep peers informed when local screen share starts/stops (including native browser "Stop sharing" bar)
  const isScreenSharing = !!netState.voice?.screenOn;
  useEffect(() => {
    if (identity && netRef.current && netState.voice?.inVoiceChannel) {
      void announceIdentity();
    }
  }, [isScreenSharing, identity, netState.voice?.inVoiceChannel, announceIdentity]);

  // Periodically prune expired typing indicators
  useEffect(() => {
    const id = setInterval(() => {
      const now = Date.now();
      setTypingByKey((prev) => {
        let changed = false;
        const next = {};
        for (const [k, map] of Object.entries(prev)) {
          const kept = {};
          for (const [u, exp] of Object.entries(map)) {
            if (exp > now) kept[u] = exp;
            else changed = true;
          }
          if (Object.keys(kept).length > 0) next[k] = kept;
        }
        return changed ? next : prev;
      });
    }, 1000);
    return () => clearInterval(id);
  }, []);

  // Build enriched member lists combining contacts + live P2P RTT/bridge state
  const { onlinePeers, offlineContacts, dmContacts, selfMember } = useMemo(() => {
    const rttByNetId = new Map((netState.peers || []).map((p) => [p.id, p]));
    const online = [];
    const offline = [];

    for (const c of Object.values(contacts)) {
      if (identity && c.fingerprint === identity.fingerprint) continue;
      const live = onlineByFp[c.fingerprint];
      const netPeer = live ? rttByNetId.get(live.netId) : null;
      const enriched = {
        ...c,
        online: !!live,
        netId: live?.netId || null,
        rttMs: netPeer ? netPeer.rttMs : -1,
        bridged: netState.transportKind === "mesh" && !!(live?.bridged || (netPeer && !netPeer.directOpen)),
        voiceChannelId: live?.voiceChannelId || null,
        sharingScreen: !!live?.sharingScreen,
      };
      if (enriched.online) online.push(enriched);
      else offline.push(enriched);
    }

    online.sort((a, b) => a.username.localeCompare(b.username));
    offline.sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));

    const selfObj = {
      isSelf: true,
      username: profile.username,
      bio: profile.bio,
      avatarColor: profile.avatarColor,
      fingerprint: identity?.fingerprint || "",
      publicKeyArmored: identity?.publicKeyArmored || "",
      trusted: true,
      online: true,
    };

    return {
      onlinePeers: online,
      offlineContacts: offline,
      dmContacts: [...online, ...offline],
      selfMember: selfObj,
    };
  }, [contacts, onlineByFp, netState.peers, identity, profile]);

  const activeDmPeer = useMemo(
    () => dmContacts.find((c) => c.fingerprint === activeDmFp) || null,
    [dmContacts, activeDmFp]
  );

  // Encrypt and send message (text and/or GIF) to active Channel or DM
  const sendEncryptedContent = useCallback(
    async ({ text = "", gif = null, replyTo = null }) => {
      if (!identity) {
        showToast("Generating your OpenPGP keypair — try again in a moment");
        return;
      }

      // Auto-detect pasted GIF URLs in text
      let finalText = text;
      let finalGif = gif;
      if (!finalGif && isGifUrl(finalText)) {
        finalGif = { url: finalText.trim(), title: "Linked GIF", isDataUrl: false };
        finalText = "";
      }

      const msgId = makeMsgId();
      const timestamp = Date.now();
      const roomCode = activeServer?.roomCode || "MAIN";
      const channelId = activeChannel?.id || "general";

      const innerPayload = {
        v: 1,
        scope: mode === "dm" ? "dm" : "channel",
        roomCode,
        channelId,
        peerFp: mode === "dm" ? activeDmPeer?.fingerprint || "" : "",
        msgId,
        text: finalText,
        gif: finalGif,
        replyTo,
        timestamp,
        authorName: profile.username,
        authorColor: profile.avatarColor,
        authorFp: identity.fingerprint,
      };

      try {
        let recipientKeys = [];
        if (mode === "dm") {
          if (!activeDmPeer) return;
          recipientKeys = [activeDmPeer.publicKeyArmored];
        } else {
          // Encrypt to ALL currently online peers + recently seen offline members of this room (up to 40)
          // so offline users can decrypt channel history from the Nostr room mailbox when they return.
          const roomUpper = roomCode.toUpperCase();
          const keySet = new Set();
          for (const p of onlinePeers) {
            if (p.publicKeyArmored) keySet.add(p.publicKeyArmored);
          }
          for (const c of offlineContacts) {
            if (keySet.size >= 40) break;
            const inRoom =
              (Array.isArray(c.rooms) && c.rooms.includes(roomUpper)) ||
              (!Array.isArray(c.rooms) && roomUpper === "MAIN");
            if (inRoom && c.publicKeyArmored) keySet.add(c.publicKeyArmored);
          }
          recipientKeys = [...keySet];
        }

        const { armoredCiphertext, recipientCount } = await encryptAndSignPayload({
          payloadObj: innerPayload,
          recipientPublicKeysArmored: recipientKeys,
          myPublicKeyArmored: identity.publicKeyArmored,
          myPrivateKeyArmored: identity.privateKeyArmored,
          passphrase,
        });

        seenMsgIdsRef.current.add(msgId);

        if (mode === "dm") {
          const targetHint = await makeDmTargetHint(msgId, activeDmPeer.fingerprint);
          const dmPkt = {
            kind: "cc_dm_msg",
            msgId,
            senderFp: identity.fingerprint,
            targetHint,
            recipientCount,
            pgpArmor: armoredCiphertext,
          };

          if (activeDmPeer.netId) {
            netRef.current?.sendJsonToPeer(activeDmPeer.netId, dmPkt);
          }

          // Quietly mirror encrypted DM to recipient + self offline sync in the background
          if (mailboxRef.current) {
            void mailboxRef.current
              .publishToMailbox({
                scope: "dm",
                id: activeDmPeer.fingerprint,
                packet: dmPkt,
              })
              .then((pubRes) => {
                if (!activeDmPeer.netId && pubRes && pubRes.reason === "too_large") {
                  showToast("File is too large (>60 KB) to send while this user is offline.");
                }
              });
            void mailboxRef.current.publishToMailbox({
              scope: "dm",
              id: identity.fingerprint,
              packet: dmPkt,
            });
          }
        } else {
          const chanPkt = {
            kind: "cc_chan_msg",
            roomCode,
            channelId,
            msgId,
            senderFp: identity.fingerprint,
            recipientCount,
            pgpArmor: armoredCiphertext,
          };
          netRef.current?.broadcastJson(chanPkt);

          // Mirror encrypted channel message to the Nostr room mailbox for offline catch-up
          if (mailboxRef.current) {
            void mailboxRef.current.publishToMailbox({
              scope: "room",
              id: roomCode,
              packet: chanPkt,
            });
          }
        }

        appendMessage(activeConvKey, {
          id: msgId,
          text: finalText,
          gif: finalGif,
          replyTo,
          timestamp,
          authorName: profile.username,
          authorColor: profile.avatarColor,
          authorFp: identity.fingerprint,
          authorPubKey: identity.publicKeyArmored,
          verified: true,
          pgpArmor: armoredCiphertext,
          recipientCount,
          reactions: {},
        });
      } catch (err) {
        console.error("PGP encrypt/send error:", err);
        showToast("Encryption error: " + (err.message || err));
      }
    },
    [identity, passphrase, mode, activeServer, activeChannel, activeDmPeer, activeConvKey, onlinePeers, offlineContacts, profile, appendMessage, showToast]
  );

  const handleUploadGifFile = useCallback(
    async (file) => {
      if (!file) return;
      if (file.size > 600 * 1024) {
        showToast("Media file must be <= 600 KB for zero-server chunked transfer.");
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result || "");
        if (!dataUrl.startsWith("data:image/")) return;
        void sendEncryptedContent({
          gif: { url: dataUrl, title: file.name, isDataUrl: true },
        });
      };
      reader.readAsDataURL(file);
    },
    [sendEncryptedContent, showToast]
  );

  const handleToggleReaction = useCallback(
    async (targetMsgId, emoji) => {
      if (!identity) return;
      // Apply locally
      setMessagesByKey((prev) => {
        const list = prev[activeConvKey] || [];
        return {
          ...prev,
          [activeConvKey]: list.map((m) => {
            if (m.id !== targetMsgId) return m;
            const rx = { ...(m.reactions || {}) };
            const arr = new Set(rx[emoji] || []);
            if (arr.has(identity.fingerprint)) arr.delete(identity.fingerprint);
            else arr.add(identity.fingerprint);
            rx[emoji] = [...arr];
            return { ...m, reactions: rx };
          }),
        };
      });

      // Encrypt & transmit reaction
      try {
        const recipientKeys =
          mode === "dm"
            ? activeDmPeer
              ? [activeDmPeer.publicKeyArmored]
              : []
            : onlinePeers.map((p) => p.publicKeyArmored).filter(Boolean);
        if (recipientKeys.length === 0) return;

        const { armoredCiphertext } = await encryptAndSignPayload({
          payloadObj: {
            v: 1,
            type: "reaction",
            scope: mode === "dm" ? "dm" : "channel",
            roomCode: activeServer?.roomCode || "MAIN",
            channelId: activeChannel?.id || "general",
            targetMsgId,
            emoji,
          },
          recipientPublicKeysArmored: recipientKeys,
          myPublicKeyArmored: identity.publicKeyArmored,
          myPrivateKeyArmored: identity.privateKeyArmored,
          passphrase,
        });

        const msgId = makeMsgId();
        if (mode === "dm" && activeDmPeer?.netId) {
          const targetHint = await makeDmTargetHint(msgId, activeDmPeer.fingerprint);
          netRef.current?.sendJsonToPeer(activeDmPeer.netId, {
            kind: "cc_dm_msg",
            msgId,
            senderFp: identity.fingerprint,
            targetHint,
            pgpArmor: armoredCiphertext,
          });
        } else {
          netRef.current?.broadcastJson({
            kind: "cc_chan_msg",
            roomCode: activeServer?.roomCode || "MAIN",
            channelId: activeChannel?.id || "general",
            msgId,
            senderFp: identity.fingerprint,
            pgpArmor: armoredCiphertext,
          });
        }
      } catch (_) {}
    },
    [identity, passphrase, activeConvKey, mode, activeDmPeer, onlinePeers, activeServer, activeChannel]
  );

  const lastTypingSentRef = useRef(0);
  const handleTyping = useCallback(() => {
    const now = Date.now();
    if (now - lastTypingSentRef.current < 1800) return;
    lastTypingSentRef.current = now;
    if (mode === "dm" && activeDmPeer?.netId) {
      const nonce = String(now);
      void makeDmTargetHint(nonce, activeDmPeer.fingerprint).then((targetHint) => {
        netRef.current?.sendJsonToPeer(activeDmPeer.netId, { kind: "cc_typing", scope: "dm", nonce, targetHint });
      });
    } else if (mode === "server") {
      netRef.current?.broadcastJson({
        kind: "cc_typing",
        scope: "channel",
        roomCode: activeServer?.roomCode || "MAIN",
        channelId: activeChannel?.id || "general",
      });
    }
  }, [mode, activeDmPeer, activeServer, activeChannel]);

  // Server & channel management
  function handleSelectServer(srvId) {
    const target = servers.find((s) => s.id === srvId);
    if (!target) return;
    setMode("server");
    setActiveServerId(srvId);
    const firstText = target.channels.find((c) => c.type === "text")?.id || "general";
    setActiveChannelId(firstText);
    setMobileDrawerOpen(false);
    if (netRef.current && target.roomCode !== netState.room) {
      setOnlineByFp({});
      netIdToFpRef.current.clear();
      if (netState.transportKind === "tabs") netRef.current.joinTabs(target.roomCode);
      else if (netState.transportKind === "mesh") netRef.current.joinMesh(target.roomCode);
      else netRef.current.joinRelay(target.roomCode);
    }
  }

  function handleCreateServer({ name, roomCode }) {
    const existing = servers.find((s) => s.roomCode === roomCode);
    if (existing) {
      handleSelectServer(existing.id);
      showToast(`Switched to existing room ${roomCode}`);
      return;
    }
    const newSrv = {
      id: `srv_${Date.now().toString(36)}`,
      name,
      roomCode,
      iconText: name.slice(0, 2).toUpperCase(),
      accent: randomAvatarColor(),
      channels: [
        { id: "general", name: "general", type: "text", topic: `PGP-encrypted lobby for Room ${roomCode}` },
        { id: "gifs", name: "gifs", type: "text", topic: "Encrypted GIFs and reactions" },
        { id: "voice-main", name: "Voice Room", type: "voice", topic: "Direct WebRTC Voice (optional)" },
      ],
    };
    setServers((prev) => [...prev, newSrv]);
    setMode("server");
    setActiveServerId(newSrv.id);
    setActiveChannelId("general");
    setOnlineByFp({});
    netIdToFpRef.current.clear();
    if (netState.transportKind === "tabs") netRef.current?.joinTabs(roomCode);
    else if (netState.transportKind === "mesh") netRef.current?.joinMesh(roomCode);
    else netRef.current?.joinRelay(roomCode);
    showToast(`Joined Room ${roomCode} (IP Hidden)`);
  }

  function handleCreateChannel({ name, topic }) {
    const id = name;
    setServers((prev) =>
      prev.map((srv) => {
        if (srv.id !== activeServer?.id) return srv;
        if (srv.channels.some((c) => c.id === id)) return srv;
        return {
          ...srv,
          channels: [...srv.channels, { id, name, type: "text", topic: topic || `Encrypted #${name} channel` }],
        };
      })
    );
    setActiveChannelId(id);
    setTimeout(() => void announceIdentity(), 60);
    showToast(`Created #${name} & synced to P2P room`);
  }

  async function handleAddContact({ username, publicKeyArmored }) {
    const parsed = await parsePublicKey(publicKeyArmored);
    const displayName = username || parsed.userId.split("<")[0].trim() || `Peer ${parsed.keyId}`;
    setContacts((prev) => ({
      ...prev,
      [parsed.fingerprint]: {
        fingerprint: parsed.fingerprint,
        username: displayName.slice(0, 32),
        bio: "Manually imported PGP contact",
        avatarColor: prev[parsed.fingerprint]?.avatarColor || randomAvatarColor(),
        publicKeyArmored,
        trusted: true,
        lastSeen: Date.now(),
      },
    }));
    setMode("dm");
    setActiveDmFp(parsed.fingerprint);
    showToast(`Imported & verified PGP key for ${displayName}`);
  }

  function handleToggleTrust(fp) {
    setContacts((prev) => {
      const c = prev[fp];
      if (!c) return prev;
      return { ...prev, [fp]: { ...c, trusted: !c.trusted } };
    });
    setPopoutUser((u) => (u && u.fingerprint === fp ? { ...u, trusted: !u.trusted } : u));
    showToast("Updated PGP key verification status");
  }

  function handleToggleFavoriteGif(gif) {
    setFavoriteGifs((prev) => {
      const exists = prev.some((g) => g.url === gif.url);
      if (exists) return prev.filter((g) => g.url !== gif.url);
      return [{ id: gif.id || gif.url, title: gif.title || "GIF", url: gif.url }, ...prev.slice(0, 49)];
    });
  }

  const activeMessages = messagesByKey[activeConvKey] || [];
  const activeTypingUsers = Object.keys(typingByKey[activeConvKey] || {});
  const voicePeers = onlinePeers.filter((p) => p.voiceChannelId && p.voiceChannelId === netState.voice?.voiceChannelId);
  const activeVoiceChannel = (activeServer?.channels || []).find(
    (c) => c.type === "voice" && c.id === netState.voice?.voiceChannelId
  );

  async function handleJoinVoice(vcId) {
    if (netState.transportKind === "relay") {
      setPendingVoiceChannelId(vcId);
      return;
    }
    await netRef.current?.voice.joinVoiceChannel(vcId);
    void announceIdentity();
    showToast("Joined P2P Voice & Video Stage");
  }

  async function handleConfirmVoiceOptIn() {
    const vcId = pendingVoiceChannelId;
    setPendingVoiceChannelId(null);
    if (!vcId || !netRef.current) return;
    returnToRelayOnLeaveRef.current = true;
    setOnlineByFp({});
    netIdToFpRef.current.clear();
    netRef.current.joinMesh(activeServer?.roomCode || "MAIN");
    await netRef.current.voice.joinVoiceChannel(vcId);
    void announceIdentity();
    showToast("Switched to Direct WebRTC & joined Voice/Video Stage");
  }

  async function handleLeaveVoice() {
    await netRef.current?.voice.leaveVoiceChannel();
    if (returnToRelayOnLeaveRef.current && netRef.current) {
      returnToRelayOnLeaveRef.current = false;
      setOnlineByFp({});
      netIdToFpRef.current.clear();
      netRef.current.joinRelay(activeServer?.roomCode || "MAIN");
      showToast("Disconnected media & returned to IP-Hidden Privacy Relay");
      return;
    }
    void announceIdentity();
    showToast("Disconnected from Voice & Video Stage");
  }

  async function handleToggleCamera() {
    if (!netRef.current) return;
    await netRef.current.voice.toggleCamera();
    void announceIdentity();
  }

  async function handleToggleScreen() {
    if (!netRef.current) return;
    await netRef.current.voice.toggleScreenShare();
    void announceIdentity();
  }

  const inMediaStage = !!netState.voice?.inVoiceChannel;

  return (
    <div className={`cc-shell${mobileDrawerOpen ? " drawer-open" : ""}`}>
      <div className="cc-mobile-backdrop" onClick={() => setMobileDrawerOpen(false)} />

      {/* 1. Leftmost 72px Discord Server Rail */}
      <ServerRail
        mode={mode}
        servers={servers}
        activeServerId={activeServer?.id}
        unreadDms={unreadDms}
        dmContacts={dmContacts}
        netState={netState}
        onSelectHome={() => {
          setMode("dm");
          if (!activeDmFp && dmContacts[0]) setActiveDmFp(dmContacts[0].fingerprint);
        }}
        onSelectDmPeer={(fp) => {
          setMode("dm");
          setActiveDmFp(fp);
          setUnreadDms((prev) => ({ ...prev, [fp]: 0 }));
          setMobileDrawerOpen(false);
        }}
        onSelectServer={handleSelectServer}
        onOpenCreateServer={() => setCreateModal("server")}
        onOpenNetwork={() => setNetworkOpen(true)}
      />

      {/* 2. 240px Channels / DMs Sidebar + Voice Bar + User Area */}
      <ChannelSidebar
        mode={mode}
        activeServer={activeServer}
        activeChannelId={activeChannel?.id}
        activeDmFp={activeDmFp}
        dmContacts={dmContacts}
        unreadChannels={unreadChannels}
        unreadDms={unreadDms}
        identity={identity}
        profile={profile}
        netState={netState}
        voicePeers={voicePeers}
        onSelectChannel={(cid) => {
          setMode("server");
          setActiveChannelId(cid);
          setUnreadChannels((prev) => ({ ...prev, [`${activeServer?.id}:${cid}`]: 0 }));
          setMobileDrawerOpen(false);
        }}
        onSelectDm={(fp) => {
          setMode("dm");
          setActiveDmFp(fp);
          setUnreadDms((prev) => ({ ...prev, [fp]: 0 }));
          setMobileDrawerOpen(false);
        }}
        onOpenCreateChannel={() => setCreateModal("channel")}
        onOpenAddContact={() => setCreateModal("contact")}
        onOpenNetwork={() => setNetworkOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
        onJoinVoice={handleJoinVoice}
        onLeaveVoice={handleLeaveVoice}
        onToggleMic={() => netRef.current?.voice.toggleMic()}
        onToggleDeafen={() => netRef.current?.voice.toggleDeafen()}
        onToggleCamera={handleToggleCamera}
        onToggleScreen={handleToggleScreen}
        onCopyRoomCode={() => {
          const code = activeServer?.roomCode || "MAIN";
          navigator.clipboard?.writeText(code);
          showToast(`Copied Room Code: ${code}`);
        }}
      />

      {/* 3 & 4. Main Stage / Chat Area + Toggleable Right Member List */}
      <div className="cc-body-row" style={{ flex: 1, minWidth: 0 }}>
        {inMediaStage ? (
          <div className={`cc-split-layout${showChatWithStage ? " with-chat" : ""}`}>
            <MediaStage
              channelName={activeVoiceChannel?.name || "Voice & Video"}
              selfMember={selfMember}
              voiceState={netState.voice}
              onlinePeers={onlinePeers}
              showChatSplit={showChatWithStage}
              onToggleChatSplit={() => setShowChatWithStage((v) => !v)}
              onToggleMic={() => netRef.current?.voice.toggleMic()}
              onToggleCamera={handleToggleCamera}
              onToggleScreen={handleToggleScreen}
              onChangeScreenPreset={(presetId) => netRef.current?.voice.setScreenPreset(presetId)}
              onToggleDeafen={() => netRef.current?.voice.toggleDeafen()}
              onDisconnect={handleLeaveVoice}
            />
            {showChatWithStage ? (
              <ChatArea
                mode={mode}
                activeServer={activeServer}
                activeChannel={activeChannel}
                activeDmPeer={activeDmPeer}
                messages={activeMessages}
                selfMember={selfMember}
                onlinePeerCount={onlinePeers.length}
                ipHidden={!!netState.ipHidden}
                transportKind={netState.transportKind}
                typingUsers={activeTypingUsers}
                showMembers={showMembers}
                favoriteGifs={favoriteGifs}
                gifApiConfig={gifApiConfig}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                onToggleMembers={() => setShowMembers((v) => !v)}
                onToggleMobileDrawer={() => setMobileDrawerOpen((v) => !v)}
                onOpenNetwork={() => setNetworkOpen(true)}
                onOpenSettings={() => {
                  setSettingsTab("pgp");
                  setSettingsOpen(true);
                }}
                onOpenGifSettings={() => {
                  setSettingsTab("gifs");
                  setSettingsOpen(true);
                }}
                onSelectUser={(u) => {
                  if (!u) return;
                  const enriched = u.isSelf ? selfMember : dmContacts.find((c) => c.fingerprint === u.fingerprint) || u;
                  setPopoutUser(enriched);
                }}
                onInspectPgp={(m) => setInspectMessage(m)}
                onSendMessage={(text, replyTo) => sendEncryptedContent({ text, replyTo })}
                onSendGif={(gif) => sendEncryptedContent({ gif })}
                onUploadGifFile={handleUploadGifFile}
                onToggleReaction={handleToggleReaction}
                onToggleFavoriteGif={handleToggleFavoriteGif}
                onTyping={handleTyping}
              />
            ) : null}
          </div>
        ) : (
          <ChatArea
            mode={mode}
            activeServer={activeServer}
            activeChannel={activeChannel}
            activeDmPeer={activeDmPeer}
            messages={activeMessages}
            selfMember={selfMember}
            onlinePeerCount={onlinePeers.length}
            ipHidden={!!netState.ipHidden}
            transportKind={netState.transportKind}
            typingUsers={activeTypingUsers}
            showMembers={showMembers}
            favoriteGifs={favoriteGifs}
            gifApiConfig={gifApiConfig}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onToggleMembers={() => setShowMembers((v) => !v)}
            onToggleMobileDrawer={() => setMobileDrawerOpen((v) => !v)}
            onOpenNetwork={() => setNetworkOpen(true)}
            onOpenSettings={() => {
              setSettingsTab("pgp");
              setSettingsOpen(true);
            }}
            onOpenGifSettings={() => {
              setSettingsTab("gifs");
              setSettingsOpen(true);
            }}
            onSelectUser={(u) => {
              if (!u) return;
              const enriched = u.isSelf ? selfMember : dmContacts.find((c) => c.fingerprint === u.fingerprint) || u;
              setPopoutUser(enriched);
            }}
            onInspectPgp={(m) => setInspectMessage(m)}
            onSendMessage={(text, replyTo) => sendEncryptedContent({ text, replyTo })}
            onSendGif={(gif) => sendEncryptedContent({ gif })}
            onUploadGifFile={handleUploadGifFile}
            onToggleReaction={handleToggleReaction}
            onToggleFavoriteGif={handleToggleFavoriteGif}
            onTyping={handleTyping}
          />
        )}

        <MemberList
          visible={showMembers && mode === "server"}
          mobileOpen={showMembers && mode === "server"}
          selfMember={selfMember}
          onlinePeers={onlinePeers}
          offlineContacts={offlineContacts}
          transportKind={netState.transportKind}
          anchorId={netState.anchorId}
          myNetId={netState.myId}
          onClose={() => setShowMembers(false)}
          onSelectUser={(u) => {
            if (typeof window !== "undefined" && window.innerWidth <= 960) {
              setShowMembers(false);
            }
            setPopoutUser(u);
          }}
        />
      </div>

      {/* Native <dialog> Modals */}
      <ModalDialog
        open={!!pendingVoiceChannelId}
        onClose={() => setPendingVoiceChannelId(null)}
        title="Join P2P Voice, Video & Screen Share?"
        icon={<Video size={18} style={{ color: "var(--green-text)" }} />}
        footer={
          <>
            <button type="button" className="cc-btn secondary" onClick={() => setPendingVoiceChannelId(null)}>
              Cancel (Stay IP Hidden)
            </button>
            <button type="button" className="cc-btn success" onClick={handleConfirmVoiceOptIn}>
              Switch to Direct WebRTC &amp; Join
            </button>
          </>
        }
      >
        <div className="cc-alert warn">
          <div style={{ display: "flex", alignItems: "flex-start", gap: 8 }}>
            <ShieldAlert size={18} style={{ flexShrink: 0, marginTop: 1 }} />
            <div>
              <strong>IP Privacy Notice:</strong> You are currently in <strong>Privacy Relay (IP Hidden)</strong> mode.
              Real-time voice, webcam video, and screen sharing require <strong>Direct WebRTC (DTLS-SRTP)</strong>,
              which exchanges peer IP addresses directly between participants in this room.
            </div>
          </div>
        </div>
        <p style={{ fontSize: 13.5, color: "var(--text-secondary)", lineHeight: 1.55, margin: 0 }}>
          If you want your home IP hidden during voice or video calls, enable a <strong>VPN</strong> before joining.
          When you disconnect from the call, CipherCord will automatically return you to{" "}
          <strong>Privacy Relay (IP Hidden)</strong> mode.
        </p>
        <div className="cc-alert info" style={{ marginTop: 2 }}>
          <strong>Media Encoding:</strong> Adaptive P2P codecs (AV1/VP9 on desktop, hardware H.264 on mobile),
          Opus voice with noise-gate DSP, and sharp 1080p@15fps or smooth 720p@30fps screen sharing — zero media servers.
        </div>
      </ModalDialog>

      <PgpInspectorModal
        message={inspectMessage}
        onClose={() => setInspectMessage(null)}
        onToast={showToast}
      />

      <UserPopoutModal
        user={popoutUser}
        onClose={() => setPopoutUser(null)}
        onStartDm={(fp) => {
          setMode("dm");
          setActiveDmFp(fp);
          setUnreadDms((prev) => ({ ...prev, [fp]: 0 }));
        }}
        onToggleTrust={handleToggleTrust}
        onToast={showToast}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        profile={profile}
        identity={identity}
        gifApiConfig={gifApiConfig}
        onUpdateProfile={(next) => {
          setProfile(next);
          setTimeout(() => void announceIdentity(), 50);
        }}
        onRegenerateKey={async (algo) => {
          const fresh = await generatePgpIdentity({ username: profile.username, algorithm: algo });
          setPassphrase("");
          setIdentity(fresh);
          setTimeout(() => void announceIdentity(), 50);
        }}
        onImportPrivateKey={async (privArmor, pass) => {
          const imported = await importPgpKeypair({ privateKeyArmored: privArmor, passphrase: pass });
          setPassphrase(pass || "");
          setIdentity(imported);
          if (imported.nameFromKey) {
            setProfile((p) => ({ ...p, username: imported.nameFromKey.slice(0, 32) }));
          }
          setTimeout(() => void announceIdentity(), 50);
        }}
        onUpdateGifApi={(cfg) => setGifApiConfig(cfg)}
        onToast={showToast}
      />

      <NetworkModal
        open={networkOpen}
        onClose={() => setNetworkOpen(false)}
        netState={netState}
        onJoinRelay={(room) => {
          returnToRelayOnLeaveRef.current = false;
          void netRef.current?.voice.leaveVoiceChannel();
          setOnlineByFp({});
          netIdToFpRef.current.clear();
          netRef.current?.joinRelay(room || activeServer?.roomCode || "MAIN");
        }}
        onJoinMesh={(room) => {
          returnToRelayOnLeaveRef.current = false;
          setOnlineByFp({});
          netIdToFpRef.current.clear();
          netRef.current?.joinMesh(room || activeServer?.roomCode || "MAIN");
        }}
        onJoinTabs={(room) => {
          returnToRelayOnLeaveRef.current = false;
          void netRef.current?.voice.leaveVoiceChannel();
          setOnlineByFp({});
          netIdToFpRef.current.clear();
          netRef.current?.joinTabs(room || activeServer?.roomCode || "MAIN");
        }}
        onCreateRtcInvite={() => netRef.current?.rtcCreateInvite()}
        onAcceptRtcReply={(ans) => netRef.current?.rtcAcceptReply(ans)}
        onMakeRtcReply={(off) => netRef.current?.rtcMakeReply(off)}
        onToast={showToast}
      />

      <CreateRoomModal
        modalType={createModal}
        onClose={() => setCreateModal(null)}
        onCreateServer={handleCreateServer}
        onCreateChannel={handleCreateChannel}
        onAddContact={handleAddContact}
      />

      {toast ? (
        <div className="cc-toast" role="status" aria-live="polite">
          {toast}
        </div>
      ) : null}
    </div>
  );
}
