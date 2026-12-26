import { describe, it, expect } from "vitest";
import {
  mqttConnectPkt,
  mqttSubscribePkt,
  mqttPublishPkt,
  mqttDecodePackets,
} from "../src/net/mqtt.js";
import {
  makeRoomKey,
  makeInfoHash,
  splitChunkFrames,
  parseChunkFrame,
  fromUtf8B64,
} from "../src/net/p2pMesh.js";
import { encodeInviteCode, decodeInviteCode } from "../src/net/inviteCode.js";

describe("Zero-Server P2P Netcode Modules", () => {
  it("encodes and decodes MQTT 3.1.1 publish packets without external dependencies", () => {
    const conn = mqttConnectPkt("cc_123456", 45);
    expect(conn[0]).toBe(0x10);

    const sub = mqttSubscribePkt(11, "ciphercord/v1/dir/MAIN____");
    expect(sub[0]).toBe(0x82);

    const topic = "ciphercord/v1/CC01-MAIN____-S0000";
    const body = JSON.stringify({ action: "announce", peer_id: "-CC01-1234" });
    const pkt = mqttPublishPkt(topic, body);
    const decoded = mqttDecodePackets(pkt.buffer);
    expect(decoded).toHaveLength(1);
    expect(decoded[0].type).toBe(3);
    expect(decoded[0].topic).toBe(topic);
    expect(decoded[0].text).toBe(body);
  });

  it("produces deterministic 20-byte room shard info_hashes up to shard 99", () => {
    expect(makeRoomKey("main")).toBe("MAIN____");
    const h0 = makeInfoHash("MAIN", 0);
    const h3 = makeInfoHash("OPS42", 3);
    const h99 = makeInfoHash("MAIN", 99);
    expect(h0).toHaveLength(20);
    expect(h3).toHaveLength(20);
    expect(h99).toHaveLength(20);
    expect(h0).toBe("CCRD1-MAIN____-S0000");
    expect(h3).toBe("CCRD1-OPS42___-S0300");
    expect(h99).toBe("CCRD1-MAIN____-S9900");
  });

  it("splits and reassembles multi-chunk UTF-8/GIF payloads over CCCS1 frames", () => {
    const largeObj = {
      kind: "cc_chan_msg",
      pgpArmor: "-----BEGIN PGP MESSAGE-----\n" + "A".repeat(26000) + "\n-----END PGP MESSAGE-----",
    };
    const frames = splitChunkFrames(4242, 7, largeObj, 0);
    expect(frames.length).toBeGreaterThan(2);

    const parts = [];
    for (const f of frames) {
      const parsed = parseChunkFrame(f);
      expect(parsed).not.toBeNull();
      expect(parsed.fromId).toBe(4242);
      expect(parsed.seq).toBe(7);
      expect(parsed.bridged).toBe(false);
      parts[parsed.idx] = parsed.chunk;
    }
    const restored = JSON.parse(fromUtf8B64(parts.join("")));
    expect(restored.pgpArmor).toBe(largeObj.pgpArmor);
  });

  it("encodes and decodes manual WebRTC SDP invite codes and rejects swapped types", async () => {
    const fakeSdp = "v=0\r\no=- 12345 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
    const code = await encodeInviteCode("o", fakeSdp);
    expect(code.startsWith("CC1.") || code.startsWith("CC0.")).toBe(true);

    const decoded = await decodeInviteCode(code, "o");
    expect(decoded).toBe(fakeSdp);

    await expect(decodeInviteCode(code, "a")).rejects.toThrow(/invite code/i);
  });
});
