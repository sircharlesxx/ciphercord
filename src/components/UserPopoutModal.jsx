import { useState } from "react";
import { ShieldCheck, ShieldAlert, MessageSquareLock, Copy, KeyRound } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";
import { getInitials } from "../utils/storage.js";
import { formatFingerprint } from "../crypto/pgp.js";

export default function UserPopoutModal({ user, onClose, onStartDm, onToggleTrust, onToast }) {
  const [showPubKey, setShowPubKey] = useState(false);

  return (
    <ModalDialog
      open={!!user}
      onClose={() => {
        setShowPubKey(false);
        onClose();
      }}
      title={user?.username || "User Profile"}
      icon={<KeyRound size={18} style={{ color: "var(--brand)" }} />}
      footer={
        user && !user.isSelf ? (
          <>
            <button
              type="button"
              className={`cc-btn ${user.trusted ? "secondary" : "success"}`}
              onClick={() => onToggleTrust(user.fingerprint)}
            >
              {user.trusted ? <ShieldAlert size={15} /> : <ShieldCheck size={15} />}
              {user.trusted ? "Revoke Verification" : "Mark PGP Key Verified"}
            </button>
            <button
              type="button"
              className="cc-btn primary"
              onClick={() => {
                onStartDm(user.fingerprint);
                onClose();
              }}
            >
              <MessageSquareLock size={15} />
              Encrypted DM
            </button>
          </>
        ) : (
          <button type="button" className="cc-btn primary" onClick={onClose}>
            Close
          </button>
        )
      }
    >
      {user ? (
        <>
          <div className="cc-profile-banner" style={{ background: user.avatarColor || "#5865f2" }} />
          <div className="cc-profile-avatar-wrap">
            <span className="cc-avatar xl" style={{ background: user.avatarColor || "#5865f2" }}>
              {getInitials(user.username)}
            </span>
          </div>

          <div className="cc-row-between">
            <div>
              <div style={{ fontSize: 20, fontWeight: 700, color: "var(--text-primary)" }}>{user.username}</div>
              <div style={{ fontSize: 12.5, color: "var(--text-muted)" }}>
                {user.isSelf
                  ? "Your Local PGP Identity"
                  : user.online
                  ? user.bridged
                    ? "Online via 1-hop P2P Bridge"
                    : user.rttMs >= 0
                    ? `Online Direct WebRTC (${user.rttMs}ms)`
                    : "Online over P2P"
                  : "Offline Saved Contact"}
              </div>
            </div>
            <span className={`cc-e2ee-pill${user.trusted || user.isSelf ? "" : " solo"}`} style={{ cursor: "default" }}>
              {user.trusted || user.isSelf ? <ShieldCheck size={13} /> : <KeyRound size={13} />}
              {user.isSelf ? "Own Key" : user.trusted ? "Fingerprint Verified" : "TOFU (Unverified)"}
            </span>
          </div>

          {user.bio ? <p style={{ margin: 0, fontSize: 13.5, color: "var(--text-normal)" }}>{user.bio}</p> : null}

          <div className="cc-field">
            <div className="cc-row-between">
              <span className="cc-label">PGP / GPG Key Fingerprint</span>
              <button
                type="button"
                className="cc-btn ghost"
                style={{ padding: "2px 8px", fontSize: 12 }}
                onClick={() => {
                  navigator.clipboard?.writeText(user.fingerprint || "");
                  onToast?.("Copied PGP fingerprint");
                }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>
            <div className="cc-fingerprint-box">{formatFingerprint(user.fingerprint)}</div>
          </div>

          {user.publicKeyArmored ? (
            <div className="cc-field">
              <div className="cc-row-between">
                <span className="cc-label">Armored PGP Public Key</span>
                <div className="cc-row" style={{ gap: 6 }}>
                  <button
                    type="button"
                    className="cc-btn ghost"
                    style={{ padding: "2px 8px", fontSize: 12 }}
                    onClick={() => setShowPubKey((s) => !s)}
                  >
                    {showPubKey ? "Hide Key" : "Inspect .asc"}
                  </button>
                  <button
                    type="button"
                    className="cc-btn ghost"
                    style={{ padding: "2px 8px", fontSize: 12 }}
                    onClick={() => {
                      navigator.clipboard?.writeText(user.publicKeyArmored);
                      onToast?.("Copied PGP Public Key (.asc)");
                    }}
                  >
                    <Copy size={12} /> Copy Key
                  </button>
                </div>
              </div>
              {showPubKey ? <pre className="cc-code-pre cc-scroll">{user.publicKeyArmored}</pre> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </ModalDialog>
  );
}
