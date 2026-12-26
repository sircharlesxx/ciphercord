import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Hash,
  Volume2,
  Plus,
  Mic,
  MicOff,
  Headphones,
  HeadphoneOff,
  Settings,
  PhoneOff,
  ShieldCheck,
  KeyRound,
  Signal,
  Copy,
  UserPlus,
} from "lucide-react";
import { getInitials } from "../utils/storage.js";
import { shortKeyId } from "../crypto/pgp.js";

export default function ChannelSidebar({
  mode,
  activeServer,
  activeChannelId,
  activeDmFp,
  dmContacts,
  unreadChannels,
  unreadDms,
  identity,
  profile,
  netState,
  voicePeers,
  onSelectChannel,
  onSelectDm,
  onOpenCreateChannel,
  onOpenAddContact,
  onOpenNetwork,
  onOpenSettings,
  onJoinVoice,
  onLeaveVoice,
  onToggleMic,
  onToggleDeafen,
  onToggleCamera,
  onToggleScreen,
  onCopyRoomCode,
}) {
  const [textCollapsed, setTextCollapsed] = useState(false);
  const [voiceCollapsed, setVoiceCollapsed] = useState(false);

  const textChannels = (activeServer?.channels || []).filter((c) => c.type === "text");
  const voiceChannels = (activeServer?.channels || []).filter((c) => c.type === "voice");
  const voiceState = netState.voice || {};

  return (
    <aside className="cc-sidebar" aria-label={mode === "dm" ? "Direct Messages" : "Server Channels"}>
      {/* Header */}
      <div className="cc-sidebar-header">
        {mode === "dm" ? (
          <button
            type="button"
            className="cc-dm-search-btn"
            onClick={onOpenAddContact}
          >
            <span>Add peer or PGP key...</span>
            <UserPlus size={14} />
          </button>
        ) : (
          <>
            <button
              type="button"
              className="cc-server-title-btn"
              onClick={onOpenNetwork}
              title="Open P2P Mesh & Invite Panel"
            >
              <span className="cc-server-name">{activeServer?.name || "CipherCord"}</span>
              <span className="cc-room-pill">{activeServer?.roomCode || "MAIN"}</span>
            </button>
            <button
              type="button"
              className="cc-icon-btn-xs"
              title="Copy P2P Room Code"
              aria-label="Copy room code"
              onClick={onCopyRoomCode}
            >
              <Copy size={14} />
            </button>
          </>
        )}
      </div>

      {/* Main list: Channels or DMs */}
      <div className="cc-sidebar-list cc-scroll">
        {mode === "server" ? (
          <>
            {/* Text Channels */}
            <div className="cc-cat-row">
              <button
                type="button"
                className="cc-cat-toggle"
                onClick={() => setTextCollapsed((v) => !v)}
              >
                {textCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span>Text Channels</span>
              </button>
              <button
                id="btn-add-channel"
                type="button"
                className="cc-icon-btn-xs"
                title="Create Encrypted Channel"
                aria-label="Create channel"
                onClick={onOpenCreateChannel}
              >
                <Plus size={14} />
              </button>
            </div>
            {!textCollapsed &&
              textChannels.map((ch) => {
                const isActive = ch.id === activeChannelId;
                const unread = unreadChannels?.[`${activeServer.id}:${ch.id}`] || 0;
                return (
                  <button
                    key={ch.id}
                    id={`chan-${ch.id}`}
                    type="button"
                    className={`cc-chan-btn${isActive ? " active" : ""}${unread > 0 ? " unread" : ""}`}
                    onClick={() => onSelectChannel(ch.id)}
                  >
                    <Hash size={17} style={{ flexShrink: 0, opacity: 0.8 }} />
                    <span className="cc-chan-name">{ch.name}</span>
                    {unread > 0 && !isActive ? (
                      <span className="cc-chan-badge">{unread > 9 ? "9+" : unread}</span>
                    ) : null}
                  </button>
                );
              })}

            {/* Voice Channels */}
            <div className="cc-cat-row">
              <button
                type="button"
                className="cc-cat-toggle"
                onClick={() => setVoiceCollapsed((v) => !v)}
              >
                {voiceCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
                <span>Voice Channels (P2P)</span>
              </button>
            </div>
            {!voiceCollapsed &&
              voiceChannels.map((ch) => {
                const joined = voiceState.inVoiceChannel && voiceState.voiceChannelId === ch.id;
                return (
                  <div key={ch.id}>
                    <button
                      type="button"
                      className={`cc-chan-btn${joined ? " active" : ""}`}
                      onClick={() => (joined ? onLeaveVoice() : onJoinVoice(ch.id))}
                    >
                      <Volume2 size={17} style={{ flexShrink: 0, color: joined ? "var(--green-text)" : undefined }} />
                      <span className="cc-chan-name">{ch.name}</span>
                    </button>
                    {joined ? (
                      <div className="cc-voice-member-list">
                        <div className="cc-voice-member">
                          <span className="cc-avatar sm" style={{ background: profile.avatarColor }}>
                            {getInitials(profile.username)}
                          </span>
                          <span>{profile.username}</span>
                          {!voiceState.micOn ? <MicOff size={12} style={{ color: "var(--red)" }} /> : null}
                        </div>
                        {(voicePeers || []).map((vp) => (
                          <div key={vp.fingerprint} className="cc-voice-member">
                            <span className="cc-avatar sm" style={{ background: vp.avatarColor }}>
                              {getInitials(vp.username)}
                            </span>
                            <span>{vp.username}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              })}
          </>
        ) : (
          <>
            <div className="cc-cat-row">
              <span>Direct Messages (E2EE)</span>
              <button
                type="button"
                className="cc-icon-btn-xs"
                title="Import Peer PGP Key"
                aria-label="Add contact"
                onClick={onOpenAddContact}
              >
                <Plus size={14} />
              </button>
            </div>
            {dmContacts.length === 0 ? (
              <div style={{ padding: "12px 8px", fontSize: 12.5, color: "var(--text-muted)", lineHeight: 1.5 }}>
                No peers discovered yet. Peers in your P2P room automatically exchange PGP public keys here, or click{" "}
                <strong>+</strong> to import a PGP key manually.
              </div>
            ) : (
              dmContacts.map((c) => {
                const isActive = c.fingerprint === activeDmFp;
                const unread = unreadDms?.[c.fingerprint] || 0;
                return (
                  <button
                    key={c.fingerprint}
                    type="button"
                    className={`cc-dm-row${isActive ? " active" : ""}`}
                    onClick={() => onSelectDm(c.fingerprint)}
                  >
                    <span className="cc-avatar md" style={{ background: c.avatarColor }}>
                      {getInitials(c.username)}
                      <span className={`cc-status-dot ${c.online ? "online" : ""}`} />
                    </span>
                    <div className="cc-dm-meta">
                      <span className="cc-dm-name-line">
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {c.username}
                        </span>
                        {c.trusted ? (
                          <ShieldCheck size={13} style={{ color: "var(--green-text)", flexShrink: 0 }} title="Verified PGP Fingerprint" />
                        ) : (
                          <KeyRound size={12} style={{ color: "var(--text-muted)", flexShrink: 0 }} title="PGP Key Exchanged" />
                        )}
                      </span>
                      <span className="cc-dm-sub">
                        {c.online
                          ? c.rttMs >= 0
                            ? `Online • ${c.rttMs}ms P2P`
                            : c.bridged
                            ? "Online • 1-hop bridge"
                            : "Online • P2P"
                          : shortKeyId(c.fingerprint)}
                      </span>
                    </div>
                    {unread > 0 && !isActive ? (
                      <span className="cc-chan-badge">{unread > 9 ? "9+" : unread}</span>
                    ) : null}
                  </button>
                );
              })
            )}
          </>
        )}
      </div>

      {/* Voice / Video Connected Status Bar */}
      {voiceState.inVoiceChannel ? (
        <div className="cc-voice-bar" style={{ flexDirection: "column", alignItems: "stretch", gap: 6 }}>
          <div className="cc-row-between">
            <div className="cc-voice-info">
              <span className="cc-voice-title">
                <Signal size={13} />
                Voice &amp; Video Connected
              </span>
              <span className="cc-voice-sub">
                {voiceState.err
                  ? voiceState.err
                  : `Direct WebRTC ${voiceState.dspActive ? "• DSP Gate" : ""} • ${netState.avgRttMs >= 0 ? `${netState.avgRttMs}ms` : "Mesh"}`}
              </span>
            </div>
            <button
              type="button"
              className="cc-ctrl-btn danger"
              title="Disconnect Voice & Video"
              aria-label="Disconnect voice"
              onClick={onLeaveVoice}
            >
              <PhoneOff size={16} />
            </button>
          </div>
          <div className="cc-row" style={{ gap: 6 }}>
            <button
              type="button"
              className={`cc-btn ${voiceState.camOn ? "primary" : "secondary"}`}
              style={{ flex: 1, padding: "5px 8px", fontSize: 12 }}
              onClick={onToggleCamera}
            >
              {voiceState.camOn ? "Cam On" : "Video"}
            </button>
            <button
              type="button"
              className={`cc-btn ${voiceState.screenOn ? "success" : "secondary"}`}
              style={{ flex: 1, padding: "5px 8px", fontSize: 12 }}
              onClick={onToggleScreen}
            >
              {voiceState.screenOn ? "Sharing" : "Screen"}
            </button>
          </div>
        </div>
      ) : null}

      {/* Bottom User Area Panel */}
      <div className="cc-user-bar">
        <button
          id="btn-user-profile"
          type="button"
          className="cc-user-chip"
          title="Open PGP Identity & User Settings"
          onClick={onOpenSettings}
        >
          <span className="cc-avatar md" style={{ background: profile.avatarColor }}>
            {getInitials(profile.username)}
            <span className="cc-status-dot online" />
          </span>
          <div className="cc-user-names">
            <span className="cc-user-display">{profile.username}</span>
            <span className="cc-user-keytag">
              {identity ? shortKeyId(identity.fingerprint) : "Generating PGP..."}
            </span>
          </div>
        </button>

        <div className="cc-user-controls">
          <button
            type="button"
            className={`cc-ctrl-btn${voiceState.inVoiceChannel && voiceState.micOn ? " active" : !voiceState.micOn && voiceState.inVoiceChannel ? " danger" : ""}`}
            title={voiceState.micOn ? "Mute Mic" : "Unmute Mic"}
            aria-label="Toggle microphone"
            onClick={onToggleMic}
          >
            {voiceState.micOn ? <Mic size={17} /> : <MicOff size={17} />}
          </button>
          <button
            type="button"
            className={`cc-ctrl-btn${voiceState.deafened ? " danger" : ""}`}
            title={voiceState.deafened ? "Undeafen" : "Deafen"}
            aria-label="Toggle deafen"
            onClick={onToggleDeafen}
          >
            {voiceState.deafened ? <HeadphoneOff size={17} /> : <Headphones size={17} />}
          </button>
          <button
            id="btn-user-settings"
            type="button"
            className="cc-ctrl-btn"
            title="User Settings & PGP Keys"
            aria-label="User Settings"
            onClick={onOpenSettings}
          >
            <Settings size={17} />
          </button>
        </div>
      </div>
    </aside>
  );
}
