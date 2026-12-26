import { useEffect, useRef, useState } from "react";
import {
  Hash,
  AtSign,
  Lock,
  ShieldCheck,
  ShieldAlert,
  Users,
  Radio,
  PlusCircle,
  Smile,
  SendHorizontal,
  Reply,
  FileCode2,
  Star,
  X,
  Menu,
  Upload,
  KeyRound,
  Copy,
} from "lucide-react";
import { getInitials } from "../utils/storage.js";
import { shortKeyId } from "../crypto/pgp.js";
import { renderDiscordMarkdownToHtml, safeSetHtml } from "../utils/sanitize.js";
import { resolveGifSrc } from "../data/gifCatalog.js";
import { classifyMediaUrl } from "../utils/mediaPrivacy.js";
import GifPicker from "./GifPicker.jsx";
import EmojiPicker from "./EmojiPicker.jsx";

function SafeMarkdown({ text }) {
  const ref = useRef(null);
  useEffect(() => {
    let active = true;
    const html = renderDiscordMarkdownToHtml(text);
    if (ref.current && active) {
      void safeSetHtml(ref.current, html);
    }
    return () => {
      active = false;
    };
  }, [text]);
  return <div ref={ref} className="cc-msg-content" />;
}

function formatTime(ts) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDateHeading(ts) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) {
    return `Today at ${formatTime(ts)}`;
  }
  return `${d.toLocaleDateString()} ${formatTime(ts)}`;
}

export default function ChatArea({
  mode,
  activeServer,
  activeChannel,
  activeDmPeer,
  messages,
  selfMember,
  onlinePeerCount,
  ipHidden = true,
  transportKind = "relay",
  typingUsers,
  showMembers,
  favoriteGifs,
  gifApiConfig,
  searchQuery,
  onSearchChange,
  onToggleMembers,
  onToggleMobileDrawer,
  onOpenNetwork,
  onOpenSettings,
  onOpenGifSettings,
  onSelectUser,
  onInspectPgp,
  onSendMessage,
  onSendGif,
  onUploadGifFile,
  onToggleReaction,
  onToggleFavoriteGif,
  onTyping,
}) {
  const [draft, setDraft] = useState("");
  const [replyTo, setReplyTo] = useState(null);
  const [dragging, setDragging] = useState(false);
  const [unlockedUrls, setUnlockedUrls] = useState(() => new Set());
  const feedRef = useRef(null);
  const fileInputRef = useRef(null);
  const inputRef = useRef(null);

  const favUrls = new Set((favoriteGifs || []).map((g) => g.url));

  const filteredMessages = searchQuery.trim()
    ? messages.filter(
        (m) =>
          (m.text || "").toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
          (m.authorName || "").toLowerCase().includes(searchQuery.trim().toLowerCase()) ||
          (m.gif?.title || "").toLowerCase().includes(searchQuery.trim().toLowerCase())
      )
    : messages;

  const scrollFeedToBottom = () => {
    const el = feedRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  };

  useEffect(() => {
    // Use direct container scrollTop (never scrollIntoView) so ancestor flex containers never shift
    const raf = requestAnimationFrame(scrollFeedToBottom);
    return () => cancelAnimationFrame(raf);
  }, [messages.length, activeChannel?.id, activeDmPeer?.fingerprint]);

  useEffect(() => {
    setReplyTo(null);
  }, [activeChannel?.id, activeDmPeer?.fingerprint, mode]);

  async function handleSubmit(e) {
    e?.preventDefault();
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    const replySnapshot = replyTo
      ? { id: replyTo.id, authorName: replyTo.authorName, preview: (replyTo.text || replyTo.gif?.title || "Media").slice(0, 80) }
      : null;
    setReplyTo(null);
    await onSendMessage(text, replySnapshot);
    inputRef.current?.focus();
  }

  function handleKeyDown(e) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  }

  function handleDrop(e) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer?.files?.[0];
    if (file && file.type.startsWith("image/")) {
      void onUploadGifFile(file);
    }
  }

  const headerTitle = mode === "dm" ? activeDmPeer?.username || "Direct Messages" : activeChannel?.name || "general";
  const headerTopic =
    mode === "dm"
      ? activeDmPeer
        ? `1-to-1 OpenPGP E2EE DM • ${shortKeyId(activeDmPeer.fingerprint)}`
        : "Select or add a peer to start an end-to-end encrypted Direct Message"
      : activeChannel?.topic || "End-to-end OpenPGP encrypted P2P channel";

  const recipientLabel =
    mode === "dm"
      ? activeDmPeer
        ? `PGP 1:1 (${activeDmPeer.trusted ? "Verified" : "Key Exchanged"})`
        : "Select a Peer"
      : onlinePeerCount > 0
      ? `PGP E2EE • ${onlinePeerCount + 1} keys`
      : "PGP Ready (Solo)";

  const canSend = mode === "server" || !!activeDmPeer;

  return (
    <section
      className="cc-main"
      onDragOver={(e) => {
        e.preventDefault();
        if (canSend) setDragging(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragging(false);
      }}
      onDrop={handleDrop}
    >
      {dragging ? (
        <div className="cc-drop-overlay">
          <Upload size={36} style={{ color: "var(--brand)" }} />
          <strong style={{ fontSize: 18 }}>Drop GIF or Image to Encrypt &amp; Send via P2P</strong>
          <span style={{ fontSize: 13, color: "var(--text-muted)" }}>
            Encrypted end-to-end with OpenPGP before leaving your browser
          </span>
        </div>
      ) : null}

      {/* Top Discord Channel / DM Header */}
      <header className="cc-chat-header">
        <div className="cc-header-left">
          <button
            type="button"
            className="cc-mobile-menu-btn"
            aria-label="Open channels menu"
            onClick={onToggleMobileDrawer}
          >
            <Menu size={20} />
          </button>
          {mode === "dm" ? (
            <AtSign size={20} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          ) : (
            <Hash size={20} style={{ color: "var(--text-muted)", flexShrink: 0 }} />
          )}
          <h1 className="cc-header-title">{headerTitle}</h1>
          <span className="cc-header-divider" />
          <span className="cc-header-topic">{headerTopic}</span>
        </div>

        <div className="cc-header-right">
          <button
            type="button"
            className={`cc-e2ee-pill${ipHidden ? "" : " solo"}`}
            title={
              ipHidden
                ? "Peer IPs Hidden — Zero WebRTC / STUN (click to view transport)"
                : "Direct WebRTC P2P — Peers can see each other's IP (click to switch to Privacy Relay)"
            }
            onClick={onOpenNetwork}
          >
            {ipHidden ? <ShieldCheck size={12} /> : <ShieldAlert size={12} />}
            <span>{ipHidden ? "IP Hidden" : "Direct P2P"}</span>
          </button>

          <button
            type="button"
            className={`cc-e2ee-pill${mode === "server" && onlinePeerCount === 0 ? " solo" : ""}`}
            title="View PGP Encryption & Identity Settings"
            onClick={mode === "dm" && activeDmPeer ? () => onSelectUser(activeDmPeer) : onOpenSettings}
          >
            <Lock size={12} />
            <span>{recipientLabel}</span>
          </button>

          <input
            type="search"
            className="cc-search-inline"
            placeholder="Search messages"
            aria-label="Search messages"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />

          <button
            type="button"
            className="cc-toolbar-btn"
            title="Network Privacy & Transport"
            aria-label="Network Privacy & Transport"
            onClick={onOpenNetwork}
          >
            <Radio size={18} />
          </button>

          <button
            type="button"
            className={`cc-toolbar-btn${showMembers ? " active" : ""}`}
            title="Toggle Member List"
            aria-label="Toggle Member List"
            onClick={onToggleMembers}
          >
            <Users size={18} />
          </button>
        </div>
      </header>

      {/* Chat Column + Composer */}
      <div className="cc-chat-column">
        <div ref={feedRef} className="cc-feed cc-scroll-chat" role="log" aria-live="polite">
          {/* Welcome Hero */}
          <div className="cc-welcome-hero">
            <div className="cc-welcome-icon">
              {mode === "dm" && activeDmPeer ? (
                <span className="cc-avatar xl" style={{ background: activeDmPeer.avatarColor }}>
                  {getInitials(activeDmPeer.username)}
                </span>
              ) : mode === "dm" ? (
                <KeyRound size={30} />
              ) : (
                <Hash size={32} />
              )}
            </div>
            <h2>
              {mode === "dm"
                ? activeDmPeer
                  ? activeDmPeer.username
                  : "Encrypted Direct Messages"
                : `Welcome to #${activeChannel?.name || "general"}!`}
            </h2>
            <p>
              {mode === "dm"
                ? activeDmPeer
                  ? `This is the beginning of your 1-to-1 OpenPGP encrypted direct message history with ${activeDmPeer.username}. Every text and GIF is encrypted exclusively to both of your PGP keys.`
                  : "Pick an online peer from the left sidebar or click any member to start a 1-to-1 OpenPGP encrypted DM."
                : `This is the start of the #${activeChannel?.name || "general"} channel in ${activeServer?.name || "CipherCord HQ"}. Messages are multi-recipient OpenPGP encrypted and signed before leaving your browser.`}
            </p>
            <div className="cc-welcome-badges">
              <span className="cc-info-chip">
                <ShieldCheck size={14} style={{ color: "var(--green-text)" }} />
                Real OpenPGP.js E2EE + Detached Signatures
              </span>
              <span className="cc-info-chip">
                <Radio size={14} style={{ color: ipHidden ? "var(--green-text)" : "#8ea1ff" }} />
                {transportKind === "relay"
                  ? "Privacy Relay Active — Peer IPs Hidden (Zero WebRTC)"
                  : transportKind === "tabs"
                  ? "Browser Tabs Local Mode (Zero Network)"
                  : "Direct WebRTC Mesh + 1-Hop Bridge"}
              </span>
              {mode === "server" && activeServer ? (
                <span className="cc-info-chip">
                  Room Code: <strong style={{ fontFamily: "var(--font-mono)" }}>{activeServer.roomCode}</strong>
                </span>
              ) : null}
            </div>
          </div>

          {/* Messages */}
          {filteredMessages.map((msg, idx) => {
            if (msg.system) {
              return (
                <div key={msg.id} className="cc-msg-row system">
                  <Lock size={12} style={{ verticalAlign: "middle", marginRight: 6, color: "var(--green-text)" }} />
                  <span>{msg.text}</span>
                </div>
              );
            }

            const prev = filteredMessages[idx - 1];
            const isGroupStart =
              !prev ||
              prev.system ||
              prev.authorFp !== msg.authorFp ||
              msg.timestamp - prev.timestamp > 5 * 60 * 1000 ||
              !!msg.replyTo;

            return (
              <article key={msg.id} className={`cc-msg-row${isGroupStart ? " group-start" : ""}`}>
                {/* Floating Hover Action Bar */}
                <div className="cc-msg-actions" aria-label="Message actions">
                  <button
                    type="button"
                    className="cc-msg-act-btn"
                    title="React 🔥"
                    onClick={() => onToggleReaction(msg.id, "🔥")}
                  >
                    🔥
                  </button>
                  <button
                    type="button"
                    className="cc-msg-act-btn"
                    title="React 👍"
                    onClick={() => onToggleReaction(msg.id, "👍")}
                  >
                    👍
                  </button>
                  <button
                    type="button"
                    className="cc-msg-act-btn"
                    title="Reply"
                    onClick={() => {
                      setReplyTo(msg);
                      inputRef.current?.focus();
                    }}
                  >
                    <Reply size={15} />
                  </button>
                  {msg.pgpArmor ? (
                    <button
                      type="button"
                      className="cc-msg-act-btn"
                      title="Inspect Raw OpenPGP Ciphertext"
                      onClick={() => onInspectPgp(msg)}
                    >
                      <FileCode2 size={15} />
                    </button>
                  ) : null}
                  {msg.text ? (
                    <button
                      type="button"
                      className="cc-msg-act-btn"
                      title="Copy Text"
                      onClick={() => navigator.clipboard?.writeText(msg.text)}
                    >
                      <Copy size={14} />
                    </button>
                  ) : null}
                </div>

                {isGroupStart ? (
                  <button
                    type="button"
                    className="cc-msg-avatar-btn"
                    aria-label={`Inspect ${msg.authorName}`}
                    onClick={() => onSelectUser({
                      username: msg.authorName,
                      avatarColor: msg.authorColor,
                      fingerprint: msg.authorFp,
                      publicKeyArmored: msg.authorPubKey,
                      isSelf: msg.authorFp === selfMember.fingerprint,
                    })}
                  >
                    <span className="cc-avatar lg" style={{ background: msg.authorColor || "#5865f2" }}>
                      {getInitials(msg.authorName)}
                    </span>
                  </button>
                ) : (
                  <span className="cc-msg-hover-time">{formatTime(msg.timestamp)}</span>
                )}

                {msg.replyTo ? (
                  <div className="cc-reply-ref">
                    <Reply size={12} />
                    <strong>{msg.replyTo.authorName}</strong>
                    <span>{msg.replyTo.preview}</span>
                  </div>
                ) : null}

                {isGroupStart ? (
                  <div className="cc-msg-head">
                    <button
                      type="button"
                      className="cc-msg-author"
                      style={{ color: msg.authorColor || "var(--text-primary)" }}
                      onClick={() => onSelectUser({
                        username: msg.authorName,
                        avatarColor: msg.authorColor,
                        fingerprint: msg.authorFp,
                        publicKeyArmored: msg.authorPubKey,
                        isSelf: msg.authorFp === selfMember.fingerprint,
                      })}
                    >
                      {msg.authorName}
                    </button>
                    <span className="cc-msg-time">{formatDateHeading(msg.timestamp)}</span>
                    {msg.pgpArmor ? (
                      <button
                        type="button"
                        className={`cc-pgp-tag${msg.verified ? "" : " unverified"}`}
                        title="Click to inspect real OpenPGP ciphertext & signature"
                        onClick={() => onInspectPgp(msg)}
                      >
                        {msg.verified ? <ShieldCheck size={11} /> : <ShieldAlert size={11} />}
                        <span>{msg.verified ? "PGP Verified" : "PGP Encrypted"}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {msg.text ? <SafeMarkdown text={msg.text} /> : null}

                {msg.gif ? (() => {
                  const gifSrc = resolveGifSrc(msg.gif);
                  const mediaInfo = classifyMediaUrl(gifSrc);
                  const isUnlocked = mediaInfo.safeAutoLoad || unlockedUrls.has(gifSrc);
                  const favNow = favUrls.has(gifSrc);

                  if (!isUnlocked) {
                    return (
                      <div className="cc-card" style={{ marginTop: 6, maxWidth: 360 }}>
                        <div className="cc-row" style={{ marginBottom: 6, color: "var(--yellow)", fontSize: 12.5, fontWeight: 600 }}>
                          <ShieldAlert size={15} />
                          <span>External Media Blocked (IP Protection)</span>
                        </div>
                        <div style={{ fontSize: 12, color: "var(--text-muted)", marginBottom: 8 }}>
                          Auto-loading images from <strong style={{ color: "var(--text-normal)" }}>{mediaInfo.host}</strong>{" "}
                          would reveal your IP address to that host.
                        </div>
                        <button
                          type="button"
                          className="cc-btn secondary"
                          style={{ padding: "5px 10px", fontSize: 12 }}
                          onClick={() =>
                            setUnlockedUrls((prev) => {
                              const next = new Set(prev);
                              next.add(gifSrc);
                              return next;
                            })
                          }
                        >
                          Load Once from {mediaInfo.host}
                        </button>
                      </div>
                    );
                  }

                  return (
                    <div className="cc-gif-card">
                      <img
                        src={gifSrc}
                        alt={msg.gif.title || "GIF"}
                        onLoad={() => {
                          const el = feedRef.current;
                          if (!el) return;
                          if (el.scrollHeight - el.scrollTop - el.clientHeight < 360) {
                            el.scrollTop = el.scrollHeight;
                          }
                        }}
                      />
                      <div className="cc-gif-overlay-bar">
                        <button
                          type="button"
                          className={`cc-gif-pill-btn${favNow ? " fav" : ""}`}
                          title={favNow ? "Unfavorite GIF" : "Save GIF to Favorites"}
                          onClick={() => onToggleFavoriteGif({ id: msg.gif.gifId || gifSrc, title: msg.gif.title || "GIF", url: gifSrc })}
                        >
                          <Star size={12} fill={favNow ? "currentColor" : "none"} />
                          <span>{favNow ? "Saved" : "Fav"}</span>
                        </button>
                      </div>
                      <div className="cc-gif-caption">
                        <span>{msg.gif.title || "GIF"}</span>
                        <span style={{ color: "var(--green-text)", display: "inline-flex", alignItems: "center", gap: 3 }}>
                          <Lock size={10} />
                          {msg.gif.isDataUrl ? "E2EE Upload" : "PGP Payload"}
                        </span>
                      </div>
                    </div>
                  );
                })() : null}

                {msg.reactions && Object.keys(msg.reactions).length > 0 ? (
                  <div className="cc-reactions">
                    {Object.entries(msg.reactions).map(([emoji, users]) => {
                      if (!users || users.length === 0) return null;
                      const mine = users.includes(selfMember.fingerprint);
                      return (
                        <button
                          key={emoji}
                          type="button"
                          className={`cc-reaction-chip${mine ? " mine" : ""}`}
                          onClick={() => onToggleReaction(msg.id, emoji)}
                        >
                          <span>{emoji}</span>
                          <span style={{ fontSize: 12, fontWeight: 600 }}>{users.length}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>

        {/* Bottom Composer */}
        <div className="cc-composer-wrap">
          <div className="cc-typing-bar">
            {typingUsers.length > 0 ? (
              <span>
                <strong>{typingUsers.join(", ")}</strong> {typingUsers.length === 1 ? "is" : "are"} typing...
              </span>
            ) : null}
          </div>

          {replyTo ? (
            <div className="cc-reply-banner">
              <span>
                Replying to <strong>{replyTo.authorName}</strong>
              </span>
              <button type="button" className="cc-icon-btn-xs" aria-label="Cancel reply" onClick={() => setReplyTo(null)}>
                <X size={14} />
              </button>
            </div>
          ) : null}

          <form className={`cc-composer${replyTo ? " has-reply" : ""}`} onSubmit={handleSubmit}>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/gif,image/webp,image/png,image/jpeg"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onUploadGifFile(file);
                e.target.value = "";
              }}
            />
            <button
              type="button"
              className="cc-composer-btn"
              title="Upload & PGP-Encrypt GIF / Image over P2P"
              aria-label="Upload GIF or image"
              disabled={!canSend}
              onClick={() => fileInputRef.current?.click()}
            >
              <PlusCircle size={20} />
            </button>

            <textarea
              id="chat-composer-input"
              ref={inputRef}
              rows={1}
              className="cc-composer-input"
              disabled={!canSend}
              placeholder={
                !canSend
                  ? "Select a peer to message..."
                  : mode === "dm"
                  ? `Message @${activeDmPeer.username}`
                  : `Message #${activeChannel?.name || "general"}`
              }
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                onTyping?.();
              }}
              onKeyDown={handleKeyDown}
            />

            <button
              id="btn-gif-picker"
              type="button"
              className="cc-gif-badge-btn cc-gif-trigger"
              popoverTarget="cc-gif-popover"
              disabled={!canSend}
              title="Open GIF Picker"
            >
              GIF
            </button>

            <button
              id="btn-emoji-picker"
              type="button"
              className="cc-composer-btn cc-emoji-trigger"
              popoverTarget="cc-emoji-popover"
              disabled={!canSend}
              title="Insert Emoji"
              aria-label="Insert Emoji"
            >
              <Smile size={20} />
            </button>

            <button
              id="btn-send-msg"
              type="submit"
              className="cc-send-btn"
              disabled={!canSend || !draft.trim()}
              title="Encrypt with OpenPGP & Send"
              aria-label="Send message"
            >
              <SendHorizontal size={16} />
            </button>
          </form>

          <GifPicker
            popoverId="cc-gif-popover"
            favoriteGifs={favoriteGifs}
            gifApiConfig={gifApiConfig}
            onSelectGif={onSendGif}
            onToggleFavorite={onToggleFavoriteGif}
            onUploadFile={onUploadGifFile}
            onOpenGifSettings={onOpenGifSettings}
          />
          <EmojiPicker
            popoverId="cc-emoji-popover"
            onSelectEmoji={(em) => {
              setDraft((d) => d + em);
              inputRef.current?.focus();
            }}
          />
        </div>
      </div>
    </section>
  );
}
