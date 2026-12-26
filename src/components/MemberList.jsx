import { ShieldCheck, KeyRound, Crown, Waypoints, X } from "lucide-react";
import { getInitials } from "../utils/storage.js";
import { shortKeyId } from "../crypto/pgp.js";

export default function MemberList({
  visible,
  mobileOpen,
  selfMember,
  onlinePeers,
  offlineContacts,
  transportKind = "relay",
  anchorId,
  myNetId,
  onSelectUser,
  onClose,
}) {
  if (!visible && !mobileOpen) return null;

  return (
    <>
      {mobileOpen ? (
        <div
          className="cc-members-backdrop"
          aria-hidden="true"
          onClick={() => onClose?.()}
        />
      ) : null}
      <aside className={`cc-members cc-scroll${mobileOpen ? " mobile-open" : ""}`} aria-label="Room Members">
        <div className="cc-members-mobile-head">
          <span>Members</span>
          <button
            type="button"
            className="cc-toolbar-btn"
            aria-label="Close member list"
            onClick={() => onClose?.()}
          >
            <X size={16} />
          </button>
        </div>
        <div className="cc-member-group-title">Online — {1 + onlinePeers.length}</div>

      {/* Self */}
      <button type="button" className="cc-member-row" onClick={() => onSelectUser(selfMember)}>
        <span className="cc-avatar md" style={{ background: selfMember.avatarColor }}>
          {getInitials(selfMember.username)}
          <span className="cc-status-dot online" />
        </span>
        <div className="cc-member-info">
          <div className="cc-member-name">
            <span>{selfMember.username}</span>
            <span style={{ fontSize: 10, color: "var(--text-muted)", fontWeight: 500 }}>(you)</span>
            {transportKind === "mesh" && anchorId === myNetId && onlinePeers.length > 0 ? (
              <Crown size={12} style={{ color: "var(--yellow)" }} title="Mesh Anchor" />
            ) : null}
          </div>
          <div className="cc-member-sub">
            <ShieldCheck size={11} style={{ color: "var(--green-text)" }} />
            <span>{shortKeyId(selfMember.fingerprint)}</span>
          </div>
        </div>
      </button>

      {/* Online Peers */}
      {onlinePeers.map((p) => (
        <button key={p.fingerprint} type="button" className="cc-member-row" onClick={() => onSelectUser(p)}>
          <span className="cc-avatar md" style={{ background: p.avatarColor }}>
            {getInitials(p.username)}
            <span className="cc-status-dot online" />
          </span>
          <div className="cc-member-info">
            <div className="cc-member-name">
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>{p.username}</span>
              {p.trusted ? (
                <ShieldCheck size={13} style={{ color: "var(--green-text)", flexShrink: 0 }} title="Trusted PGP Key" />
              ) : (
                <KeyRound size={12} style={{ color: "var(--yellow)", flexShrink: 0 }} title="PGP Key Exchanged (Unverified)" />
              )}
              {transportKind === "mesh" && anchorId === p.netId ? (
                <Crown size={12} style={{ color: "var(--yellow)", flexShrink: 0 }} title="Mesh Anchor" />
              ) : null}
            </div>
            <div className="cc-member-sub">
              {transportKind === "relay" ? (
                <span className="cc-rtt-tag">Relay</span>
              ) : p.bridged ? (
                <span className="cc-rtt-tag" style={{ color: "#c5ceff" }}>
                  <Waypoints size={10} style={{ verticalAlign: "middle", marginRight: 2 }} />
                  1-hop
                </span>
              ) : p.rttMs >= 0 ? (
                <span className="cc-rtt-tag">{p.rttMs}ms</span>
              ) : (
                <span>P2P</span>
              )}
              <span>• {shortKeyId(p.fingerprint)}</span>
            </div>
          </div>
        </button>
      ))}

      {/* Offline Saved PGP Contacts */}
      {offlineContacts.length > 0 ? (
        <>
          <div className="cc-member-group-title">Offline — {offlineContacts.length}</div>
          {offlineContacts.map((c) => (
            <button
              key={c.fingerprint}
              type="button"
              className="cc-member-row"
              style={{ opacity: 0.58 }}
              onClick={() => onSelectUser(c)}
            >
              <span className="cc-avatar md" style={{ background: c.avatarColor }}>
                {getInitials(c.username)}
                <span className="cc-status-dot" />
              </span>
              <div className="cc-member-info">
                <div className="cc-member-name">
                  <span>{c.username}</span>
                  {c.trusted ? <ShieldCheck size={12} style={{ color: "var(--green-text)" }} /> : null}
                </div>
                <div className="cc-member-sub">{shortKeyId(c.fingerprint)}</div>
              </div>
            </button>
          ))}
        </>
      ) : null}
      </aside>
    </>
  );
}
