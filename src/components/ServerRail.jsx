import { MessageSquareLock, Plus, Radio, WifiOff } from "lucide-react";
import { getInitials } from "../utils/storage.js";

export default function ServerRail({
  mode,
  servers,
  activeServerId,
  unreadDms,
  dmContacts,
  netState,
  onSelectHome,
  onSelectDmPeer,
  onSelectServer,
  onOpenCreateServer,
  onOpenNetwork,
}) {
  const totalUnreadDms = Object.values(unreadDms || {}).reduce((a, b) => a + b, 0);
  const unreadDmPeers = Object.entries(unreadDms || {})
    .filter(([, count]) => count > 0)
    .map(([fp, count]) => ({ fp, count, peer: dmContacts.find((c) => c.fingerprint === fp) }))
    .filter((x) => !!x.peer);

  const isMeshUp = netState.connected && (netState.transportKind !== "mesh" || netState.trackersUp > 0 || netState.peers.length > 0);

  return (
    <nav className="cc-rail cc-scroll" aria-label="Servers and Direct Messages">
      {/* Direct Messages Home */}
      <div className={`cc-rail-item${mode === "dm" ? " active" : ""}${totalUnreadDms > 0 ? " unread" : ""}`}>
        <span className="cc-rail-pill" />
        <button
          id="rail-dm-home"
          type="button"
          className="cc-guild-btn"
          title="Direct Messages (E2EE)"
          aria-label="Direct Messages"
          onClick={onSelectHome}
        >
          <MessageSquareLock size={23} />
        </button>
        {totalUnreadDms > 0 ? <span className="cc-rail-badge">{totalUnreadDms > 9 ? "9+" : totalUnreadDms}</span> : null}
      </div>

      {/* Unread DM peer quick-jump pills (just like Discord) */}
      {unreadDmPeers.map(({ fp, count, peer }) => (
        <div key={fp} className="cc-rail-item unread">
          <span className="cc-rail-pill" />
          <button
            type="button"
            className="cc-guild-btn"
            style={{ background: peer.avatarColor }}
            title={`DM from ${peer.username}`}
            onClick={() => onSelectDmPeer(fp)}
          >
            {getInitials(peer.username)}
          </button>
          <span className="cc-rail-badge">{count > 9 ? "9+" : count}</span>
        </div>
      ))}

      <div className="cc-rail-sep" />

      {/* P2P Mesh Servers / Rooms */}
      {servers.map((srv) => {
        const isActive = mode === "server" && srv.id === activeServerId;
        return (
          <div key={srv.id} className={`cc-rail-item${isActive ? " active" : ""}`}>
            <span className="cc-rail-pill" />
            <button
              id={`rail-server-${srv.id}`}
              type="button"
              className="cc-guild-btn"
              style={isActive ? { background: srv.accent || "var(--brand)" } : undefined}
              title={`${srv.name} (Room: ${srv.roomCode})`}
              onClick={() => onSelectServer(srv.id)}
            >
              {srv.iconText || getInitials(srv.name)}
            </button>
          </div>
        );
      })}

      {/* Add / Join P2P Room */}
      <div className="cc-rail-item">
        <span className="cc-rail-pill" />
        <button
          id="rail-add-server"
          type="button"
          className="cc-guild-btn action"
          title="Create or Join a P2P Room"
          aria-label="Create or join P2P room"
          onClick={onOpenCreateServer}
        >
          <Plus size={22} />
        </button>
      </div>

      <div className="cc-rail-spacer" />

      {/* Live P2P Transport Status Button */}
      <div className="cc-rail-item">
        <button
          id="rail-network-btn"
          type="button"
          className={`cc-guild-btn ${isMeshUp ? "net-ok" : "net-warn"}`}
          title={`P2P Transport: ${netState.transportKind.toUpperCase()} — ${netState.status}`}
          aria-label="Open P2P Network Settings"
          onClick={onOpenNetwork}
        >
          {netState.connected ? <Radio size={21} /> : <WifiOff size={21} />}
        </button>
      </div>
    </nav>
  );
}
