import { useState } from "react";
import { Radio, Copy, RefreshCw, Waypoints, Smartphone, Globe, Layers, Link2, ShieldCheck, ShieldAlert, Inbox } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";

export default function NetworkModal({
  open,
  onClose,
  netState,
  mailboxState,
  onSyncMailbox,
  onJoinRelay,
  onJoinMesh,
  onJoinTabs,
  onCreateRtcInvite,
  onAcceptRtcReply,
  onMakeRtcReply,
  onToast,
}) {
  const [roomInput, setRoomInput] = useState(netState.room || "MAIN");
  const [offerOut, setOfferOut] = useState("");
  const [answerIn, setAnswerIn] = useState("");
  const [offerIn, setOfferIn] = useState("");
  const [answerOut, setAnswerOut] = useState("");
  const [rtcBusy, setRtcBusy] = useState(false);
  const [rtcMsg, setRtcMsg] = useState("");

  const kind = netState.transportKind || "relay";
  const metrics = netState.metrics || {};

  async function handleCreateInvite() {
    setRtcBusy(true);
    setRtcMsg("");
    try {
      const code = await onCreateRtcInvite();
      setOfferOut(code);
      setRtcMsg("Invite code generated! Send it to your peer, then paste their reply below.");
    } catch (e) {
      setRtcMsg(e.message || "Failed to generate invite");
    } finally {
      setRtcBusy(false);
    }
  }

  async function handleAcceptReply() {
    setRtcBusy(true);
    setRtcMsg("");
    try {
      await onAcceptRtcReply(answerIn);
      setAnswerIn("");
      setRtcMsg("Reply accepted — WebRTC DataChannel handshaking...");
    } catch (e) {
      setRtcMsg(e.message || "Invalid reply code");
    } finally {
      setRtcBusy(false);
    }
  }

  async function handleMakeReply() {
    setRtcBusy(true);
    setRtcMsg("");
    try {
      const code = await onMakeRtcReply(offerIn);
      setAnswerOut(code);
      setRtcMsg("Reply code generated! Send this back to the host to finish connecting.");
    } catch (e) {
      setRtcMsg(e.message || "Invalid invite code");
    } finally {
      setRtcBusy(false);
    }
  }

  function joinCurrentKind(room) {
    if (kind === "tabs") onJoinTabs(room);
    else if (kind === "mesh") onJoinMesh(room);
    else onJoinRelay(room);
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      wide
      title="Network Privacy & Zero-Server Transport"
      icon={
        kind === "relay" || kind === "tabs" ? (
          <ShieldCheck size={20} style={{ color: "var(--green-text)" }} />
        ) : (
          <Radio size={20} style={{ color: "var(--yellow)" }} />
        )
      }
      footer={
        <button type="button" className="cc-btn primary" onClick={onClose}>
          Close
        </button>
      }
    >
      {kind === "relay" ? (
        <div className="cc-alert ok">
          <div className="cc-row" style={{ gap: 6, marginBottom: 4 }}>
            <ShieldCheck size={16} />
            <strong>Privacy Relay Active — Peer IPs Hidden (Serverless)</strong>
          </div>
          Zero WebRTC / STUN connections are opened, so <strong>other chat users cannot see your IP address</strong>.
          All messages, DMs, and GIFs are OpenPGP-encrypted before leaving your browser and routed over SHA-256 hashed
          TLS MQTT topics (works in Tor Browser and behind strict firewalls).
        </div>
      ) : kind === "mesh" ? (
        <div className="cc-alert warn">
          <div className="cc-row" style={{ gap: 6, marginBottom: 4 }}>
            <ShieldAlert size={16} />
            <strong>Direct WebRTC Mesh Active — Voice Enabled (Peer IPs Visible)</strong>
          </div>
          Direct browser-to-browser WebRTC enables P2P Voice Chat and lowest latency, but exposes your public IP address
          to peers in the same shard. Use a VPN or switch back to <strong>Privacy Relay</strong> to hide your IP.
        </div>
      ) : (
        <div className="cc-alert">
          <strong>{kind === "tabs" ? "Browser Tabs Mode" : "Manual WebRTC Mode"}:</strong>{" "}
          {kind === "tabs"
            ? "Messages stay strictly inside your browser across tabs (zero network traffic)."
            : "Manual SDP copy/paste pairing for direct WebRTC connections without trackers."}
        </div>
      )}

      {/* Transport Switcher */}
      <div className="cc-row">
        <button
          id="net-mode-relay"
          type="button"
          className={`cc-btn ${kind === "relay" ? "success" : "secondary"}`}
          onClick={() => onJoinRelay(roomInput)}
        >
          <ShieldCheck size={15} />
          Privacy Relay (Hide IP)
        </button>
        <button
          id="net-mode-mesh"
          type="button"
          className={`cc-btn ${kind === "mesh" ? "primary" : "secondary"}`}
          onClick={() => onJoinMesh(roomInput)}
        >
          <Globe size={15} />
          Direct WebRTC (Voice)
        </button>
        <button
          id="net-mode-tabs"
          type="button"
          className={`cc-btn ${kind === "tabs" ? "primary" : "secondary"}`}
          onClick={() => onJoinTabs(roomInput)}
        >
          <Layers size={15} />
          Browser Tabs
        </button>
        <button
          id="net-mode-rtc"
          type="button"
          className={`cc-btn ${kind === "rtc" ? "primary" : "secondary"}`}
          onClick={() => setRtcMsg("Use Host or Guest below to exchange compressed WebRTC SDP codes.")}
        >
          <Link2 size={15} />
          Manual Invite
        </button>
      </div>

      {/* Room Switcher */}
      <div className="cc-card">
        <div className="cc-row">
          <div style={{ flex: 1, minWidth: 160 }}>
            <div className="cc-label" style={{ marginBottom: 4 }}>Room Code (max 12 alphanumeric)</div>
            <input
              type="text"
              maxLength={12}
              className="cc-input"
              style={{ fontFamily: "var(--font-mono)", textTransform: "uppercase" }}
              value={roomInput}
              onChange={(e) => setRoomInput(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            />
          </div>
          <button
            type="button"
            className="cc-btn primary"
            style={{ alignSelf: "flex-end" }}
            onClick={() => joinCurrentKind(roomInput)}
          >
            <RefreshCw size={14} />
            Join Room
          </button>
        </div>
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>
          Status: <strong style={{ color: "var(--text-primary)" }}>{netState.status}</strong> •{" "}
          Peers: <strong>{netState.peers.length}</strong>
          {kind === "mesh" ? (
            <>
              {" "}• Shard #{(netState.shard || 0) + 1} • Avg RTT:{" "}
              <strong>{netState.avgRttMs >= 0 ? `${netState.avgRttMs}ms` : "—"}</strong>
            </>
          ) : null}
        </div>
        {metrics.topicHash ? (
          <div style={{ marginTop: 6, fontSize: 11.5, fontFamily: "var(--font-mono)", color: "var(--green-text)" }}>
            Hashed Relay Topic: {metrics.topicHash}
          </div>
        ) : null}
      </div>

      {/* Live Network Telemetry */}
      <div className="cc-card" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        <div>
          <div className="cc-label">Peer IP Visibility</div>
          <div style={{ fontWeight: 700, marginTop: 2, color: netState.ipHidden ? "var(--green-text)" : "var(--yellow)" }}>
            {netState.ipHidden ? "Hidden (Zero WebRTC)" : "Direct WebRTC"}
          </div>
        </div>
        <div>
          <div className="cc-label">Active Relays</div>
          <div style={{ fontWeight: 700, marginTop: 2 }}>
            {netState.trackersUp} / {netState.signalTarget || 1} Up
          </div>
        </div>
        <div>
          <div className="cc-label">5G Radio Profile</div>
          <div style={{ fontWeight: 600, marginTop: 2, display: "flex", alignItems: "center", gap: 4 }}>
            <Smartphone size={13} />
            {metrics.cellularSafe ? "Gentle (Safe)" : "Desktop Full"}
          </div>
        </div>
        <div>
          <div className="cc-label">Packets (Tx / Rx / Relay)</div>
          <div style={{ fontFamily: "var(--font-mono)", fontSize: 12.5, marginTop: 2 }}>
            {netState.stats?.sent || 0} / {netState.stats?.recv || 0} / {netState.stats?.relayed || 0}
          </div>
        </div>
      </div>

      {metrics.relays && metrics.relays.length > 0 ? (
        <div className="cc-card">
          <div className="cc-label" style={{ marginBottom: 6 }}>Live Transport Relay Status</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {metrics.relays.map((r) => (
              <div key={r.url} className="cc-row-between" style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {r.isMqtt ? "[WSS-MQTT] " : "[WT] "}
                  {r.url}
                </span>
                <span style={{ color: r.ready ? "var(--green-text)" : r.connected ? "var(--yellow)" : "var(--text-faint)" }}>
                  {r.ready ? "ACTIVE" : r.connected ? "CONNECTING" : "FAILOVER STANDBY"}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Zero-Server Async Offline Encrypted Mailbox (Nostr NIP-59 / kind 1059) */}
      {mailboxState?.enabled ? (
        <div className="cc-card">
          <div className="cc-row-between" style={{ marginBottom: 6 }}>
            <div className="cc-row" style={{ gap: 6 }}>
              <Inbox size={15} style={{ color: mailboxState.relaysUp > 0 ? "var(--green-text)" : "var(--yellow)" }} />
              <strong style={{ fontSize: 13 }}>Async Offline Encrypted Mailbox (Nostr)</strong>
            </div>
            <button
              type="button"
              className="cc-btn secondary"
              style={{ padding: "4px 9px", fontSize: 11.5 }}
              onClick={onSyncMailbox}
            >
              <RefreshCw size={12} />
              Sync Now
            </button>
          </div>
          <div style={{ fontSize: 12, color: "var(--text-muted)", lineHeight: 1.5, marginBottom: 8 }}>
            Delivers OpenPGP-encrypted DMs &amp; room messages even when peers are offline (14-day NIP-40 TTL, fresh
            ephemeral signing key per envelope, zero self-hosted servers).
          </div>
          <div className="cc-row" style={{ gap: 14, fontSize: 12, marginBottom: 8 }}>
            <span>
              Relays:{" "}
              <strong style={{ color: mailboxState.relaysUp > 0 ? "var(--green-text)" : "var(--yellow)" }}>
                {mailboxState.relaysUp} / {mailboxState.relaysTotal}
              </strong>
            </span>
            <span>
              Status: <strong>{mailboxState.synced ? "Synced" : "Syncing..."}</strong>
            </span>
            <span>
              Fetched / Stored: <strong>{mailboxState.fetchedCount} / {mailboxState.publishedCount}</strong>
            </span>
          </div>
          {Array.isArray(mailboxState.relays) && mailboxState.relays.length > 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
              {mailboxState.relays.map((r) => (
                <div key={r.url} className="cc-row-between" style={{ fontSize: 11.5, fontFamily: "var(--font-mono)" }}>
                  <span>[NOSTR] {r.url}</span>
                  <span style={{ color: r.open ? "var(--green-text)" : "var(--text-faint)" }}>
                    {r.open ? (r.eose ? "SYNCED" : "CONNECTED") : "CONNECTING"}
                  </span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Manual WebRTC Invite / Reply Section */}
      <div className="cc-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="cc-row-between">
          <strong style={{ fontSize: 14, display: "flex", alignItems: "center", gap: 6 }}>
            <Waypoints size={15} />
            Manual WebRTC Invite Codes (Trackerless Direct)
          </strong>
          <button type="button" className="cc-btn secondary" disabled={rtcBusy} onClick={handleCreateInvite}>
            Create Host Invite
          </button>
        </div>
        {rtcMsg ? <div className="cc-alert">{rtcMsg}</div> : null}

        {offerOut ? (
          <div className="cc-field">
            <div className="cc-row-between">
              <span className="cc-label">1. Send this Invite Code to your peer</span>
              <button
                type="button"
                className="cc-btn ghost"
                style={{ padding: "2px 8px", fontSize: 12 }}
                onClick={() => {
                  navigator.clipboard?.writeText(offerOut);
                  onToast?.("Copied WebRTC invite code");
                }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>
            <textarea className="cc-textarea" readOnly value={offerOut} style={{ minHeight: 56 }} />
          </div>
        ) : null}

        <div className="cc-row" style={{ alignItems: "stretch" }}>
          <div className="cc-field" style={{ flex: 1 }}>
            <span className="cc-label">Host: Paste Guest Reply Code</span>
            <textarea
              className="cc-textarea"
              style={{ minHeight: 54 }}
              placeholder="CC1...."
              value={answerIn}
              onChange={(e) => setAnswerIn(e.target.value)}
            />
            <button type="button" className="cc-btn primary" disabled={rtcBusy || !answerIn.trim()} onClick={handleAcceptReply}>
              Connect to Guest
            </button>
          </div>
          <div className="cc-field" style={{ flex: 1 }}>
            <span className="cc-label">Guest: Paste Host Invite Code</span>
            <textarea
              className="cc-textarea"
              style={{ minHeight: 54 }}
              placeholder="CC1...."
              value={offerIn}
              onChange={(e) => setOfferIn(e.target.value)}
            />
            <button type="button" className="cc-btn success" disabled={rtcBusy || !offerIn.trim()} onClick={handleMakeReply}>
              Generate Reply Code
            </button>
          </div>
        </div>

        {answerOut ? (
          <div className="cc-field">
            <div className="cc-row-between">
              <span className="cc-label">Send this Reply Code back to the Host</span>
              <button
                type="button"
                className="cc-btn ghost"
                style={{ padding: "2px 8px", fontSize: 12 }}
                onClick={() => {
                  navigator.clipboard?.writeText(answerOut);
                  onToast?.("Copied WebRTC reply code");
                }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>
            <textarea className="cc-textarea" readOnly value={answerOut} style={{ minHeight: 56 }} />
          </div>
        ) : null}
      </div>
    </ModalDialog>
  );
}
