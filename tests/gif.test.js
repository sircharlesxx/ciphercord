import crypto from "node:crypto";
import { describe, it, expect } from "vitest";
import { parseKlipyResponse, parseGiphyResponse, unpackVector } from "../src/data/gifCatalog.js";

function sha256Concat(...parts) {
  const h = crypto.createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
}

function packTestVector(raw, tag) {
  const plain = Buffer.from(raw, "utf8");
  const salt = crypto.randomBytes(16);
  const tagBytes = Buffer.from(tag, "utf8");
  const b0 = sha256Concat(salt, tagBytes, Buffer.from([0]));
  const b1 = sha256Concat(b0, salt, Buffer.from([1]));
  const b2 = sha256Concat(b1, salt, Buffer.from([2]));
  const b3 = sha256Concat(b2, salt, Buffer.from([3]));
  const stream = Buffer.concat([b0, b1, b2]);
  const n = plain.length;
  const masked = new Uint8Array(n);
  for (let i = 0; i < n; i++) masked[i] = (plain[i] ^ stream[i % stream.length] ^ ((i * 31 + 17) & 0xff)) & 0xff;
  const perm = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = (b3[i % 32] ^ b2[(i * 7) % 32]) % (i + 1);
    [perm[i], perm[j]] = [perm[j], perm[i]];
  }
  const shuffled = new Uint8Array(n);
  for (let pos = 0; pos < n; pos++) shuffled[pos] = masked[perm[pos]];
  return [salt.toString("base64url"), Buffer.from(shuffled).toString("base64url")];
}

describe("KLIPY & GIPHY Live GIF Parsers", () => {
  it("unpacks multi-round SHA-256 + shuffled byte vectors cleanly and rejects tampered/empty inputs", async () => {
    const sampleKey = "sample_64_char_api_token_abcdefghijklmnopqrstuvwxyz0123456789XYZ";
    const vec = packTestVector(sampleKey, "cc.layout.v2:a");
    expect(vec[1]).not.toContain("sample");
    expect(await unpackVector(vec, "cc.layout.v2:a")).toBe(sampleKey);
    expect(await unpackVector(vec, "wrong.tag")).not.toBe(sampleKey);
    expect(await unpackVector(null, "cc.layout.v2:a")).toBe("");
    expect(await unpackVector(["bad", ""], "cc.layout.v2:a")).toBe("");
  });

  it("parses KLIPY v2 response with tinygif preview, full gif url, and next cursor", () => {
    const sample = {
      next: "cursor_abc123",
      results: [
        {
          id: "998877",
          content_description: "Excited Dance GIF",
          tags: ["dance", "party"],
          media_formats: {
            tinygif: { url: "https://media.klipy.com/tiny/dance.gif" },
            gif: { url: "https://media.klipy.com/full/dance.gif" },
          },
        },
        {
          id: "empty",
          media_formats: {},
        },
      ],
    };

    const parsed = parseKlipyResponse(sample);
    expect(parsed.nextCursor).toBe("cursor_abc123");
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].title).toBe("Excited Dance GIF");
    expect(parsed.items[0].previewUrl).toBe("https://media.klipy.com/tiny/dance.gif");
    expect(parsed.items[0].url).toBe("https://media.klipy.com/full/dance.gif");
    expect(parsed.items[0].provider).toBe("klipy");
  });

  it("parses GIPHY v1 response with preview, full url, and pagination offset", () => {
    const sample = {
      pagination: { total_count: 100, count: 2, offset: 0 },
      data: [
        {
          id: "abc1",
          title: "Cat Typing",
          images: {
            fixed_width_small: { url: "https://media.giphy.com/small/cat.gif" },
            fixed_height: { url: "https://media.giphy.com/full/cat.gif" },
          },
        },
        {
          id: "abc2",
          title: "Party Dog",
          images: {
            original: { url: "https://media.giphy.com/orig/dog.gif" },
          },
        },
      ],
    };

    const parsed = parseGiphyResponse(sample, 0, 2);
    expect(parsed.items).toHaveLength(2);
    expect(parsed.nextCursor).toBe("2");
    expect(parsed.items[0].previewUrl).toBe("https://media.giphy.com/small/cat.gif");
    expect(parsed.items[0].url).toBe("https://media.giphy.com/full/cat.gif");
    expect(parsed.items[1].url).toBe("https://media.giphy.com/orig/dog.gif");
  });
});
