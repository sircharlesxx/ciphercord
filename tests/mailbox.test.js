import { describe, it, expect } from "vitest";
import {
  deriveMailboxKeys,
  createMailboxEvent,
  verifyNostrEvent,
  MAILBOX_EVENT_KIND,
  MAILBOX_MAX_CONTENT_BYTES,
} from "../src/net/nostrMailbox.js";

describe("Zero-Server Nostr Async Encrypted Mailbox", () => {
  it("derives deterministic, domain-separated 64-hex Nostr mailbox pubkeys for DMs and Rooms", async () => {
    const dmA1 = await deriveMailboxKeys("dm", "AABBCCDD11223344");
    const dmA2 = await deriveMailboxKeys("dm", "aabbccdd11223344");
    const roomSame = await deriveMailboxKeys("room", "AABBCCDD11223344");
    const roomMain = await deriveMailboxKeys("room", "main");

    expect(dmA1.pubKeyHex).toMatch(/^[0-9a-f]{64}$/);
    expect(dmA1.pubKeyHex).toBe(dmA2.pubKeyHex);
    expect(dmA1.pubKeyHex).not.toBe(roomSame.pubKeyHex);
    expect(roomMain.pubKeyHex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("signs valid NIP-59 kind 1059 envelopes with fresh ephemeral keys and NIP-40 expiration", async () => {
    const box = await deriveMailboxKeys("dm", "DEADBEEF00112233");
    const pkt = { kind: "cc_dm_msg", msgId: "m_1", pgpArmor: "-----BEGIN PGP MESSAGE-----\nabc\n-----END PGP MESSAGE-----" };

    const e1 = await createMailboxEvent({ mailboxPubKeyHex: box.pubKeyHex, packet: pkt, nowSec: 1750000000 });
    const e2 = await createMailboxEvent({ mailboxPubKeyHex: box.pubKeyHex, packet: pkt, nowSec: 1750000000 });

    expect(e1.kind).toBe(MAILBOX_EVENT_KIND);
    // Ephemeral one-time signing keys must differ across envelopes so relays cannot correlate sender
    expect(e1.pubkey).not.toBe(e2.pubkey);
    expect(e1.tags.find((t) => t[0] === "p")?.[1]).toBe(box.pubKeyHex);
    expect(Number(e1.tags.find((t) => t[0] === "expiration")?.[1])).toBeGreaterThan(1750000000);

    expect(await verifyNostrEvent(e1)).toBe(true);
    expect(await verifyNostrEvent(e2)).toBe(true);

    // Tampering with content must fail Schnorr signature / id verification
    expect(await verifyNostrEvent({ ...e1, content: e1.content + " " })).toBe(false);
  });

  it("skips oversized payloads beyond public relay limits cleanly", async () => {
    const box = await deriveMailboxKeys("room", "MAIN");
    const huge = { kind: "cc_chan_msg", pgpArmor: "A".repeat(MAILBOX_MAX_CONTENT_BYTES + 100) };
    const evt = await createMailboxEvent({ mailboxPubKeyHex: box.pubKeyHex, packet: huge });
    expect(evt).toBeNull();
  });
});
