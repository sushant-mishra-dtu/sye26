const PCM_SAMPLE_RATE = 24000;
const SILENCE_THRESHOLD = 0.02;
const KEEP_SILENCE_S = 0.005;
const PREBUFFER_SAMPLES = Math.round(0.08 * PCM_SAMPLE_RATE); // ~80 ms
const SCHEDULE_LEAD_S = 0.02;
const DUCK_GAIN = 0.25;
const DUCK_RAMP_S = 0.04;
const RESTORE_RAMP_S = 0.08;
const CUT_FADE_S = 0.015;

interface Clip {
  buffer: AudioBuffer;
  offset: number;
  leadMs: number;
}

interface ActiveShout {
  source: AudioBufferSourceNode;
  gain: GainNode;
}

interface ActiveLive {
  reader: ReadableStreamDefaultReader<Uint8Array>;
  sources: Set<AudioBufferSourceNode>;
  stopped: boolean;
  done: () => void;
}

type AudioContextCtor = typeof AudioContext;

function getAudioContextCtor(): AudioContextCtor {
  const g = globalThis as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  const Ctor = g.AudioContext ?? g.webkitAudioContext;
  if (!Ctor) throw new Error("Web Audio is not supported");
  return Ctor;
}

/** iPhones silence the microphone in "playback", so voice commands need the other type. */
function setAudioSession(mic: boolean): void {
  const nav = globalThis.navigator as { audioSession?: { type: string } } | undefined;
  if (!nav?.audioSession) return;
  try {
    nav.audioSession.type = mic ? "play-and-record" : "playback";
  } catch {
    // Some browsers expose audioSession as read-only.
  }
}

function findTrim(buffer: AudioBuffer): { offset: number; leadMs: number } {
  const len = buffer.length;
  const channels = buffer.numberOfChannels;
  let firstLoud = -1;

  for (let c = 0; c < channels; c++) {
    const data = buffer.getChannelData(c);
    const limit = firstLoud === -1 ? len : firstLoud;
    for (let i = 0; i < limit; i++) {
      if (Math.abs(data[i]) >= SILENCE_THRESHOLD) {
        firstLoud = i;
        break;
      }
    }
    if (firstLoud === 0) break;
  }

  if (firstLoud <= 0) {
    return { offset: 0, leadMs: 0 };
  }

  const keepSamples = Math.floor(KEEP_SILENCE_S * buffer.sampleRate);
  const startSample = Math.max(0, firstLoud - keepSamples);
  return {
    offset: startSample / buffer.sampleRate,
    leadMs: ((firstLoud - startSample) / buffer.sampleRate) * 1000,
  };
}

function concatFloats(chunks: Float32Array[], total: number): Float32Array {
  if (chunks.length === 1) return chunks[0];
  const out = new Float32Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export class Commentator {
  onLevel?: (level: number) => void;

  private ctx: AudioContext | null = null;
  private shoutGain: GainNode | null = null;
  private liveGain: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private timeData: Uint8Array<ArrayBuffer> | null = null;
  private clips = new Map<string, Clip>();
  private activeShout: ActiveShout | null = null;
  private activeLive: ActiveLive | null = null;
  private rafId: number | null = null;
  private mic = false;

  /** Call before the microphone opens, and again after it closes. */
  setMic(on: boolean): void {
    this.mic = on;
    setAudioSession(on);
  }

  get speaking(): boolean {
    return this.isPlaying();
  }

  async unlock(): Promise<void> {
    setAudioSession(this.mic);
    const ctx = this.ensureContext();
    if (ctx.state !== "running") {
      await ctx.resume();
    }
  }

  async load(id: string, clip: ArrayBuffer): Promise<void> {
    const ctx = this.ensureContext();
    const buffer = await ctx.decodeAudioData(clip.slice(0));
    const { offset, leadMs } = findTrim(buffer);
    this.clips.set(id, { buffer, offset, leadMs });
  }

  has(id: string): boolean {
    return this.clips.has(id);
  }

  shout(id: string): number {
    const entry = this.clips.get(id);
    if (!entry || !this.ctx || !this.shoutGain || !this.liveGain) {
      return -1;
    }

    const ctx = this.ctx;
    this.resumeIfNeeded(ctx);
    const now = ctx.currentTime;

    if (this.activeShout) {
      const prev = this.activeShout;
      this.activeShout = null;
      prev.gain.gain.cancelScheduledValues(now);
      prev.gain.gain.setValueAtTime(prev.gain.gain.value, now);
      prev.gain.gain.linearRampToValueAtTime(0, now + CUT_FADE_S);
      prev.source.onended = () => {
        prev.source.disconnect();
        prev.gain.disconnect();
      };
      try {
        prev.source.stop(now + CUT_FADE_S);
      } catch {
        prev.source.disconnect();
        prev.gain.disconnect();
      }
    }

    const source = ctx.createBufferSource();
    const gain = ctx.createGain();
    source.buffer = entry.buffer;
    gain.gain.setValueAtTime(1, now);
    source.connect(gain);
    gain.connect(this.shoutGain);

    const current: ActiveShout = { source, gain };
    this.activeShout = current;

    this.liveGain.gain.cancelScheduledValues(now);
    this.liveGain.gain.setValueAtTime(this.liveGain.gain.value, now);
    this.liveGain.gain.linearRampToValueAtTime(DUCK_GAIN, now + DUCK_RAMP_S);

    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      if (this.activeShout !== current) return;
      this.activeShout = null;
      this.restoreLive();
      this.updateMeter();
    };

    source.start(now, entry.offset);
    this.updateMeter();

    const baseLatency = ctx.baseLatency ?? 0;
    const outputLatency = ctx.outputLatency ?? 0;
    return entry.leadMs + (baseLatency + outputLatency) * 1000;
  }

  live(pcm: ReadableStream<Uint8Array>): Promise<boolean> {
    if (this.activeLive) {
      void pcm.cancel().catch(() => {});
      return Promise.resolve(false);
    }

    const ctx = this.ensureContext();
    this.resumeIfNeeded(ctx);
    const liveGain = this.liveGain!;
    const reader = pcm.getReader();

    return new Promise<boolean>((resolve) => {
      let resolved = false;
      let streamDone = false;
      let started = false;
      let nextTime = 0;
      let carry: Uint8Array | null = null;
      let pending: Float32Array[] = [];
      let pendingSamples = 0;
      const sources = new Set<AudioBufferSourceNode>();

      const finish = () => {
        if (resolved) return;
        resolved = true;
        if (this.activeLive === session) {
          this.activeLive = null;
        }
        this.updateMeter();
        resolve(true);
      };

      const session: ActiveLive = {
        reader,
        sources,
        stopped: false,
        done: finish,
      };
      this.activeLive = session;

      const checkDone = () => {
        if (session.stopped || (streamDone && sources.size === 0)) {
          finish();
        }
      };

      const flush = () => {
        if (pendingSamples === 0 || session.stopped) return;
        const samples = concatFloats(pending, pendingSamples);
        const count = pendingSamples;
        pending = [];
        pendingSamples = 0;

        const buffer = ctx.createBuffer(1, count, PCM_SAMPLE_RATE);
        buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);

        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(liveGain);

        const now = ctx.currentTime;
        const startAt = started && nextTime >= now ? nextTime : now + SCHEDULE_LEAD_S;
        started = true;
        nextTime = startAt + buffer.duration;

        sources.add(source);
        source.onended = () => {
          sources.delete(source);
          source.disconnect();
          checkDone();
        };

        source.start(startAt);
        this.updateMeter();
      };

      const pump = async () => {
        try {
          while (!session.stopped) {
            const { value, done } = await reader.read();
            if (session.stopped) break;
            if (done) {
              flush();
              break;
            }
            if (!value || value.length === 0) continue;

            let data = value;
            if (carry) {
              const merged = new Uint8Array(carry.length + data.length);
              merged.set(carry, 0);
              merged.set(data, carry.length);
              data = merged;
              carry = null;
            }

            const evenLen = data.length & ~1;
            if (evenLen < data.length) {
              carry = data.subarray(evenLen).slice();
            }
            if (evenLen === 0) continue;

            const sampleCount = evenLen >> 1;
            const view = new DataView(data.buffer, data.byteOffset, evenLen);
            const floats = new Float32Array(sampleCount);
            for (let i = 0; i < sampleCount; i++) {
              floats[i] = view.getInt16(i * 2, true) / 32768;
            }

            pending.push(floats);
            pendingSamples += sampleCount;

            if (started || pendingSamples >= PREBUFFER_SAMPLES) {
              flush();
            }
          }
        } catch {
          // Network or stream failure: let any scheduled audio finish cleanly.
        } finally {
          streamDone = true;
          try {
            reader.releaseLock();
          } catch {
            // Already released or cancelled.
          }
          checkDone();
        }
      };

      void pump();
    });
  }

  stop(): void {
    const ctx = this.ctx;
    if (this.activeShout) {
      const shout = this.activeShout;
      this.activeShout = null;
      shout.source.onended = null;
      try {
        shout.source.stop();
      } catch {
        // Already stopped.
      }
      shout.source.disconnect();
      shout.gain.disconnect();
    }

    if (this.activeLive) {
      const live = this.activeLive;
      this.activeLive = null;
      live.stopped = true;
      void live.reader.cancel().catch(() => {});
      for (const source of live.sources) {
        source.onended = null;
        try {
          source.stop();
        } catch {
          // Already stopped.
        }
        source.disconnect();
      }
      live.sources.clear();
      live.done();
    }

    if (ctx && this.liveGain) {
      const now = ctx.currentTime;
      this.liveGain.gain.cancelScheduledValues(now);
      this.liveGain.gain.setValueAtTime(1, now);
    }

    this.stopMeter();
  }

  private ensureContext(): AudioContext {
    if (this.ctx) return this.ctx;

    const Ctor = getAudioContextCtor();
    const ctx = new Ctor({ latencyHint: "interactive" });
    const shoutGain = ctx.createGain();
    const liveGain = ctx.createGain();
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -3;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;

    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;

    shoutGain.connect(limiter);
    liveGain.connect(limiter);
    limiter.connect(analyser);
    analyser.connect(ctx.destination);

    this.ctx = ctx;
    this.shoutGain = shoutGain;
    this.liveGain = liveGain;
    this.analyser = analyser;
    this.timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));

    ctx.addEventListener("statechange", () => {
      if ((ctx.state as string) === "interrupted") {
        void ctx.resume().catch(() => {});
      }
    });

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && ctx.state !== "running" && ctx.state !== "closed") {
          void ctx.resume().catch(() => {});
        }
      });
    }

    return ctx;
  }

  private resumeIfNeeded(ctx: AudioContext): void {
    if (ctx.state !== "running" && ctx.state !== "closed") {
      void ctx.resume().catch(() => {});
    }
  }

  private restoreLive(): void {
    if (!this.ctx || !this.liveGain) return;
    const now = this.ctx.currentTime;
    this.liveGain.gain.cancelScheduledValues(now);
    this.liveGain.gain.setValueAtTime(this.liveGain.gain.value, now);
    this.liveGain.gain.linearRampToValueAtTime(1, now + RESTORE_RAMP_S);
  }

  private isPlaying(): boolean {
    if (this.activeShout !== null) return true;
    return this.activeLive !== null && this.activeLive.sources.size > 0;
  }

  private updateMeter(): void {
    if (this.isPlaying() && this.onLevel) {
      if (this.rafId === null && typeof requestAnimationFrame === "function") {
        const tick = () => {
          this.rafId = null;
          if (!this.isPlaying() || !this.onLevel || !this.analyser || !this.timeData) {
            this.onLevel?.(0);
            return;
          }
          this.analyser.getByteTimeDomainData(this.timeData);
          let sum = 0;
          for (let i = 0; i < this.timeData.length; i++) {
            const v = (this.timeData[i] - 128) / 128;
            sum += v * v;
          }
          this.onLevel(Math.min(1, Math.sqrt(sum / this.timeData.length)));
          this.rafId = requestAnimationFrame(tick);
        };
        this.rafId = requestAnimationFrame(tick);
      }
    } else {
      this.stopMeter();
    }
  }

  private stopMeter(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
      this.onLevel?.(0);
    }
  }
}
