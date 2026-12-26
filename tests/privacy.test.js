import { describe, it, expect } from "vitest";
import { hashRoomTopic, makeDmTargetHint, classifyMediaUrl } from "../src/utils/mediaPrivacy.js";

describe("IP-Hiding Relay & Media Privacy Protections", () => {
  it("hashes room names into opaque SHA-256 topics that never leak plaintext room codes", async () => {
    const t1 = await hashRoomTopic("SECRETROOM");
    const t2 = await hashRoomTopic("secretroom");
    const t3 = await hashRoomTopic("MAIN");
    expect(t1).toMatch(/^ccr1\/[0-9a-f]{32}$/);
    expect(t1).toBe(t2);
    expect(t1).not.toBe(t3);
    expect(t1.toLowerCase()).not.toContain("secret");
  });

  it("derives salted unlinkable DM target hints per message ID", async () => {
    const fp = "5CB4C59A2F7309172F8F11223344556677889900";
    const h1 = await makeDmTargetHint("msg_1", fp);
    const h2 = await makeDmTargetHint("msg_2", fp);
    const h1Again = await makeDmTargetHint("msg_1", fp);
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
    expect(h1).toBe(h1Again);
    expect(h1).not.toBe(h2); // Unlinkable across messages
  });

  it("auto-loads inline E2EE media and trusted GIF CDNs, but blocks unknown IP-grabber hosts", () => {
    expect(classifyMediaUrl("data:image/gif;base64,R0lGODlhAQAB").safeAutoLoad).toBe(true);
    expect(classifyMediaUrl("https://static.klipy.com/ii/abc.gif").safeAutoLoad).toBe(true);
    expect(classifyMediaUrl("https://media.giphy.com/media/123/giphy.gif").safeAutoLoad).toBe(true);

    const grabber = classifyMediaUrl("https://evil-ip-logger.example.net/funny.gif");
    expect(grabber.safeAutoLoad).toBe(false);
    expect(grabber.host).toBe("evil-ip-logger.example.net");
  });
});
