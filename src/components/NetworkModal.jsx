import { useState } from "react";
import { Radio, Copy, RefreshCw, Waypoints, Smartphone, Globe, Layers, Link2 } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";

export default function NetworkModal({
  open,
  onClose,
  netState,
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

  const kind = netState.transportKind || "mesh";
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

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      wide
      title="P2P Mesh Netcode & Transport"
      icon={<Radio size={20} style={{ color: "var(--green-text)" }} />}
      footer={
        <button type="button" className="cc-btn primary" onClick={onClose}>
          Close
        </button>
      }
    >
      <div className="cc-alert ok">
        <strong>Zero-Server Distributed WebRTC Mesh:</strong> Direct WebRTC DataChannels paired via 3 public
        WebTorrent WSS trackers + EMQX MQTT-over-WSS fallback, RTT anchor election, 1-hop NAT bridging, and Android 5G
        cellular hardening.
      </div>

      {/* Transport Switcher */}
      <div className="cc-row">
        <button
          id="net-mode-mesh"
          type="button"
          className={`cc-btn ${kind === "mesh" ? "primary" : "secondary"}`}
          onClick={() => onJoinMesh(roomInput)}
        >
          <Globe size={15} />
          Distributed P2P Mesh
        </button>
        <button
          id="net-mode-tabs"
          type="button"
          className={`cc-btn ${kind === "tabs" ? "primary" : "secondary"}`}
          onClick={() => onJoinTabs(roomInput)}
        >
          <Layers size={15} />
          Browser Tabs (Local Test)
        </button>
        <button
          id="net-mode-rtc"
          type="button"
          className={`cc-btn ${kind === "rtc" ? "primary" : "secondary"}`}
          onClick={() => setRtcMsg("Use Host or Guest below to exchange compressed WebRTC SDP codes.")}
        >
          <Link2 size={15} />
          Manual Invite Code
        </button>
      </div>

      {/* Room Switcher */}
      <div className="cc-card">
        <div className="cc-row">
          <div style={{ flex: 1, minWidth: 160 }}>
            <div className="cc-label" style={{ marginBottom: 4 }}>P2P Room Code (max 12 alphanumeric)</div>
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
            onClick={() => (kind === "tabs" ? onJoinTabs(roomInput) : onJoinMesh(roomInput))}
          >
            <RefreshCw size={14} />
            Join Room
          </button>
        </div>
        <div style={{ marginTop: 8, fontSize: 12, color: "var(--text-muted)" }}>
          Status: <strong style={{ color: "var(--text-primary)" }}>{netState.status}</strong> • Shard #{(netState.shard || 0) + 1} •{" "}
          Peers: <strong>{netState.peers.length}</strong> • Avg RTT:{" "}
          <strong>{netState.avgRttMs >= 0 ? `${netState.avgRttMs}ms` : "—"}</strong>
        </div>
      </div>

      {/* Live Mesh Telemetry */}
      <div className="cc-card" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 10 }}>
        <div>
          <div className="cc-label">Signaling Relays</div>
          <div style={{ fontWeight: 700, marginTop: 2 }}>
            {netState.trackersUp} / {netState.signalTarget || 4} Up
          </div>
        </div>
        <div>
          <div className="cc-label">5G Cellular-Safe Profile</div>
          <div style={{ fontWeight: 600, marginTop: 2, display: "flex", alignItems: "center", gap: 4 }}>
            <Smartphone size={13} />
            {metrics.cellularSafe ? "Active (Gentle)" : "Desktop Full"}
          </div>
        </div>
        <div>
          <div className="cc-label">Mesh Role</div>
          <div style={{ fontWeight: 600, marginTop: 2, display: "flex", alignItems: "center", gap: 4 }}>
            <Waypoints size={13} />
            {netState.isAnchor ? "Shard Anchor" : "Peer Node"}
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
          <div className="cc-label" style={{ marginBottom: 6 }}>Signaling Relay Status</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {metrics.relays.map((r) => (
              <div key={r.url} className="cc-row-between" style={{ fontSize: 12, fontFamily: "var(--font-mono)" }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                  {r.isMqtt ? "[MQTT] " : "[WT] "}
                  {r.url}
                </span>
                <span style={{ color: r.ready ? "var(--green-text)" : r.connected ? "var(--yellow)" : "var(--text-faint)" }}>
                  {r.ready ? "READY" : r.connected ? "CONNECTING" : "STANDBY"}
                </span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Manual WebRTC Invite / Reply Section */}
      <div className="cc-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div className="cc-row-between">
          <strong style={{ fontSize: 14 }}>Manual WebRTC Invite Codes (Firewall Bypass)</strong>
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
