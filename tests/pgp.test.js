import { describe, it, expect } from "vitest";
import {
  generatePgpIdentity,
  importPgpKeypair,
  signIdentityProof,
  verifyIdentityProof,
  encryptAndSignPayload,
  decryptAndVerifyPayload,
  formatFingerprint,
  shortKeyId,
} from "../src/crypto/pgp.js";

describe("OpenPGP E2EE Engine", () => {
  it("generates standards-compliant ECC Curve25519 keypairs and supports re-import", async () => {
    const alice = await generatePgpIdentity({ username: "Alice", algorithm: "ecc" });
    expect(alice.publicKeyArmored).toContain("-----BEGIN PGP PUBLIC KEY BLOCK-----");
    expect(alice.privateKeyArmored).toContain("-----BEGIN PGP PRIVATE KEY BLOCK-----");
    expect(alice.fingerprint.length).toBeGreaterThanOrEqual(40);
    expect(shortKeyId(alice.fingerprint)).toMatch(/^0x[0-9A-F]{8}$/);
    expect(formatFingerprint(alice.fingerprint)).toContain(" ");

    const reimported = await importPgpKeypair({ privateKeyArmored: alice.privateKeyArmored });
    expect(reimported.fingerprint).toBe(alice.fingerprint);
  });

  it("verifies signed identity proofs and rejects tampered usernames", async () => {
    const alice = await generatePgpIdentity({ username: "Alice" });
    const challenge = `CIPHERCORD-ID|${alice.fingerprint}|Alice|1700000000000`;
    const sig = await signIdentityProof({
      challengeText: challenge,
      privateKeyArmored: alice.privateKeyArmored,
    });

    const ok = await verifyIdentityProof({
      challengeText: challenge,
      signatureArmored: sig,
      publicKeyArmored: alice.publicKeyArmored,
    });
    expect(ok).toBe(true);

    const forged = await verifyIdentityProof({
      challengeText: `CIPHERCORD-ID|${alice.fingerprint}|EvilAlice|1700000000000`,
      signatureArmored: sig,
      publicKeyArmored: alice.publicKeyArmored,
    });
    expect(forged).toBe(false);
  });

  it("encrypts multi-recipient channel messages and blocks outsiders (Eve)", async () => {
    const [alice, bob, carol, eve] = await Promise.all([
      generatePgpIdentity({ username: "Alice" }),
      generatePgpIdentity({ username: "Bob" }),
      generatePgpIdentity({ username: "Carol" }),
      generatePgpIdentity({ username: "Eve" }),
    ]);

    const payloadObj = {
      scope: "channel",
      channelId: "encrypted-ops",
      text: "Hello **channel** with a GIF!",
      gif: { url: "/gifs/locked-in.gif", title: "E2EE Locked", isDataUrl: false },
    };

    const { armoredCiphertext, recipientCount } = await encryptAndSignPayload({
      payloadObj,
      recipientPublicKeysArmored: [bob.publicKeyArmored, carol.publicKeyArmored],
      myPublicKeyArmored: alice.publicKeyArmored,
      myPrivateKeyArmored: alice.privateKeyArmored,
    });

    expect(armoredCiphertext).toContain("-----BEGIN PGP MESSAGE-----");
    expect(armoredCiphertext).not.toContain("Hello **channel**");
    expect(recipientCount).toBe(3);

    // Bob and Carol both decrypt and verify Alice's signature
    for (const recipient of [bob, carol]) {
      const dec = await decryptAndVerifyPayload({
        armoredCiphertext,
        myPrivateKeyArmored: recipient.privateKeyArmored,
        senderPublicKeyArmored: alice.publicKeyArmored,
      });
      expect(dec.verified).toBe(true);
      expect(dec.payload.text).toBe(payloadObj.text);
      expect(dec.payload.gif.url).toBe("/gifs/locked-in.gif");
    }

    // Eve cannot decrypt
    await expect(
      decryptAndVerifyPayload({
        armoredCiphertext,
        myPrivateKeyArmored: eve.privateKeyArmored,
        senderPublicKeyArmored: alice.publicKeyArmored,
      })
    ).rejects.toThrow();
  });

  it("encrypts 1-to-1 DMs strictly for the target peer", async () => {
    const [alice, bob, carol] = await Promise.all([
      generatePgpIdentity({ username: "Alice" }),
      generatePgpIdentity({ username: "Bob" }),
      generatePgpIdentity({ username: "Carol" }),
    ]);

    const dmPayload = { scope: "dm", text: "Top secret DM only for Bob" };
    const { armoredCiphertext, recipientCount } = await encryptAndSignPayload({
      payloadObj: dmPayload,
      recipientPublicKeysArmored: [bob.publicKeyArmored],
      myPublicKeyArmored: alice.publicKeyArmored,
      myPrivateKeyArmored: alice.privateKeyArmored,
    });
    expect(recipientCount).toBe(2);

    const bobDec = await decryptAndVerifyPayload({
      armoredCiphertext,
      myPrivateKeyArmored: bob.privateKeyArmored,
      senderPublicKeyArmored: alice.publicKeyArmored,
    });
    expect(bobDec.verified).toBe(true);
    expect(bobDec.payload.text).toBe(dmPayload.text);

    // Carol (even if acting as a 1-hop mesh bridge!) cannot decrypt Bob's DM
    await expect(
      decryptAndVerifyPayload({
        armoredCiphertext,
        myPrivateKeyArmored: carol.privateKeyArmored,
        senderPublicKeyArmored: alice.publicKeyArmored,
      })
    ).rejects.toThrow();
  });
});
