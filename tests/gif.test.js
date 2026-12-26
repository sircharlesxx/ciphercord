import { describe, it, expect } from "vitest";
import { parseKlipyResponse, parseGiphyResponse, decodeKeyBlob } from "../src/data/gifCatalog.js";

describe("KLIPY & GIPHY Live GIF Parsers", () => {
  it("decodes XOR-masked build-time API key blobs cleanly and ignores invalid blobs", () => {
    const sampleKey = "test_klipy_key_12345";
    const mask = [0x4a, 0x91, 0x2f, 0xe3, 0x77, 0x18];
    const encoded = Array.from(new TextEncoder().encode(sampleKey), (b, i) => b ^ mask[i % mask.length]);
    expect(decodeKeyBlob({ m: mask, p: encoded })).toBe(sampleKey);
    expect(decodeKeyBlob(null)).toBe("");
    expect(decodeKeyBlob({ m: [], p: [] })).toBe("");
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
