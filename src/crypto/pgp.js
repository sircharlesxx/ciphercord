/**
 * Real OpenPGP / GPG End-to-End Encryption Engine (OpenPGP.js).
 *
 * - Generates genuine RFC 4880 / RFC 9580 PGP keypairs (ECC Curve25519 or RSA 4096)
 * - Exports & imports standard ASCII-armored `.asc` keys compatible with GnuPG (`gpg`)
 * - Encrypts channel messages for ALL active peer public keys (multi-recipient PGP)
 * - Encrypts Direct Messages strictly for [recipientPublicKey, myPublicKey]
 * - Cryptographically signs every message & identity handshake with the sender's private key
 */

import * as openpgp from "openpgp";

const keyCache = new Map();

export function formatFingerprint(fp) {
  if (!fp) return "";
  const clean = String(fp).toUpperCase().replace(/[^0-9A-F]/g, "");
  return clean.replace(/(.{4})/g, "$1 ").trim();
}

export function shortKeyId(fp) {
  if (!fp) return "0x00000000";
  const clean = String(fp).toUpperCase().replace(/[^0-9A-F]/g, "");
  return "0x" + clean.slice(-8);
}

export async function generatePgpIdentity({ username, algorithm = "ecc", passphrase = "" }) {
  const safeName = String(username || "Anonymous").trim().slice(0, 32) || "Anonymous";
  const slug = safeName.toLowerCase().replace(/[^a-z0-9]/g, "") || "user";
  const opts =
    algorithm === "rsa"
      ? {
          type: "rsa",
          rsaBits: 4096,
          userIDs: [{ name: safeName, email: `${slug}@ciphercord.p2p` }],
          passphrase: passphrase || undefined,
          format: "armored",
        }
      : {
          type: "ecc",
          userIDs: [{ name: safeName, email: `${slug}@ciphercord.p2p` }],
          passphrase: passphrase || undefined,
          format: "armored",
        };

  const { privateKey, publicKey, revocationCertificate } = await openpgp.generateKey(opts);
  const parsedPub = await openpgp.readKey({ armoredKey: publicKey });
  const fingerprint = parsedPub.getFingerprint().toUpperCase();
  const algoInfo = parsedPub.getAlgorithmInfo();

  return {
    publicKeyArmored: publicKey,
    privateKeyArmored: privateKey,
    revocationCertificate,
    fingerprint,
    keyId: shortKeyId(fingerprint),
    algorithm: algoInfo.curve ? `ECC (${algoInfo.curve})` : `${algoInfo.algorithm.toUpperCase()} ${algoInfo.bits || ""}`.trim(),
    createdAt: Date.now(),
    hasPassphrase: !!passphrase,
  };
}

export async function parsePublicKey(publicKeyArmored) {
  if (!publicKeyArmored || typeof publicKeyArmored !== "string") {
    throw new Error("Missing PGP public key armor");
  }
  const cached = keyCache.get(publicKeyArmored);
  if (cached) return cached;

  const key = await openpgp.readKey({ armoredKey: publicKeyArmored });
  const fingerprint = key.getFingerprint().toUpperCase();
  const primaryUser = await key.getPrimaryUser().catch(() => null);
  const userId = primaryUser?.user?.userID?.userID || "";
  const algoInfo = key.getAlgorithmInfo();

  const info = {
    key,
    fingerprint,
    keyId: shortKeyId(fingerprint),
    userId,
    algorithm: algoInfo.curve ? `ECC (${algoInfo.curve})` : `${algoInfo.algorithm.toUpperCase()} ${algoInfo.bits || ""}`.trim(),
  };
  keyCache.set(publicKeyArmored, info);
  return info;
}

export async function importPgpKeypair({ privateKeyArmored, passphrase = "" }) {
  const rawPriv = await openpgp.readPrivateKey({ armoredKey: privateKeyArmored });
  const unlocked = rawPriv.isDecrypted()
    ? rawPriv
    : await openpgp.decryptKey({ privateKey: rawPriv, passphrase });
  const publicKeyArmored = unlocked.toPublic().armor();
  const fingerprint = unlocked.getFingerprint().toUpperCase();
  const primaryUser = await unlocked.getPrimaryUser().catch(() => null);
  const nameFromKey = primaryUser?.user?.userID?.name || "";
  const algoInfo = unlocked.getAlgorithmInfo();

  return {
    publicKeyArmored,
    privateKeyArmored,
    fingerprint,
    keyId: shortKeyId(fingerprint),
    nameFromKey,
    algorithm: algoInfo.curve ? `ECC (${algoInfo.curve})` : `${algoInfo.algorithm.toUpperCase()} ${algoInfo.bits || ""}`.trim(),
    createdAt: Date.now(),
    hasPassphrase: !rawPriv.isDecrypted(),
  };
}

async function getUnlockedPrivateKey(privateKeyArmored, passphrase = "") {
  const raw = await openpgp.readPrivateKey({ armoredKey: privateKeyArmored });
  if (raw.isDecrypted()) return raw;
  return openpgp.decryptKey({ privateKey: raw, passphrase });
}

export async function signIdentityProof({ challengeText, privateKeyArmored, passphrase = "" }) {
  const privateKey = await getUnlockedPrivateKey(privateKeyArmored, passphrase);
  const message = await openpgp.createMessage({ text: challengeText });
  const signature = await openpgp.sign({
    message,
    signingKeys: privateKey,
    detached: true,
    format: "armored",
  });
  return signature;
}

export async function verifyIdentityProof({ challengeText, signatureArmored, publicKeyArmored }) {
  try {
    const { key } = await parsePublicKey(publicKeyArmored);
    const message = await openpgp.createMessage({ text: challengeText });
    const signature = await openpgp.readSignature({ armoredSignature: signatureArmored });
    const result = await openpgp.verify({
      message,
      signature,
      verificationKeys: key,
    });
    const { verified } = result.signatures[0];
    await verified;
    return true;
  } catch (_) {
    return false;
  }
}

export async function encryptAndSignPayload({
  payloadObj,
  recipientPublicKeysArmored = [],
  myPublicKeyArmored,
  myPrivateKeyArmored,
  passphrase = "",
}) {
  const uniqueArmors = new Set();
  if (myPublicKeyArmored) uniqueArmors.add(myPublicKeyArmored);
  for (const armor of recipientPublicKeysArmored) {
    if (armor && typeof armor === "string") uniqueArmors.add(armor);
  }

  const encryptionKeys = [];
  const recipientFingerprints = [];
  for (const armor of uniqueArmors) {
    try {
      const parsed = await parsePublicKey(armor);
      encryptionKeys.push(parsed.key);
      recipientFingerprints.push(parsed.fingerprint);
    } catch (_) {
      // Skip malformed external key without crashing message send
    }
  }
  if (encryptionKeys.length === 0) {
    throw new Error("No valid PGP encryption keys available");
  }

  const privateKey = await getUnlockedPrivateKey(myPrivateKeyArmored, passphrase);
  const plaintext = JSON.stringify(payloadObj);
  const message = await openpgp.createMessage({ text: plaintext });

  const armoredCiphertext = await openpgp.encrypt({
    message,
    encryptionKeys,
    signingKeys: privateKey,
    format: "armored",
  });

  return {
    armoredCiphertext,
    recipientCount: encryptionKeys.length,
    recipientFingerprints,
  };
}

export async function decryptAndVerifyPayload({
  armoredCiphertext,
  myPrivateKeyArmored,
  passphrase = "",
  senderPublicKeyArmored = null,
}) {
  const privateKey = await getUnlockedPrivateKey(myPrivateKeyArmored, passphrase);
  const message = await openpgp.readMessage({ armoredMessage: armoredCiphertext });

  let verificationKeys;
  if (senderPublicKeyArmored) {
    try {
      const parsed = await parsePublicKey(senderPublicKeyArmored);
      verificationKeys = [parsed.key];
    } catch (_) {}
  }

  const { data, signatures } = await openpgp.decrypt({
    message,
    decryptionKeys: privateKey,
    verificationKeys,
  });

  let verified = false;
  let signerKeyId = "";
  if (signatures && signatures.length > 0) {
    signerKeyId = signatures[0].keyID ? signatures[0].keyID.toHex().toUpperCase() : "";
    if (verificationKeys) {
      try {
        await signatures[0].verified;
        verified = true;
      } catch (_) {
        verified = false;
      }
    }
  }

  const payload = JSON.parse(data);
  return {
    payload,
    verified,
    signerKeyId,
  };
}

export function extractPgpPacketSummary(armoredCiphertext) {
  if (!armoredCiphertext || typeof armoredCiphertext !== "string") return null;
  const lines = armoredCiphertext.trim().split("\n");
  return {
    bytes: new TextEncoder().encode(armoredCiphertext).length,
    lines: lines.length,
    header: lines[0] || "",
  };
}
