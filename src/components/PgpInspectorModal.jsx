import { ShieldCheck, ShieldAlert, Copy, FileKey2 } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";
import { formatFingerprint, extractPgpPacketSummary } from "../crypto/pgp.js";

export default function PgpInspectorModal({ message, onClose, onToast }) {
  const summary = message ? extractPgpPacketSummary(message.pgpArmor) : null;

  return (
    <ModalDialog
      open={!!message}
      onClose={onClose}
      wide
      title="OpenPGP Wire Packet Inspector"
      icon={<FileKey2 size={20} style={{ color: "var(--green-text)" }} />}
      footer={
        <>
          {message?.pgpArmor ? (
            <button
              type="button"
              className="cc-btn secondary"
              onClick={() => {
                navigator.clipboard?.writeText(message.pgpArmor);
                onToast?.("Copied raw PGP armored ciphertext");
              }}
            >
              <Copy size={14} />
              Copy Armored PGP Message
            </button>
          ) : null}
          <button type="button" className="cc-btn primary" onClick={onClose}>
            Done
          </button>
        </>
      }
    >
      {message ? (
        <>
          <div className={`cc-alert ${message.verified ? "ok" : "warn"}`}>
            <div className="cc-row">
              {message.verified ? <ShieldCheck size={18} /> : <ShieldAlert size={18} />}
              <strong>
                {message.verified
                  ? "Cryptographic Signature Verified — Authentic Sender & Untampered Payload"
                  : "Encrypted with OpenPGP (Sender signature not verified yet)"}
              </strong>
            </div>
          </div>

          <div className="cc-card" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 10 }}>
            <div>
              <div className="cc-label">Sender</div>
              <div style={{ fontWeight: 600, marginTop: 2 }}>{message.authorName}</div>
            </div>
            <div>
              <div className="cc-label">Encrypted Recipients</div>
              <div style={{ fontWeight: 600, marginTop: 2 }}>
                {message.recipientCount || 1} PGP Public Key{(message.recipientCount || 1) === 1 ? "" : "s"}
              </div>
            </div>
            <div>
              <div className="cc-label">Wire Payload Size</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 13, marginTop: 2 }}>
                {summary ? `${summary.bytes.toLocaleString()} bytes` : "—"}
              </div>
            </div>
            <div>
              <div className="cc-label">Signer Fingerprint</div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 11.5, marginTop: 2, color: "var(--green-text)" }}>
                {formatFingerprint(message.authorFp).slice(0, 24)}...
              </div>
            </div>
          </div>

          <div className="cc-field">
            <span className="cc-label">Actual Armored OpenPGP Ciphertext Transmitted Over WebRTC</span>
            <pre className="cc-code-pre cc-scroll">{message.pgpArmor}</pre>
          </div>
        </>
      ) : null}
    </ModalDialog>
  );
}
