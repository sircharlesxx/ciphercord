import { useState } from "react";
import { Hash, PlusCircle, KeyRound } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";

export default function CreateRoomModal({
  modalType, // "server" | "channel" | "contact" | null
  onClose,
  onCreateServer,
  onCreateChannel,
  onAddContact,
}) {
  const [serverName, setServerName] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [channelName, setChannelName] = useState("");
  const [channelTopic, setChannelTopic] = useState("");
  const [contactName, setContactName] = useState("");
  const [contactKey, setContactKey] = useState("");
  const [err, setErr] = useState("");

  function resetAndClose() {
    setErr("");
    setServerName("");
    setRoomCode("");
    setChannelName("");
    setChannelTopic("");
    setContactName("");
    setContactKey("");
    onClose();
  }

  function handleServerSubmit(e) {
    e.preventDefault();
    const code = roomCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 12);
    const name = serverName.trim().slice(0, 32) || (code ? `Room ${code}` : "");
    if (!code) {
      setErr("Enter an alphanumeric P2P Room Code (e.g., OPS42 or SQUAD).");
      return;
    }
    onCreateServer({ name, roomCode: code });
    resetAndClose();
  }

  function handleChannelSubmit(e) {
    e.preventDefault();
    const slug = channelName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28);
    if (!slug) {
      setErr("Enter a valid channel name (e.g., secret-plans).");
      return;
    }
    onCreateChannel({ name: slug, topic: channelTopic.trim().slice(0, 120) });
    resetAndClose();
  }

  async function handleContactSubmit(e) {
    e.preventDefault();
    setErr("");
    try {
      await onAddContact({ username: contactName.trim(), publicKeyArmored: contactKey.trim() });
      resetAndClose();
    } catch (ex) {
      setErr(ex.message || "Invalid PGP public key block.");
    }
  }

  const title =
    modalType === "server"
      ? "Create or Join P2P Server Room"
      : modalType === "channel"
      ? "Create Encrypted Text Channel"
      : "Add Peer by PGP Public Key";

  const icon =
    modalType === "server" ? (
      <PlusCircle size={19} style={{ color: "var(--green-text)" }} />
    ) : modalType === "channel" ? (
      <Hash size={19} style={{ color: "var(--brand)" }} />
    ) : (
      <KeyRound size={19} style={{ color: "var(--green-text)" }} />
    );

  return (
    <ModalDialog open={!!modalType} onClose={resetAndClose} title={title} icon={icon}>
      {err ? <div className="cc-alert err">{err}</div> : null}

      {modalType === "server" ? (
        <form onSubmit={handleServerSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="cc-alert">
            Anyone who joins the same <strong>Room Code</strong> connects automatically into your zero-server WebRTC
            mesh and exchanges OpenPGP public keys.
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="new-server-name">Server Display Name</label>
            <input
              id="new-server-name"
              type="text"
              className="cc-input"
              placeholder="e.g., Night Owls HQ"
              value={serverName}
              onChange={(e) => setServerName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="new-room-code">P2P Room Code (Shared Secret Handle)</label>
            <input
              id="new-room-code"
              type="text"
              maxLength={12}
              className="cc-input"
              style={{ fontFamily: "var(--font-mono)", textTransform: "uppercase" }}
              placeholder="e.g., OWLS2026"
              value={roomCode}
              onChange={(e) => setRoomCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
            />
          </div>
          <div className="cc-row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="cc-btn ghost" onClick={resetAndClose}>Cancel</button>
            <button type="submit" className="cc-btn primary">Create &amp; Connect</button>
          </div>
        </form>
      ) : null}

      {modalType === "channel" ? (
        <form onSubmit={handleChannelSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="cc-field">
            <label className="cc-label" htmlFor="new-chan-name">Channel Name</label>
            <input
              id="new-chan-name"
              type="text"
              className="cc-input"
              placeholder="e.g., key-signing-party"
              value={channelName}
              onChange={(e) => setChannelName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="new-chan-topic">Topic (Optional)</label>
            <input
              id="new-chan-topic"
              type="text"
              className="cc-input"
              placeholder="What is this encrypted channel for?"
              value={channelTopic}
              onChange={(e) => setChannelTopic(e.target.value)}
            />
          </div>
          <div className="cc-row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="cc-btn ghost" onClick={resetAndClose}>Cancel</button>
            <button type="submit" className="cc-btn primary">Create Channel</button>
          </div>
        </form>
      ) : null}

      {modalType === "contact" ? (
        <form onSubmit={handleContactSubmit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="cc-alert">
            Paste a friend&apos;s ASCII-armored OpenPGP Public Key to save them as a verified DM contact.
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="contact-name">Nickname (Optional — reads from PGP UID if blank)</label>
            <input
              id="contact-name"
              type="text"
              className="cc-input"
              placeholder="e.g., Alice"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              autoFocus
            />
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="contact-pubkey">PGP Public Key Block (.asc)</label>
            <textarea
              id="contact-pubkey"
              className="cc-textarea"
              placeholder="-----BEGIN PGP PUBLIC KEY BLOCK-----&#10;..."
              value={contactKey}
              onChange={(e) => setContactKey(e.target.value)}
            />
          </div>
          <div className="cc-row" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="cc-btn ghost" onClick={resetAndClose}>Cancel</button>
            <button type="submit" className="cc-btn primary" disabled={!contactKey.trim()}>Import &amp; Start DM</button>
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}
