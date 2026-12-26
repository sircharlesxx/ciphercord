/**
 * Native P2P WebRTC Voice Chat (PC + Mobile Mic, zero signaling renegotiation),
 * including the Web Audio DSP chain (100Hz HPF, 7.5kHz LPF, 2.4kHz presence boost,
 * AudioWorklet adaptive noise-floor gate + ZCR VAD, and soft dynamics compressor).
 */

export function createVoiceEngine(onChange) {
  const voice = {
    rawStream: null,
    rawTrack: null,
    stream: null,
    track: null,
    audioCtx: null,
    dspActive: false,
    inVoiceChannel: false,
    voiceChannelId: null,
    micOn: false,
    deafened: false,
    busy: false,
    err: "",
    pcs: new Set(),
    audios: new Map(),
    bin: null,
    unlockWired: false,
  };

  function emit() {
    if (typeof onChange === "function") onChange(getState());
  }

  function ensureVoiceBin() {
    if (voice.bin || typeof document === "undefined" || !document.body) return voice.bin;
    const b = document.createElement("div");
    b.id = "cc-voice-bin";
    b.style.display = "none";
    document.body.appendChild(b);
    voice.bin = b;
    return b;
  }

  function retryRemoteVoicePlayback() {
    for (const a of voice.audios.values()) {
      try {
        a.muted = voice.deafened || !voice.inVoiceChannel;
        if (voice.inVoiceChannel && !voice.deafened) {
          const p = a.play();
          if (p && p.catch) p.catch(() => {});
        }
      } catch (_) {}
    }
  }

  function wireVoiceGestureUnlock() {
    if (voice.unlockWired || typeof window === "undefined") return;
    voice.unlockWired = true;
    for (const ev of ["pointerdown", "touchstart", "keydown"]) {
      window.addEventListener(ev, retryRemoteVoicePlayback, { passive: true });
    }
  }

  function dropVoicePc(pc) {
    voice.pcs.delete(pc);
    const a = voice.audios.get(pc);
    if (a) {
      try {
        a.pause();
        a.srcObject = null;
        a.remove();
      } catch (_) {}
      voice.audios.delete(pc);
    }
    emit();
  }

  function attachVoiceHandlers(pc, isOfferer) {
    if (!pc) return;
    voice.pcs.add(pc);
    if (isOfferer) {
      try {
        const tr = pc.addTransceiver("audio", { direction: "sendrecv" });
        if (voice.inVoiceChannel && voice.micOn && voice.track && tr.sender) {
          void tr.sender.replaceTrack(voice.track).catch(() => {});
        }
      } catch (_) {}
    }
    pc.ontrack = (ev) => {
      if (!ev.track || ev.track.kind !== "audio") return;
      wireVoiceGestureUnlock();
      const bin = ensureVoiceBin();
      let a = voice.audios.get(pc);
      if (!a) {
        a = document.createElement("audio");
        a.autoplay = true;
        a.playsInline = true;
        if (bin) bin.appendChild(a);
        voice.audios.set(pc, a);
      }
      a.muted = voice.deafened || !voice.inVoiceChannel;
      a.srcObject = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
      if (voice.inVoiceChannel && !voice.deafened) {
        try {
          const p = a.play();
          if (p && p.catch) p.catch(() => {});
        } catch (_) {}
      }
      emit();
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
      if (tr.receiver && tr.receiver.track && tr.receiver.track.kind === "audio") {
        try {
          if (tr.direction !== "sendrecv") tr.direction = "sendrecv";
        } catch (_) {}
        if (voice.inVoiceChannel && voice.micOn && voice.track && tr.sender) {
          try {
            await tr.sender.replaceTrack(voice.track);
          } catch (_) {}
        }
      }
    }
  }

  async function syncVoiceToAllPcs() {
    const activeSend = voice.inVoiceChannel && voice.micOn && !voice.deafened;
    if (voice.track) voice.track.enabled = activeSend;
    if (voice.rawTrack) voice.rawTrack.enabled = activeSend;
    const target = activeSend && voice.track ? voice.track : null;
    for (const pc of voice.pcs) {
      if (pc.signalingState === "closed") continue;
      try {
        for (const tr of pc.getTransceivers()) {
          const kind =
            (tr.receiver && tr.receiver.track && tr.receiver.track.kind) ||
            (tr.sender && tr.sender.track && tr.sender.track.kind);
          if (kind === "audio" && tr.sender) {
            await tr.sender.replaceTrack(target);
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

      // 1. Sub-bass / rumble / 60Hz hum high-pass (100 Hz)
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 100;
      hp.Q.value = 0.707;

      // 2. Upper hiss / keyboard clack low-pass (7.5 kHz)
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 7500;
      lp.Q.value = 0.707;

      // 3. Gentle speech presence boost (2.4 kHz, +3 dB)
      const presence = ctx.createBiquadFilter();
      presence.type = "peaking";
      presence.frequency.value = 2400;
      presence.Q.value = 1.0;
      presence.gain.value = 3.0;

      // 4. Soft vocal limiter / compressor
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

      // 5. Adaptive Noise-Floor Gate + ZCR Voice Activity Detector (AudioWorklet)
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
      voice.audioCtx = ctx;
      const cleanTrack = dest.stream.getAudioTracks()[0] || rawTrack;
      return { stream: dest.stream, track: cleanTrack, dspActive: true };
    } catch (_) {
      return { stream: rawStream, track: rawTrack, dspActive: false };
    }
  }

  async function ensureMicAcquired() {
    if (voice.track && voice.track.readyState === "live") {
      if (voice.audioCtx && voice.audioCtx.state === "suspended") {
        try { await voice.audioCtx.resume(); } catch (_) {}
      }
      return true;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      voice.err = "Microphone requires HTTPS and browser mediaDevices support.";
      emit();
      return false;
    }
    voice.busy = true;
    voice.err = "";
    emit();
    try {
      const rawStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
        video: false,
      });
      voice.rawStream = rawStream;
      voice.rawTrack = rawStream.getAudioTracks()[0] || null;
      const clean = await createCleanVoiceTrack(rawStream);
      voice.stream = clean.stream;
      voice.track = clean.track;
      voice.dspActive = clean.dspActive;
      return !!voice.track;
    } catch (e) {
      voice.err = "Mic blocked: " + (e && e.message ? e.message : "permission denied");
      return false;
    } finally {
      voice.busy = false;
      emit();
    }
  }

  async function joinVoiceChannel(channelId) {
    voice.inVoiceChannel = true;
    voice.voiceChannelId = channelId;
    voice.err = "";
    const ok = await ensureMicAcquired();
    voice.micOn = ok;
    await syncVoiceToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return true;
  }

  async function leaveVoiceChannel() {
    voice.inVoiceChannel = false;
    voice.voiceChannelId = null;
    voice.micOn = false;
    await syncVoiceToAllPcs();
    retryRemoteVoicePlayback();
    emit();
  }

  async function toggleMic() {
    if (voice.busy) return voice.micOn;
    if (!voice.inVoiceChannel) {
      voice.micOn = !voice.micOn;
      emit();
      return voice.micOn;
    }
    if (!voice.micOn) {
      const ok = await ensureMicAcquired();
      voice.micOn = ok;
    } else {
      voice.micOn = false;
    }
    if (voice.micOn && voice.deafened) voice.deafened = false;
    await syncVoiceToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return voice.micOn;
  }

  async function toggleDeafen() {
    voice.deafened = !voice.deafened;
    await syncVoiceToAllPcs();
    retryRemoteVoicePlayback();
    emit();
    return voice.deafened;
  }

  function getState() {
    return {
      inVoiceChannel: voice.inVoiceChannel,
      voiceChannelId: voice.voiceChannelId,
      micOn: voice.micOn,
      deafened: voice.deafened,
      busy: voice.busy,
      dspActive: voice.dspActive,
      remoteStreams: voice.audios.size,
      err: voice.err,
    };
  }

  return {
    attachVoiceHandlers,
    ensureAnswererAudio,
    dropVoicePc,
    joinVoiceChannel,
    leaveVoiceChannel,
    toggleMic,
    toggleDeafen,
    getState,
  };
}
