import { describe, it, expect } from "vitest";
import { sortVideoCodecs, computePerPeerBitrate, SCREEN_PRESETS } from "../src/net/voice.js";

describe("WebRTC Media Codec & Bitrate Tuning", () => {
  const sampleCodecs = [
    { mimeType: "video/VP8" },
    { mimeType: "video/H264" },
    { mimeType: "video/VP9" },
    { mimeType: "video/AV1" },
    { mimeType: "video/rtx" },
  ];

  it("prefers AV1 -> VP9 -> H264 -> VP8 on desktop for sharp screen text & bandwidth efficiency", () => {
    const sorted = sortVideoCodecs(sampleCodecs, { isMobile: false });
    expect(sorted.slice(0, 4).map((c) => c.mimeType)).toEqual([
      "video/AV1",
      "video/VP9",
      "video/H264",
      "video/VP8",
    ]);
  });

  it("prefers H264 -> VP9 -> AV1 -> VP8 on mobile for hardware battery efficiency", () => {
    const sorted = sortVideoCodecs(sampleCodecs, { isMobile: true });
    expect(sorted.slice(0, 4).map((c) => c.mimeType)).toEqual([
      "video/H264",
      "video/VP9",
      "video/AV1",
      "video/VP8",
    ]);
  });

  it("scales per-peer outbound video bitrate proportionally to mesh peer count with a sane floor", () => {
    expect(computePerPeerBitrate(1_200_000, 1)).toBe(1_200_000);
    expect(computePerPeerBitrate(1_200_000, 4)).toBe(650_000);
    expect(computePerPeerBitrate(1_200_000, 20)).toBe(180_000);
    expect(SCREEN_PRESETS.crisp.contentHint).toBe("detail");
    expect(SCREEN_PRESETS.crisp.degradationPreference).toBe("maintain-resolution");
    expect(SCREEN_PRESETS.smooth.contentHint).toBe("motion");
  });
});
