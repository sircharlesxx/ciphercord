/**
 * Native P2P WebRTC Voice, Video & Screen-Sharing Engine (zero signaling renegotiation).
 *
 * Media & Encoding Architecture:
 * - Pre-allocates 1 audio + 1 video `sendrecv` transceiver per RTCPeerConnection so toggling
 *   mic, webcam, or screen share uses `RTCRtpSender.replaceTrack()` with zero SDP renegotiation.
 * - Audio DSP chain: 100Hz HPF, 7.5kHz LPF, 2.4kHz speech presence boost, AudioWorklet
 *   adaptive noise-floor gate + ZCR VAD, and soft dynamics compressor (Opus capped ~40 kbps).
 * - Smart Video Codec Selection: orders AV1 / VP9 / H.264 / VP8 via `setCodecPreferences()`
 *   (preferring AV1/VP9 on desktop for sharp screen text and H.264/VP9 on mobile for battery).
 * - Content-aware encoding: sets `track.contentHint` + `degradationPreference`
 *   ("detail" + "maintain-resolution" for crisp text screen share; "motion" + "maintain-framerate"
 *   for smooth webcam/video), plus dynamic mesh upload-budget scaling by active peer count.
 */

export const SCREEN_PRESETS = {
  crisp: {
    id: "crisp",
    label: "Crisp Text (1080p • 15fps)",
    width: 1920,
    height: 1080,
    frameRate: 15,
    maxBitrate: 1_200_000,
    contentHint: "detail",
    degradationPreference: "maintain-resolution",
  },
  smooth: {
    id: "smooth",
    label: "Smooth Motion (720p • 30fps)",
    width: 1280,
    height: 720,
    frameRate: 30,
    maxBitrate: 1_500_000,
    contentHint: "motion",
    degradationPreference: "maintain-framerate",
  },
};

export const CAM_PRESETS = {
  hd: {
    id: "hd",
    label: "720p • 24fps",
    width: 1280,
    height: 720,
    frameRate: 24,
    maxBitrate: 850_000,
  },
  saver: {
    id: "saver",
    label: "480p • 20fps (Data Saver)",
    width: 854,
    height: 480,
    frameRate: 20,
    maxBitrate: 420_000,
  },
};

const TOTAL_MESH_VIDEO_UPLOAD_BUDGET = 2_600_000; // 2.6 Mbps total outbound budget across mesh peers
const AUDIO_MAX_BITRATE = 40_000; // 40 kbps Opus mono voice

/**
 * Pure helper to rank RTCRtpCapabilities video codecs cleanly.
 * Desktop prioritizes AV1 -> VP9 -> H264 -> VP8 (best compression for screen text & P2P bandwidth).
 * Mobile prioritizes H264 -> VP9 -> AV1 -> VP8 (hardware decode/encode battery efficiency).
 */
export function sortVideoCodecs(codecs, { isMobile = false } = {}) {
  if (!Array.isArray(codecs) || codecs.length === 0) return [];
  const order = isMobile
    ? ["video/h264", "video/vp9", "video/av1", "video/vp8"]
    : ["video/av1", "video/vp9", "video/h264", "video/vp8"];

  const rankOf = (c) => {
    const mime = String(c?.mimeType || "").toLowerCase();
    const idx = order.indexOf(mime);
    return idx === -1 ? 99 : idx;
  };
  return [...codecs].sort((a, b) => rankOf(a) - rankOf(b));
}

/**
 * Computes per-peer outbound video bitrate cap so a multi-peer mesh never saturates uplink.
 */
export function computePerPeerBitrate(baseBitrate, peerCount) {
  const n = Math.max(1, Number(peerCount) || 1);
  const fairShare = Math.floor(TOTAL_MESH_VIDEO_UPLOAD_BUDGET / n);
  return Math.max(180_000, Math.min(baseBitrate, fairShare));
}

export function createVoiceEngine(onChange) {
  const isMobile = (() => {
    try {
      return /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || "");
    } catch (_) {
      return false;
    }
  })();

  const media = {
    // Audio state
    rawStream: null,
    rawTrack: null,
    stream: null,
    track: null,
    audioCtx: null,
    dspActive: false,

    // Video / Screen state
    camStream: null,
    camTrack: null,
    screenStream: null,
    screenTrack: null,
    activeVideoTrack: null,
    camOn: false,
    screenOn: false,
    screenPreset: "crisp",
    camPreset: "hd",

    // Session state
    inVoiceChannel: false,
    voiceChannelId: null,
    micOn: false,
    deafened: false,
    busy: false,
    err: "",

    // RTCPeerConnection & remote streams
    pcs: new Set(),
    pcToPeerId: new Map(), // pc -> numeric peer netId (updated when bound)
    audios: new Map(), // pc -> <audio>
    remoteVideos: new Map(), // pc -> MediaStream
    bin: null,
    unlockWired: false,

    // Live WebRTC getStats() snapshot
    stats: { codec: "", width: 0, height: 0, fps: 0, kbps: 0 },
    lastBytesSent: 0,
    lastStatsAt: 0,
  };

  function emit() {
    if (typeof onChange === "function") onChange(getState());
  }

  function ensureVoiceBin() {
    if (media.bin || typeof document === "undefined" || !document.body) return media.bin;
    const b = document.createElement("div");
    b.id = "cc-voice-bin";
    b.style.display = "none";
    document.body.appendChild(b);
    media.bin = b;
    return b;
  }

  function retryRemoteVoicePlayback() {
    for (const a of media.audios.values()) {
      try {
        a.muted = media.deafened || !media.inVoiceChannel;
        if (media.inVoiceChannel && !media.deafened) {
          const p = a.play();
          if (p && p.catch) p.catch(() => {});
        }
      } catch (_) {}
    }
  }

  function wireVoiceGestureUnlock() {
    if (media.unlockWired || typeof window === "undefined") return;
    media.unlockWired = true;
    for (const ev of ["pointerdown", "touchstart", "keydown"]) {
      window.addEventListener(ev, retryRemoteVoicePlayback, { passive: true });
    }
  }

  function applyPreferredVideoCodecs(transceiver) {
    try {
      if (
        !transceiver ||
        typeof transceiver.setCodecPreferences !== "function" ||
        typeof RTCRtpReceiver === "undefined" ||
        typeof RTCRtpReceiver.getCapabilities !== "function"
      ) {
        return;
      }
      const caps = RTCRtpReceiver.getCapabilities("video");
      if (!caps || !caps.codecs) return;
      const sorted = sortVideoCodecs(caps.codecs, { isMobile });
      if (sorted.length) transceiver.setCodecPreferences(sorted);
    } catch (_) {
      // Browser may reject specific codec preferences — fall back cleanly to defaults
    }
  }

  function bindPcPeerId(pc, peerNetId) {
    if (!pc || !peerNetId) return;
    if (media.pcToPeerId.get(pc) !== peerNetId) {
      media.pcToPeerId.set(pc, peerNetId);
      emit();
    }
  }

  function dropVoicePc(pc) {
    media.pcs.delete(pc);
    media.pcToPeerId.delete(pc);
    media.remoteVideos.delete(pc);
    const a = media.audios.get(pc);
    if (a) {
      try {
        a.pause();
        a.srcObject = null;
        a.remove();
      } catch (_) {}
      media.audios.delete(pc);
    }
    emit();
  }

  function attachVoiceHandlers(pc, isOfferer) {
    if (!pc) return;
    media.pcs.add(pc);
    if (isOfferer) {
      try {
        const audioTr = pc.addTransceiver("audio", { direction: "sendrecv" });
        if (media.inVoiceChannel && media.micOn && media.track && audioTr.sender) {
          void audioTr.sender.replaceTrack(media.track).catch(() => {});
        }
      } catch (_) {}
      try {
        const videoTr = pc.addTransceiver("video", { direction: "sendrecv" });
        applyPreferredVideoCodecs(videoTr);
        if (media.inVoiceChannel && media.activeVideoTrack && videoTr.sender) {
          void videoTr.sender.replaceTrack(media.activeVideoTrack).catch(() => {});
        }
      } catch (_) {}
    }

    pc.ontrack = (ev) => {
      if (!ev.track) return;
      if (ev.track.kind === "audio") {
        wireVoiceGestureUnlock();
        const bin = ensureVoiceBin();
        let a = media.audios.get(pc);
        if (!a) {
          a = document.createElement("audio");
          a.autoplay = true;
          a.playsInline = true;
          if (bin) bin.appendChild(a);
          media.audios.set(pc, a);
        }
        a.muted = media.deafened || !media.inVoiceChannel;
        a.srcObject = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
        if (media.inVoiceChannel && !media.deafened) {
          try {
            const p = a.play();
            if (p && p.catch) p.catch(() => {});
          } catch (_) {}
        }
        emit();
      } else if (ev.track.kind === "video") {
        const track = ev.track;
        const stream = new MediaStream([track]);
        media.remoteVideos.set(pc, stream);

        // React when remote peer turns camera/screen off (track mutes/ends)
        const refresh = () => emit();
        track.addEventListener("mute", refresh);
        track.addEventListener("unmute", refresh);
        track.addEventListener("ended", () => {
          if (media.remoteVideos.get(pc) === stream) {
            media.remoteVideos.delete(pc);
          }
          emit();
        });
        emit();
      }
    };

    pc.addEventListener("connectionstatechange", () => {
      if (pc.connectionState === "closed" || pc.connectionState === "failed") {
        dropVoicePc(pc);
      }
    });
  }

  async function ensureAnswererAudio(pc) {
    if (!pc || typeof pc.getTransceivers !== "function") return;
    for (const tr of pc.getTransceivers()) {
      const kind = tr.receiver?.track?.kind;
      if (kind === "audio") {
        try {
          if (tr.direction !== "sendrecv") tr.direction = "sendrecv";
        } catch (_) {}
        if (media.inVoiceChannel && media.micOn && media.track && tr.sender) {
          try {
            await tr.sender.replaceTrack(media.track);
          } catch (_) {}
        }
      } else if (kind === "video") {
        try {
          if (tr.direction !== "sendrecv") tr.direction = "sendrecv";
        } catch (_) {}
        applyPreferredVideoCodecs(tr);
        if (media.inVoiceChannel && media.activeVideoTrack && tr.sender) {
          try {
            await tr.sender.replaceTrack(media.activeVideoTrack);
          } catch (_) {}
        }
      }
    }
  }

  async function applySenderEncodings(sender, kind) {
    if (!sender || typeof sender.getParameters !== "function") return;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) {
        params.encodings = [{}];
      }
      if (kind === "audio") {
        params.encodings[0].maxBitrate = AUDIO_MAX_BITRATE;
      } else if (kind === "video") {
        const peerCount = Math.max(1, media.pcs.size);
        if (media.screenOn) {
          const preset = SCREEN_PRESETS[media.screenPreset] || SCREEN_PRESETS.crisp;
          params.encodings[0].maxBitrate = computePerPeerBitrate(preset.maxBitrate, peerCount);
          params.encodings[0].maxFramerate = preset.frameRate;
          params.degradationPreference = preset.degradationPreference;
        } else if (media.camOn) {
          const preset = CAM_PRESETS[media.camPreset] || CAM_PRESETS.hd;
          params.encodings[0].maxBitrate = computePerPeerBitrate(preset.maxBitrate, peerCount);
          params.encodings[0].maxFramerate = preset.frameRate;
          params.degradationPreference = "maintain-framerate";
        }
      }
      await sender.setParameters(params);
    } catch (_) {}
  }

  async function syncMediaToAllPcs() {
    const activeSendAudio = media.inVoiceChannel && media.micOn && !media.deafened;
    if (media.track) media.track.enabled = activeSendAudio;
    if (media.rawTrack) media.rawTrack.enabled = activeSendAudio;
    const audioTarget = activeSendAudio && media.track ? media.track : null;

    const videoTrack = media.inVoiceChannel
      ? media.screenOn && media.screenTrack
        ? media.screenTrack
        : media.camOn && media.camTrack
        ? media.camTrack
        : null
      : null;
    media.activeVideoTrack = videoTrack;

    for (const pc of media.pcs) {
      if (pc.signalingState === "closed") continue;
      try {
        for (const tr of pc.getTransceivers()) {
          const kind =
            (tr.receiver && tr.receiver.track && tr.receiver.track.kind) ||
            (tr.sender && tr.sender.track && tr.sender.track.kind);
          if (kind === "audio" && tr.sender) {
            await tr.sender.replaceTrack(audioTarget);
            if (audioTarget) await applySenderEncodings(tr.sender, "audio");
          } else if (kind === "video" && tr.sender) {
            await tr.sender.replaceTrack(videoTrack);
            if (videoTrack) await applySenderEncodings(tr.sender, "video");
          }
        }
      } catch (_) {}
    }
  }

  async function createCleanVoiceTrack(rawStream) {
    const rawTrack = rawStream.getAudioTracks()[0] || null;
    if (!rawTrack) return { stream: rawStream, track: null, dspActive: false };
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return { stream: rawStream, track: rawTrack, dspActive: false };
    try {
      const ctx = new AC({ latencyHint: "interactive" });
      if (ctx.state === "suspended") await ctx.resume();
      const src = ctx.createMediaStreamSource(rawStream);

      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 100;
      hp.Q.value = 0.707;

      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 7500;
      lp.Q.value = 0.707;

      const presence = ctx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 2400;
      presence.Q.value = 1.0;
      presence.gain.value = 3.0;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -18;
      comp.knee.value = 12;
      comp.ratio.value = 4;
      comp.attack.value = 0.005;
      comp.release.value = 0.15;

      const dest = ctx.createMediaStreamDestination();
      src.connect(hp);
      hp.connect(lp);
      lp.connect(presence);

      let gateNode = null;
      if (ctx.audioWorklet && typeof Blob === "function") {
        const workletSrc = `
          class CcVoiceGateProcessor extends AudioWorkletProcessor {
            constructor() {
              super();
              this.noiseFloor = 0.004;
              this.gain = 0.02;
              this.holdSamples = 0;
              this.holdMax = Math.round(sampleRate * 0.22);
            }
            process(inputs, outputs) {
              const inp = inputs[0] && inputs[0][0];
              const out = outputs[0] && outputs[0][0];
              if (!inp || !out) return true;
              let sumSq = 0;
              let zc = 0;
              let prev = inp[0] || 0;
              for (let i = 0; i < inp.length; i++) {
                const s = inp[i];
                sumSq += s * s;
                if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zc++;
                prev = s;
              }
              const rms = Math.sqrt(sumSq / inp.length);
              const zcr = zc / inp.length;
              const speechLike = zcr < 0.42;
              const thresh = Math.max(0.0085, this.noiseFloor * 2.6);

              if (rms > thresh && speechLike) {
                this.holdSamples = this.holdMax;
              } else if (this.holdSamples > 0) {
                this.holdSamples = Math.max(0, this.holdSamples - inp.length);
                if (rms > thresh * 0.65) this.holdSamples = Math.max(this.holdSamples, Math.round(this.holdMax * 0.5));
              } else {
                const alpha = rms < this.noiseFloor ? 0.08 : 0.015;
                this.noiseFloor = Math.min(0.04, this.noiseFloor * (1 - alpha) + rms * alpha);
              }

              const targetGain = this.holdSamples > 0 ? 1.0 : 0.02;
              const coeff = targetGain > this.gain ? 0.32 : 0.045;
              for (let i = 0; i < inp.length; i++) {
                this.gain += (targetGain - this.gain) * coeff;
                out[i] = inp[i] * this.gain;
              }
              return true;
            }
          }
          registerProcessor("cc-voice-gate", CcVoiceGateProcessor);
        `;
        try {
          const url = URL.createObjectURL(new Blob([workletSrc], { type: "application/javascript" }));
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          gateNode = new AudioWorkletNode(ctx, "cc-voice-gate", {
            numberOfInputs: 1,
            numberOfOutputs: 1,
            outputChannelCount: [1],
          });
        } catch (_) {
          gateNode = null;
        }
      }

      if (gateNode) {
        presence.connect(gateNode);
        gateNode.connect(comp);
      } else {
        presence.connect(comp);
      }
      comp.connect(dest);
      media.audioCtx = ctx;
      const cleanTrack = dest.stream.getAudioTracks()[0] || rawTrack;
      return { stream: dest.stream, track: cleanTrack, dspActive: true };
    } catch (_) {
      return { stream: rawStream, track: rawTrack, dspActive: false };
    }
  }

  async function ensureMicAcquired() {
    if (media.track && media.track.readyState === "live") {
      if (media.audioCtx && media.audioCtx.state === "suspended") {
        try {
          await media.audioCtx.resume();
        } catch (_) {}
      }
      return true;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      media.err = "Microphone requires HTTPS and browser mediaDevices support.";
      emit();
      return false;
    }
    media.busy = true;
    media.err = "";
    emit();
    try {
      const rawStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
      media.rawStream = rawStream;
      media.rawTrack = rawStream.getAudioTracks()[0] || null;
      const clean = await createCleanVoiceTrack(rawStream);
      media.stream = clean.stream;
      media.track = clean.track;
      media.dspActive = clean.dspActive;
      return !!media.track;
    } catch (e) {
      media.err = "Mic blocked: " + (e && e.message ? e.message : "permission denied");
      return false;
    } finally {
      media.busy = false;
      emit();
    }
  }

  function stopCameraInternal() {
    if (media.camStream) {
      for (const t of media.camStream.getTracks()) {
        try {
          t.stop();
        } catch (_) {}
      }
    }
    media.camStream = null;
    media.camTrack = null;
    media.camOn = false;
  }

  function stopScreenInternal() {
    if (media.screenStream) {
      for (const t of media.screenStream.getTracks()) {
        try {
          t.stop();
        } catch (_) {}
      }
    }
    media.screenStream = null;
    media.screenTrack = null;
    media.screenOn = false;
  }

  async function toggleCamera() {
    if (media.busy) return media.camOn;
    if (media.camOn) {
      stopCameraInternal();
      await syncMediaToAllPcs();
      emit();
      return false;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      media.err = "Camera requires HTTPS and browser mediaDevices support.";
      emit();
      return false;
    }
    media.busy = true;
    media.err = "";
    emit();
    try {
      const preset = CAM_PRESETS[media.camPreset] || CAM_PRESETS.hd;
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: preset.width },
          height: { ideal: preset.height },
          frameRate: { ideal: preset.frameRate, max: 30 },
          facingMode: "user",
        },
        audio: false,
      });
      const track = stream.getVideoTracks()[0] || null;
      if (!track) throw new Error("No video track returned");
      if ("contentHint" in track) track.contentHint = "motion";
      track.addEventListener("ended", () => {
        stopCameraInternal();
        void syncMediaToAllPcs().then(emit);
      });
      media.camStream = stream;
      media.camTrack = track;
      media.camOn = true;
      await syncMediaToAllPcs();
    } catch (e) {
      stopCameraInternal();
      media.err = "Camera blocked: " + (e && e.message ? e.message : "permission denied");
    } finally {
      media.busy = false;
      emit();
    }
    return media.camOn;
  }

  async function toggleScreenShare(presetOverride) {
    if (media.busy) return media.screenOn;
    if (media.screenOn && !presetOverride) {
      stopScreenInternal();
      await syncMediaToAllPcs();
      emit();
      return false;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      media.err = "Screen sharing is not supported in this browser (desktop Chrome/Edge/Firefox/Safari required).";
      emit();
      return false;
    }
    if (presetOverride && SCREEN_PRESETS[presetOverride]) {
      media.screenPreset = presetOverride;
    }
    stopScreenInternal();
    media.busy = true;
    media.err = "";
    emit();
    try {
      const preset = SCREEN_PRESETS[media.screenPreset] || SCREEN_PRESETS.crisp;
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          width: { ideal: preset.width, max: 1920 },
          height: { ideal: preset.height, max: 1080 },
          frameRate: { ideal: preset.frameRate, max: 30 },
        },
        audio: false,
      });
      const track = stream.getVideoTracks()[0] || null;
      if (!track) throw new Error("No screen video track");
      if ("contentHint" in track) track.contentHint = preset.contentHint;
      track.addEventListener("ended", () => {
        stopScreenInternal();
        void syncMediaToAllPcs().then(emit);
      });
      media.screenStream = stream;
      media.screenTrack = track;
      media.screenOn = true;
      await syncMediaToAllPcs();
    } catch (e) {
      stopScreenInternal();
      if (e && e.name !== "NotAllowedError") {
        media.err = "Screen share error: " + (e.message || e);
      }
    } finally {
      media.busy = false;
      emit();
    }
    return media.screenOn;
  }

  async function setScreenPreset(presetId) {
    if (!SCREEN_PRESETS[presetId]) return;
    media.screenPreset = presetId;
    if (media.screenOn && media.screenTrack) {
      const preset = SCREEN_PRESETS[presetId];
      if ("contentHint" in media.screenTrack) media.screenTrack.contentHint = preset.contentHint;
      try {
        await media.screenTrack.applyConstraints({
          width: { ideal: preset.width },
          height: { ideal: preset.height },
          frameRate: { ideal: preset.frameRate },
        });
      } catch (_) {}
      await syncMediaToAllPcs();
    }
    emit();
  }

  async function joinVoiceChannel(channelId) {
    media.inVoiceChannel = true;
    media.voiceChannelId = channelId;
    media.err = "";
    const ok = await ensureMicAcquired();
    media.micOn = ok;
    await syncMediaToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return true;
  }

  async function leaveVoiceChannel() {
    media.inVoiceChannel = false;
    media.voiceChannelId = null;
    media.micOn = false;
    stopCameraInternal();
    stopScreenInternal();
    media.stats = { codec: "", width: 0, height: 0, fps: 0, kbps: 0 };
    await syncMediaToAllPcs();
    retryRemoteVoicePlayback();
    emit();
  }

  async function toggleMic() {
    if (media.busy) return media.micOn;
    if (!media.inVoiceChannel) {
      media.micOn = !media.micOn;
      emit();
      return media.micOn;
    }
    if (!media.micOn) {
      const ok = await ensureMicAcquired();
      media.micOn = ok;
    } else {
      media.micOn = false;
    }
    if (media.micOn && media.deafened) media.deafened = false;
    await syncMediaToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return media.micOn;
  }

  async function toggleDeafen() {
    media.deafened = !media.deafened;
    await syncMediaToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return media.deafened;
  }

  // Poll live outbound video WebRTC getStats() every 2s while streaming video/screen
  if (typeof setInterval === "function") {
    setInterval(async () => {
      if (!media.inVoiceChannel || (!media.camOn && !media.screenOn) || media.pcs.size === 0) return;
      const firstPc = [...media.pcs].find((pc) => pc.connectionState === "connected" || pc.iceConnectionState === "connected");
      if (!firstPc || typeof firstPc.getStats !== "function") return;
      try {
        const report = await firstPc.getStats();
        let outbound = null;
        const codecs = new Map();
        report.forEach((stat) => {
          if (stat.type === "codec") codecs.set(stat.id, stat);
          if (stat.type === "outbound-rtp" && stat.kind === "video") outbound = stat;
        });
        if (outbound) {
          const codecObj = codecs.get(outbound.codecId);
          const codecName = codecObj?.mimeType ? codecObj.mimeType.split("/")[1].toUpperCase() : "";
          const now = performance.now();
          let kbps = media.stats.kbps;
          if (media.lastStatsAt > 0 && outbound.bytesSent >= media.lastBytesSent) {
            const dtSec = Math.max(0.2, (now - media.lastStatsAt) / 1000);
            kbps = Math.round(((outbound.bytesSent - media.lastBytesSent) * 8) / dtSec / 1000);
          }
          media.lastBytesSent = outbound.bytesSent || 0;
          media.lastStatsAt = now;
          media.stats = {
            codec: codecName,
            width: outbound.frameWidth || 0,
            height: outbound.frameHeight || 0,
            fps: Math.round(outbound.framesPerSecond || 0),
            kbps,
          };
          emit();
        }
      } catch (_) {}
    }, 2000);
  }

  function getRemoteVideoEntries() {
    const out = [];
    for (const [pc, stream] of media.remoteVideos.entries()) {
      const track = stream.getVideoTracks()[0];
      const live = !!(track && track.readyState === "live" && !track.muted);
      out.push({
        peerNetId: media.pcToPeerId.get(pc) || 0,
        stream,
        live,
      });
    }
    return out;
  }

  function getState() {
    const localVideoStream = media.screenOn
      ? media.screenStream
      : media.camOn
      ? media.camStream
      : null;
    return {
      inVoiceChannel: media.inVoiceChannel,
      voiceChannelId: media.voiceChannelId,
      micOn: media.micOn,
      deafened: media.deafened,
      camOn: media.camOn,
      screenOn: media.screenOn,
      screenPreset: media.screenPreset,
      camPreset: media.camPreset,
      localVideoStream,
      remoteVideos: getRemoteVideoEntries(),
      busy: media.busy,
      dspActive: media.dspActive,
      remoteStreams: media.audios.size,
      stats: { ...media.stats },
      err: media.err,
    };
  }

  return {
    attachVoiceHandlers,
    ensureAnswererAudio,
    bindPcPeerId,
    dropVoicePc,
    joinVoiceChannel,
    leaveVoiceChannel,
    toggleMic,
    toggleDeafen,
    toggleCamera,
    toggleScreenShare,
    setScreenPreset,
    getState,
  };
}
