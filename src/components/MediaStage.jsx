import { useEffect, useRef, useState } from "react";
import {
  Mic,
  MicOff,
  Video,
  VideoOff,
  MonitorUp,
  MonitorOff,
  Headphones,
  HeadphoneOff,
  PhoneOff,
  Pin,
  PinOff,
  MessageSquare,
  ShieldCheck,
  Activity,
  Volume2,
} from "lucide-react";
import { getInitials } from "../utils/storage.js";
import { SCREEN_PRESETS } from "../net/voice.js";

function VideoTile({ tile, pinned, onTogglePin }) {
  const videoRef = useRef(null);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    if (tile.stream && tile.hasVideo) {
      if (el.srcObject !== tile.stream) {
        el.srcObject = tile.stream;
      }
      const p = el.play();
      if (p && p.catch) p.catch(() => {});
    } else {
      el.srcObject = null;
    }
  }, [tile.stream, tile.hasVideo]);

  return (
    <div
      className={`cc-stage-tile${pinned ? " pinned" : ""}${tile.isScreen ? " is-screen" : ""}`}
      onClick={() => onTogglePin(tile.key)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onTogglePin(tile.key);
        }
      }}
      title={pinned ? "Click to unpin" : "Click to spotlight / pin"}
    >
      {tile.hasVideo && tile.stream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={tile.isSelf}
          className={`cc-stage-video${tile.mirror ? " mirror" : ""}${tile.isScreen ? " contain" : ""}`}
        />
      ) : (
        <div className="cc-stage-avatar-placeholder">
          <span className="cc-avatar xl" style={{ background: tile.avatarColor || "#5865f2" }}>
            {getInitials(tile.username)}
          </span>
        </div>
      )}

      {/* Top-right pin / stream badges */}
      <div className="cc-stage-tile-top">
        {tile.isScreen ? <span className="cc-stage-live-pill">LIVE SCREEN</span> : null}
        {tile.hasVideo && !tile.isScreen ? <span className="cc-stage-cam-pill">CAM</span> : null}
        <span className="cc-stage-pin-icon" aria-hidden="true">
          {pinned ? <PinOff size={13} /> : <Pin size={13} />}
        </span>
      </div>

      {/* Bottom-left participant nameplate */}
      <div className="cc-stage-tile-foot">
        <span className="cc-stage-name">
          {tile.username}
          {tile.isSelf ? " (You)" : ""}
        </span>
        {tile.muted ? <MicOff size={13} style={{ color: "var(--red)" }} /> : null}
      </div>
    </div>
  );
}

export default function MediaStage({
  channelName,
  selfMember,
  voiceState,
  onlinePeers,
  showChatSplit,
  onToggleChatSplit,
  onToggleMic,
  onToggleCamera,
  onToggleScreen,
  onChangeScreenPreset,
  onToggleDeafen,
  onDisconnect,
}) {
  const [pinnedKey, setPinnedKey] = useState(null);

  const peerByNetId = new Map((onlinePeers || []).map((p) => [p.netId, p]));
  const remoteVideoByNetId = new Map();
  for (const rv of voiceState.remoteVideos || []) {
    if (rv.peerNetId) remoteVideoByNetId.set(rv.peerNetId, rv);
  }

  // Build participant tiles: self + all peers in this voice/video channel (or sending video)
  const tiles = [
    {
      key: "self",
      isSelf: true,
      username: selfMember.username,
      avatarColor: selfMember.avatarColor,
      stream: voiceState.localVideoStream,
      hasVideo: !!(voiceState.camOn || voiceState.screenOn) && !!voiceState.localVideoStream,
      isScreen: !!voiceState.screenOn,
      mirror: !!voiceState.camOn && !voiceState.screenOn,
      muted: !voiceState.micOn,
    },
  ];

  const addedNetIds = new Set();
  for (const p of onlinePeers || []) {
    const rv = remoteVideoByNetId.get(p.netId);
    const inSameVoice = p.voiceChannelId && p.voiceChannelId === voiceState.voiceChannelId;
    if (!inSameVoice && !(rv && rv.live)) continue;
    addedNetIds.add(p.netId);
    tiles.push({
      key: `peer_${p.fingerprint}`,
      isSelf: false,
      username: p.username,
      avatarColor: p.avatarColor,
      stream: rv?.stream || null,
      hasVideo: !!(rv && rv.live),
      isScreen: !!p.sharingScreen,
      mirror: false,
      muted: false,
    });
  }

  // Fallback for any live remote video stream whose peer hasn't finished identity sync yet
  for (const rv of voiceState.remoteVideos || []) {
    if (!rv.live || (rv.peerNetId && addedNetIds.has(rv.peerNetId))) continue;
    const peer = rv.peerNetId ? peerByNetId.get(rv.peerNetId) : null;
    tiles.push({
      key: `stream_${rv.peerNetId || Math.random()}`,
      isSelf: false,
      username: peer?.username || "Peer",
      avatarColor: peer?.avatarColor || "#5865f2",
      stream: rv.stream,
      hasVideo: true,
      isScreen: !!peer?.sharingScreen,
      mirror: false,
      muted: false,
    });
  }

  const pinnedTile = tiles.find((t) => t.key === pinnedKey) || null;
  const unpinnedTiles = pinnedTile ? tiles.filter((t) => t.key !== pinnedTile.key) : tiles;
  const stats = voiceState.stats || {};

  function togglePin(k) {
    setPinnedKey((cur) => (cur === k ? null : k));
  }

  return (
    <section className="cc-stage" aria-label="Voice and Video Stage">
      {/* Stage Top Bar */}
      <div className="cc-stage-header">
        <div className="cc-row" style={{ gap: 8 }}>
          <Volume2 size={18} style={{ color: "var(--green-text)" }} />
          <strong style={{ fontSize: 15, color: "var(--text-primary)" }}>{channelName || "General Voice"}</strong>
          <span className="cc-e2ee-pill" style={{ cursor: "default" }}>
            <ShieldCheck size={12} />
            DTLS-SRTP P2P
          </span>
          {stats.codec ? (
            <span className="cc-info-chip" style={{ fontFamily: "var(--font-mono)", fontSize: 11 }}>
              <Activity size={12} style={{ color: "var(--green-text)" }} />
              {stats.codec}
              {stats.width ? ` • ${stats.width}×${stats.height}` : ""}
              {stats.fps ? `@${stats.fps}fps` : ""}
              {stats.kbps ? ` • ${stats.kbps} kbps` : ""}
            </span>
          ) : null}
        </div>

        <div className="cc-row" style={{ gap: 8 }}>
          <select
            className="cc-select"
            style={{ width: "auto", padding: "4px 8px", fontSize: 12 }}
            aria-label="Screen share encoding preset"
            title="Screen Share Encoding Preset"
            value={voiceState.screenPreset || "crisp"}
            onChange={(e) => onChangeScreenPreset(e.target.value)}
          >
            {Object.values(SCREEN_PRESETS).map((p) => (
              <option key={p.id} value={p.id}>
                Screen: {p.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            className={`cc-btn ${showChatSplit ? "primary" : "secondary"}`}
            style={{ padding: "5px 10px", fontSize: 12 }}
            onClick={onToggleChatSplit}
          >
            <MessageSquare size={14} />
            {showChatSplit ? "Hide Chat" : "Show Chat"}
          </button>
        </div>
      </div>

      {voiceState.err ? (
        <div className="cc-alert warn" style={{ margin: "8px 16px 0 16px" }}>
          {voiceState.err}
        </div>
      ) : null}

      {/* Video Grid / Spotlight */}
      <div className={`cc-stage-canvas cc-scroll${pinnedTile ? " has-pin" : ""}`}>
        {pinnedTile ? (
          <>
            <div className="cc-stage-spotlight">
              <VideoTile tile={pinnedTile} pinned onTogglePin={togglePin} />
            </div>
            {unpinnedTiles.length > 0 ? (
              <div className="cc-stage-strip cc-scroll">
                {unpinnedTiles.map((tile) => (
                  <VideoTile key={tile.key} tile={tile} pinned={false} onTogglePin={togglePin} />
                ))}
              </div>
            ) : null}
          </>
        ) : (
          <div className={`cc-stage-grid count-${Math.min(4, tiles.length)}`}>
            {tiles.map((tile) => (
              <VideoTile key={tile.key} tile={tile} pinned={false} onTogglePin={togglePin} />
            ))}
          </div>
        )}
      </div>

      {/* Bottom Discord-Style Media Control Dock */}
      <div className="cc-stage-dock">
        <button
          id="stage-btn-mic"
          type="button"
          className={`cc-dock-btn${voiceState.micOn ? "" : " off"}`}
          title={voiceState.micOn ? "Mute Microphone" : "Unmute Microphone"}
          aria-label="Toggle Microphone"
          onClick={onToggleMic}
        >
          {voiceState.micOn ? <Mic size={20} /> : <MicOff size={20} />}
        </button>

        <button
          id="stage-btn-cam"
          type="button"
          className={`cc-dock-btn${voiceState.camOn ? " active" : ""}`}
          title={voiceState.camOn ? "Turn Off Camera" : "Turn On Camera"}
          aria-label="Toggle Camera"
          onClick={onToggleCamera}
        >
          {voiceState.camOn ? <Video size={20} /> : <VideoOff size={20} />}
        </button>

        <button
          id="stage-btn-screen"
          type="button"
          className={`cc-dock-btn${voiceState.screenOn ? " active" : ""}`}
          title={voiceState.screenOn ? "Stop Screen Share" : "Share Screen"}
          aria-label="Toggle Screen Share"
          onClick={() => onToggleScreen()}
        >
          {voiceState.screenOn ? <MonitorOff size={20} /> : <MonitorUp size={20} />}
        </button>

        <button
          id="stage-btn-deafen"
          type="button"
          className={`cc-dock-btn${voiceState.deafened ? " off" : ""}`}
          title={voiceState.deafened ? "Undeafen" : "Deafen"}
          aria-label="Toggle Deafen"
          onClick={onToggleDeafen}
        >
          {voiceState.deafened ? <HeadphoneOff size={20} /> : <Headphones size={20} />}
        </button>

        <button
          id="stage-btn-leave"
          type="button"
          className="cc-dock-btn hangup"
          title="Disconnect Voice & Video"
          aria-label="Disconnect"
          onClick={onDisconnect}
        >
          <PhoneOff size={20} />
        </button>
      </div>
    </section>
  );
}
