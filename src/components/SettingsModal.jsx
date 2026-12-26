import { useState, useEffect } from "react";
import { Settings, KeyRound, Download, Upload, RefreshCw, Copy, ShieldCheck, Image } from "lucide-react";
import ModalDialog from "./ModalDialog.jsx";
import { AVATAR_COLORS } from "../utils/storage.js";
import { formatFingerprint } from "../crypto/pgp.js";
import { SITE_DEFAULT_GIF_CONFIG } from "../data/gifCatalog.js";

function downloadText(filename, text) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export default function SettingsModal({
  open,
  initialTab = "pgp",
  onClose,
  profile,
  identity,
  gifApiConfig,
  onUpdateProfile,
  onRegenerateKey,
  onImportPrivateKey,
  onUpdateGifApi,
  onToast,
}) {
  const [tab, setTab] = useState(initialTab);
  const [username, setUsername] = useState(profile.username);
  const [bio, setBio] = useState(profile.bio || "");
  const [avatarColor, setAvatarColor] = useState(profile.avatarColor);
  const [algo, setAlgo] = useState("ecc");
  const [regenBusy, setRegenBusy] = useState(false);
  const [showPrivate, setShowPrivate] = useState(false);
  const [importArmor, setImportArmor] = useState("");
  const [importPass, setImportPass] = useState("");
  const [importErr, setImportErr] = useState("");

  const [gifProvider, setGifProvider] = useState(gifApiConfig?.provider === "giphy" ? "giphy" : "klipy");
  const [gifKey, setGifKey] = useState(gifApiConfig?.apiKey || "");

  useEffect(() => {
    if (open && initialTab) setTab(initialTab);
  }, [open, initialTab]);

  async function handleSaveProfile(e) {
    e.preventDefault();
    const trimmed = username.trim().slice(0, 32);
    if (!trimmed) return;
    onUpdateProfile({ username: trimmed, bio: bio.trim().slice(0, 140), avatarColor });
    onToast?.("Profile updated & broadcast to connected peers");
  }

  async function handleRegenerate() {
    setRegenBusy(true);
    try {
      await onRegenerateKey(algo);
      onToast?.(`Generated fresh ${algo === "rsa" ? "RSA-4096" : "ECC Curve25519"} OpenPGP keypair`);
    } catch (e) {
      onToast?.("Keygen error: " + (e.message || e));
    } finally {
      setRegenBusy(false);
    }
  }

  async function handleImport(e) {
    e.preventDefault();
    setImportErr("");
    try {
      await onImportPrivateKey(importArmor.trim(), importPass);
      setImportArmor("");
      setImportPass("");
      onToast?.("Imported OpenPGP keypair successfully");
    } catch (err) {
      setImportErr(err.message || "Could not parse private key block");
    }
  }

  function handleSaveGif(e) {
    e.preventDefault();
    onUpdateGifApi({ provider: gifProvider, apiKey: gifKey.trim() });
    onToast?.("GIF provider settings saved");
  }

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      wide
      title="User Settings & PGP Key Manager"
      icon={<Settings size={20} style={{ color: "var(--brand)" }} />}
      footer={
        <button type="button" className="cc-btn primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <div className="cc-row" style={{ borderBottom: "1px solid var(--border-subtle)", paddingBottom: 10 }}>
        <button type="button" className={`cc-tab-pill${tab === "pgp" ? " active" : ""}`} onClick={() => setTab("pgp")}>
          <KeyRound size={12} style={{ verticalAlign: "middle", marginRight: 5 }} />
          PGP / GPG Keys
        </button>
        <button type="button" className={`cc-tab-pill${tab === "profile" ? " active" : ""}`} onClick={() => setTab("profile")}>
          My Profile
        </button>
        <button type="button" className={`cc-tab-pill${tab === "gifs" ? " active" : ""}`} onClick={() => setTab("gifs")}>
          <Image size={12} style={{ verticalAlign: "middle", marginRight: 5 }} />
          GIF Search API
        </button>
      </div>

      {tab === "pgp" && identity ? (
        <>
          <div className="cc-alert ok">
            <div className="cc-row-between">
              <div className="cc-row">
                <ShieldCheck size={18} />
                <div>
                  <strong>Active OpenPGP Keypair ({identity.algorithm})</strong>
                  <div style={{ fontSize: 12, opacity: 0.9 }}>
                    Standard RFC 4880/9580 ASCII-armored key — compatible with GnuPG (<code>gpg --import</code>).
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="cc-field">
            <div className="cc-row-between">
              <span className="cc-label">Your PGP Fingerprint (Share out-of-band to verify identity)</span>
              <button
                type="button"
                className="cc-btn ghost"
                style={{ padding: "2px 8px", fontSize: 12 }}
                onClick={() => {
                  navigator.clipboard?.writeText(identity.fingerprint);
                  onToast?.("Copied PGP fingerprint");
                }}
              >
                <Copy size={12} /> Copy
              </button>
            </div>
            <div className="cc-fingerprint-box">{formatFingerprint(identity.fingerprint)}</div>
          </div>

          <div className="cc-field">
            <div className="cc-row-between">
              <span className="cc-label">PGP Public Key (.asc)</span>
              <div className="cc-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="cc-btn secondary"
                  style={{ padding: "4px 10px", fontSize: 12 }}
                  onClick={() => {
                    navigator.clipboard?.writeText(identity.publicKeyArmored);
                    onToast?.("Copied PGP Public Key");
                  }}
                >
                  <Copy size={12} /> Copy Public Key
                </button>
                <button
                  type="button"
                  className="cc-btn secondary"
                  style={{ padding: "4px 10px", fontSize: 12 }}
                  onClick={() => downloadText(`${profile.username}-public.asc`, identity.publicKeyArmored)}
                >
                  <Download size={12} /> Export .asc
                </button>
              </div>
            </div>
            <pre className="cc-code-pre cc-scroll" style={{ maxHeight: 140 }}>
              {identity.publicKeyArmored}
            </pre>
          </div>

          <div className="cc-card">
            <div className="cc-row-between">
              <div>
                <div style={{ fontWeight: 600, fontSize: 14 }}>Private Key Backup</div>
                <div style={{ fontSize: 12, color: "var(--text-muted)" }}>
                  Stored locally in your browser only. Never transmitted over the network.
                </div>
              </div>
              <div className="cc-row" style={{ gap: 6 }}>
                <button
                  type="button"
                  className="cc-btn secondary"
                  style={{ padding: "5px 10px", fontSize: 12 }}
                  onClick={() => setShowPrivate((s) => !s)}
                >
                  {showPrivate ? "Hide Private Key" : "Reveal Private Key"}
                </button>
                <button
                  type="button"
                  className="cc-btn secondary"
                  style={{ padding: "5px 10px", fontSize: 12 }}
                  onClick={() => downloadText(`${profile.username}-private-BACKUP.asc`, identity.privateKeyArmored)}
                >
                  <Download size={12} /> Backup .asc
                </button>
              </div>
            </div>
            {showPrivate ? (
              <pre className="cc-code-pre cc-scroll" style={{ maxHeight: 150, marginTop: 10, color: "#ffd2a6" }}>
                {identity.privateKeyArmored}
              </pre>
            ) : null}
          </div>

          <div className="cc-card">
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Generate New PGP Keypair</div>
            <div className="cc-row">
              <select className="cc-select" style={{ width: "auto", flex: 1 }} value={algo} onChange={(e) => setAlgo(e.target.value)}>
                <option value="ecc">ECC Curve25519 (Ed25519 / X25519 — Fast &amp; Modern, Recommended)</option>
                <option value="rsa">RSA 4096-bit (Classic GnuPG Compatibility, ~2s generation)</option>
              </select>
              <button type="button" className="cc-btn danger" disabled={regenBusy} onClick={handleRegenerate}>
                <RefreshCw size={14} />
                {regenBusy ? "Generating..." : "Regenerate Keypair"}
              </button>
            </div>
          </div>

          <form className="cc-card" onSubmit={handleImport}>
            <div style={{ fontWeight: 600, fontSize: 14, marginBottom: 8 }}>Import Existing GPG / PGP Private Key</div>
            {importErr ? <div className="cc-alert err" style={{ marginBottom: 8 }}>{importErr}</div> : null}
            <div className="cc-field" style={{ marginBottom: 8 }}>
              <textarea
                className="cc-textarea"
                placeholder="-----BEGIN PGP PRIVATE KEY BLOCK-----&#10;..."
                value={importArmor}
                onChange={(e) => setImportArmor(e.target.value)}
              />
            </div>
            <div className="cc-row">
              <input
                type="password"
                className="cc-input"
                style={{ flex: 1 }}
                placeholder="Passphrase (optional, if key is locked)"
                value={importPass}
                onChange={(e) => setImportPass(e.target.value)}
              />
              <button type="submit" className="cc-btn primary" disabled={!importArmor.trim()}>
                <Upload size={14} /> Import Keypair
              </button>
            </div>
          </form>
        </>
      ) : null}

      {tab === "profile" ? (
        <form onSubmit={handleSaveProfile} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="cc-field">
            <label className="cc-label" htmlFor="settings-username">Display Name</label>
            <input
              id="settings-username"
              type="text"
              maxLength={32}
              className="cc-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>

          <div className="cc-field">
            <label className="cc-label" htmlFor="settings-bio">About Me</label>
            <input
              id="settings-bio"
              type="text"
              maxLength={140}
              className="cc-input"
              placeholder="e.g., Verifying fingerprints on WebRTC mesh"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
            />
          </div>

          <div className="cc-field">
            <span className="cc-label">Avatar Color</span>
            <div className="cc-row">
              {AVATAR_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Color ${c}`}
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: "50%",
                    background: c,
                    border: avatarColor === c ? "3px solid #fff" : "2px solid transparent",
                  }}
                  onClick={() => setAvatarColor(c)}
                />
              ))}
            </div>
          </div>

          <div>
            <button type="submit" className="cc-btn primary">Save Profile</button>
          </div>
        </form>
      ) : null}

      {tab === "gifs" ? (
        <form onSubmit={handleSaveGif} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {SITE_DEFAULT_GIF_CONFIG.apiKey ? (
            <div className="cc-alert ok">
              <strong>Live {SITE_DEFAULT_GIF_CONFIG.provider === "giphy" ? "GIPHY" : "KLIPY"} GIFs are active site-wide!</strong>{" "}
              You can browse Trending &amp; Search GIFs immediately, or override with your own personal key below.
            </div>
          ) : (
            <div className="cc-alert">
              Connect a free <strong>KLIPY</strong> key (the official Tenor replacement used by Discord — free at{" "}
              <a href="https://klipy.com/developers" target="_blank" rel="noopener noreferrer" style={{ color: "#9eb2ff" }}>
                klipy.com/developers
              </a>
              ) or a free <strong>GIPHY</strong> beta key (
              <a href="https://developers.giphy.com/" target="_blank" rel="noopener noreferrer" style={{ color: "#9eb2ff" }}>
                developers.giphy.com
              </a>
              ) to unlock live Trending &amp; Search GIFs. Built-in GIFs, pasted URLs, and encrypted local .gif uploads
              always work with zero keys.
            </div>
          )}
          <div className="cc-field">
            <label className="cc-label" htmlFor="gif-provider">Provider</label>
            <select
              id="gif-provider"
              className="cc-select"
              value={gifProvider}
              onChange={(e) => setGifProvider(e.target.value)}
            >
              <option value="klipy">KLIPY API (Recommended — Free Tenor Replacement)</option>
              <option value="giphy">GIPHY API (Free Beta Key)</option>
            </select>
          </div>
          <div className="cc-field">
            <label className="cc-label" htmlFor="gif-apikey">API Key (stored locally in your browser only)</label>
            <input
              id="gif-apikey"
              type="password"
              className="cc-input"
              placeholder={gifProvider === "giphy" ? "Paste GIPHY API key..." : "Paste KLIPY API key..."}
              value={gifKey}
              onChange={(e) => setGifKey(e.target.value)}
            />
          </div>
          <div className="cc-row">
            <button type="submit" className="cc-btn primary">Save GIF Settings</button>
            {gifKey ? (
              <button
                type="button"
                className="cc-btn ghost"
                onClick={() => {
                  setGifKey("");
                  onUpdateGifApi({ provider: gifProvider, apiKey: "" });
                  onToast?.("Cleared personal GIF API key");
                }}
              >
                Clear Key
              </button>
            ) : null}
          </div>
        </form>
      ) : null}
    </ModalDialog>
  );
}
