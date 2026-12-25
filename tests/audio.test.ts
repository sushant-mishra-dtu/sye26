import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Commentator } from "../src/audio";

interface RampCall {
  kind: "set" | "ramp" | "cancel";
  value?: number;
  time: number;
}

class FakeAudioParam {
  value: number;
  calls: RampCall[] = [];

  constructor(initial = 0) {
    this.value = initial;
  }

  setValueAtTime(value: number, time: number): void {
    this.value = value;
    this.calls.push({ kind: "set", value, time });
  }

  linearRampToValueAtTime(value: number, time: number): void {
    this.value = value;
    this.calls.push({ kind: "ramp", value, time });
  }

  cancelScheduledValues(time: number): void {
    this.calls.push({ kind: "cancel", time });
  }
}

class FakeAudioNode {
  connectedTo: unknown[] = [];

  connect(dest: unknown): unknown {
    this.connectedTo.push(dest);
    return dest;
  }

  disconnect(): void {
    this.connectedTo = [];
  }
}

class FakeGainNode extends FakeAudioNode {
  gain = new FakeAudioParam(1);
}

class FakeCompressorNode extends FakeAudioNode {
  threshold = new FakeAudioParam(-24);
  knee = new FakeAudioParam(30);
  ratio = new FakeAudioParam(12);
  attack = new FakeAudioParam(0.003);
  release = new FakeAudioParam(0.25);
}

class FakeAnalyserNode extends FakeAudioNode {
  fftSize = 256;
  nextBytes: Uint8Array | null = null;

  getByteTimeDomainData(array: Uint8Array): void {
    if (this.nextBytes) {
      array.set(this.nextBytes.subarray(0, array.length));
    } else {
      array.fill(128);
    }
  }
}

class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  readonly duration: number;
  readonly channels: Float32Array[];

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
  }

  getChannelData(ch: number): Float32Array {
    return this.channels[ch];
  }

  copyToChannel(src: Float32Array, ch: number): void {
    this.channels[ch].set(src.subarray(0, this.length));
  }
}

class FakeBufferSourceNode extends FakeAudioNode {
  buffer: FakeAudioBuffer | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  startOffset: number | undefined = undefined;
  stopped = false;
  stoppedAt: number | undefined = undefined;
  ended = false;

  start(when = 0, offset?: number): void {
    this.startedAt = when;
    this.startOffset = offset;
  }

  stop(when?: number): void {
    this.stopped = true;
    this.stoppedAt = when;
  }

  finish(): void {
    if (this.ended) return;
    this.ended = true;
    this.onended?.();
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static decodeQueue: FakeAudioBuffer[] = [];

  options: AudioContextOptions | undefined;
  state: string = "suspended";
  currentTime = 0;
  baseLatency = 0.01;
  outputLatency: number | undefined = 0.02;
  destination = new FakeAudioNode();

  gains: FakeGainNode[] = [];
  sources: FakeBufferSourceNode[] = [];
  compressors: FakeCompressorNode[] = [];
  analysers: FakeAnalyserNode[] = [];
  resumeCalls = 0;
  private listeners = new Map<string, Array<() => void>>();

  constructor(options?: AudioContextOptions) {
    this.options = options;
    FakeAudioContext.instances.push(this);
  }

  createGain(): FakeGainNode {
    const g = new FakeGainNode();
    this.gains.push(g);
    return g;
  }

  createDynamicsCompressor(): FakeCompressorNode {
    const c = new FakeCompressorNode();
    this.compressors.push(c);
    return c;
  }

  createAnalyser(): FakeAnalyserNode {
    const a = new FakeAnalyserNode();
    this.analysers.push(a);
    return a;
  }

  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate);
  }

  createBufferSource(): FakeBufferSourceNode {
    const s = new FakeBufferSourceNode();
    this.sources.push(s);
    return s;
  }

  async decodeAudioData(_data: ArrayBuffer): Promise<FakeAudioBuffer> {
    const buf = FakeAudioContext.decodeQueue.shift();
    if (!buf) throw new Error("No queued fake AudioBuffer");
    return buf;
  }

  async resume(): Promise<void> {
    this.resumeCalls++;
    this.state = "running";
  }

  addEventListener(type: string, fn: () => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  emit(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
}

function makePcmBytes(samples: number[]): Uint8Array {
  const buf = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buf);
  samples.forEach((s, i) => view.setInt16(i * 2, s, true));
  return new Uint8Array(buf);
}

function makeClip(sampleRate: number, silentMs: number, toneMs: number, amp = 0.5): FakeAudioBuffer {
  const silentSamples = Math.round((silentMs / 1000) * sampleRate);
  const toneSamples = Math.round((toneMs / 1000) * sampleRate);
  const buf = new FakeAudioBuffer(1, silentSamples + toneSamples, sampleRate);
  const ch = buf.getChannelData(0);
  for (let i = 0; i < silentSamples; i++) ch[i] = 0.005; // below 0.02 threshold
  for (let i = silentSamples; i < ch.length; i++) ch[i] = amp;
  return buf;
}

describe("Commentator", () => {
  const originalAudioContext = globalThis.AudioContext;
  const originalNavigator = globalThis.navigator;
  const originalDocument = globalThis.document;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;

  beforeEach(() => {
    FakeAudioContext.instances = [];
    FakeAudioContext.decodeQueue = [];
    vi.stubGlobal("AudioContext", FakeAudioContext);
  });

  afterEach(() => {
    vi.stubGlobal("AudioContext", originalAudioContext);
    vi.stubGlobal("navigator", originalNavigator);
    vi.stubGlobal("document", originalDocument);
    vi.stubGlobal("requestAnimationFrame", originalRaf);
    vi.stubGlobal("cancelAnimationFrame", originalCancelRaf);
    vi.restoreAllMocks();
  });

  it("creates one interactive AudioContext in unlock and sets iOS audioSession to playback", async () => {
    const audioSession = { type: "auto" };
    const docListeners: Array<() => void> = [];
    const fakeDoc = {
      visibilityState: "visible",
      addEventListener(type: string, fn: () => void) {
        if (type === "visibilitychange") docListeners.push(fn);
      },
    };
    vi.stubGlobal("navigator", { audioSession });
    vi.stubGlobal("document", fakeDoc);

    const c = new Commentator();
    await c.unlock();
    await c.unlock();

    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.options?.latencyHint).toBe("interactive");
    expect(ctx.state).toBe("running");
    expect(audioSession.type).toBe("playback");
    expect(ctx.compressors).toHaveLength(1);
    expect(ctx.analysers).toHaveLength(1);

    // Resumes again after interruption.
    ctx.state = "interrupted";
    ctx.emit("statechange");
    expect(ctx.resumeCalls).toBe(2);

    // Resumes again on visibilitychange when visible.
    ctx.state = "suspended";
    for (const fn of docListeners) fn();
    expect(ctx.resumeCalls).toBe(3);
  });

  it("trims leading silence to 5 ms on load and returns estimated delay from shout()", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];
    ctx.baseLatency = 0.015;
    ctx.outputLatency = undefined; // should count as 0

    // 100 ms silence, then loud tone
    FakeAudioContext.decodeQueue.push(makeClip(24000, 100, 200));
    await c.load("n1", new ArrayBuffer(8));

    expect(c.has("n1")).toBe(true);
    const delayMs = c.shout("n1");
    // 5 ms remaining silence + 15 ms baseLatency + 0 ms outputLatency
    expect(delayMs).toBeCloseTo(20, 3);
    expect(ctx.sources[0].startOffset).toBeCloseTo(0.095, 5);
  });

  it("returns -1 when shouting a missing clip id", async () => {
    const c = new Commentator();
    await c.unlock();
    expect(c.has("missing")).toBe(false);
    expect(c.shout("missing")).toBe(-1);
  });

  it("ducks live bus to 0.25 on shout and restores after the clip ends", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];
    const liveGain = ctx.gains[1]; // shoutGain = gains[0], liveGain = gains[1]

    FakeAudioContext.decodeQueue.push(makeClip(24000, 0, 300));
    FakeAudioContext.decodeQueue.push(makeClip(24000, 0, 300));
    await c.load("n1", new ArrayBuffer(4));
    await c.load("n2", new ArrayBuffer(4));

    ctx.currentTime = 1.0;
    c.shout("n1");
    expect(liveGain.gain.calls.some((call) => call.kind === "ramp" && call.value === 0.25)).toBe(true);
    const duckRamp = liveGain.gain.calls.find((call) => call.kind === "ramp" && call.value === 0.25)!;
    expect(duckRamp.time).toBeCloseTo(1.04, 5);

    // Newer shout cuts older one with a short fade and does not restore early.
    ctx.currentTime = 1.1;
    c.shout("n2");
    expect(ctx.sources[0].stoppedAt).toBeCloseTo(1.115, 5);
    ctx.sources[0].finish();
    expect(liveGain.gain.calls.some((call) => call.kind === "ramp" && call.value === 1)).toBe(false);

    // Finishing the active shout restores live bus to 1.
    ctx.currentTime = 1.4;
    ctx.sources[1].finish();
    const restoreRamp = liveGain.gain.calls.find((call) => call.kind === "ramp" && call.value === 1);
    expect(restoreRamp).toBeDefined();
    expect(liveGain.gain.value).toBe(1);
  });

  it("handles odd byte splits between PCM chunks accurately", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];

    const values = [0, 16384, -16384, 8192];
    const bytes = makePcmBytes(values);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 3)); // 1 full sample + 1 odd byte
        controller.enqueue(bytes.subarray(3, 4)); // completes 2nd sample
        controller.enqueue(bytes.subarray(4, 7)); // 3rd sample + 1 odd byte
        controller.enqueue(bytes.subarray(7));    // completes 4th sample
        controller.close();
      },
    });

    const promise = c.live(stream);
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));

    const ch = ctx.sources[0].buffer!.getChannelData(0);
    expect(ch.length).toBe(4);
    expect(ch[0]).toBeCloseTo(0, 4);
    expect(ch[1]).toBeCloseTo(0.5, 4);
    expect(ch[2]).toBeCloseTo(-0.5, 4);
    expect(ch[3]).toBeCloseTo(0.25, 4);

    ctx.sources[0].finish();
    await expect(promise).resolves.toBe(true);
  });

  it("buffers ~80 ms then schedules chunks back to back", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];
    ctx.currentTime = 2.0;

    // 40 ms = 960 samples at 24000 Hz
    const chunkA = makePcmBytes(new Array(960).fill(1000));
    const chunkB = makePcmBytes(new Array(960).fill(2000));
    const chunkC = makePcmBytes(new Array(960).fill(3000));

    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrl = controller;
      },
    });

    const promise = c.live(stream);
    // First 40 ms should wait in the prebuffer.
    ctrl.enqueue(chunkA);
    await new Promise((r) => setTimeout(r, 0));
    expect(ctx.sources).toHaveLength(0);

    // Next 40 ms hits 80 ms threshold and starts playback.
    ctrl.enqueue(chunkB);
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));
    expect(ctx.sources[0].buffer!.duration).toBeCloseTo(0.08, 5);
    const start0 = ctx.sources[0].startedAt!;
    expect(start0).toBeGreaterThanOrEqual(2.0);

    // Third chunk arrives on time and is scheduled immediately after the first ends.
    ctrl.enqueue(chunkC);
    ctrl.close();
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(2));
    expect(ctx.sources[1].startedAt!).toBeCloseTo(start0 + 0.08, 5);

    ctx.sources[0].finish();
    ctx.sources[1].finish();
    await expect(promise).resolves.toBe(true);
  });

  it("recovers without overlap when the network stalls", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];
    ctx.currentTime = 1.0;

    const fullChunk = makePcmBytes(new Array(2400).fill(1000)); // 100 ms
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrl = controller;
      },
    });

    const promise = c.live(stream);
    ctrl.enqueue(fullChunk);
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));
    const end0 = ctx.sources[0].startedAt! + ctx.sources[0].buffer!.duration;

    // Simulate a stall past the end of the first chunk.
    ctx.currentTime = end0 + 0.5;
    ctrl.enqueue(fullChunk);
    ctrl.close();
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(2));
    expect(ctx.sources[1].startedAt!).toBeGreaterThanOrEqual(ctx.currentTime);

    ctx.sources[0].finish();
    ctx.sources[1].finish();
    await expect(promise).resolves.toBe(true);
  });

  it("drops a second live stream and cancels it while the first is playing", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];

    const chunk = makePcmBytes(new Array(2400).fill(500));
    let ctrl1!: ReadableStreamDefaultController<Uint8Array>;
    const stream1 = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrl1 = controller;
      },
    });

    let cancelled2 = false;
    const stream2 = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled2 = true;
      },
    });

    const p1 = c.live(stream1);
    ctrl1.enqueue(chunk);
    ctrl1.close();

    const result2 = await c.live(stream2);
    expect(result2).toBe(false);
    expect(cancelled2).toBe(true);

    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));
    ctx.sources[0].finish();
    await expect(p1).resolves.toBe(true);
  });

  it("stop() silences active shout and live sources and cancels the stream reader", async () => {
    const c = new Commentator();
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];

    FakeAudioContext.decodeQueue.push(makeClip(24000, 0, 500));
    await c.load("n1", new ArrayBuffer(4));

    let cancelled = false;
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        ctrl = controller;
      },
      cancel() {
        cancelled = true;
      },
    });

    const pLive = c.live(stream);
    ctrl.enqueue(makePcmBytes(new Array(2400).fill(1000)));
    await vi.waitFor(() => expect(ctx.sources).toHaveLength(1));
    const liveSrc = ctx.sources[0];

    c.shout("n1");
    const shoutSrc = ctx.sources[1];

    c.stop();
    expect(cancelled).toBe(true);
    expect(liveSrc.stopped).toBe(true);
    expect(shoutSrc.stopped).toBe(true);
    expect(ctx.gains[1].gain.value).toBe(1);
    await expect(pLive).resolves.toBe(true);
  });

  it("reports onLevel from the AnalyserNode only while audio plays", async () => {
    const rafQueue: Array<FrameRequestCallback> = [];
    let nextId = 1;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return nextId++;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      rafQueue.length = 0;
    });

    const levels: number[] = [];
    const c = new Commentator();
    c.onLevel = (v) => levels.push(v);
    await c.unlock();
    const ctx = FakeAudioContext.instances[0];
    ctx.analysers[0].nextBytes = new Uint8Array(256).fill(192); // ~0.5 amplitude

    FakeAudioContext.decodeQueue.push(makeClip(24000, 0, 200));
    await c.load("n1", new ArrayBuffer(4));
    expect(rafQueue).toHaveLength(0);

    c.shout("n1");
    expect(rafQueue).toHaveLength(1);
    rafQueue.shift()!(16);
    expect(levels.at(-1)).toBeCloseTo(0.5, 2);

    ctx.sources[0].finish();
    expect(levels.at(-1)).toBe(0);
    expect(rafQueue).toHaveLength(0);
  });
});
