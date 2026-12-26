// Finds short spoken phrases in the microphone's sound. Pure, no browser APIs, so it can be tested.

const RATE = 16000;        // what Saaras expects
const BEFORE_MS = 300;     // kept from before the voice was noticed, so the first letter is not cut
const START_MS = 60;       // this much loud sound in a row starts a phrase
const END_MS = 600;        // this much quiet ends it
const MIN_VOICE_MS = 180;  // shorter is a cough or a dropped plate
const MAX_MS = 5000;       // longer is music or a chat, never a command
const QUIETEST = 0.01;     // loudness that always counts as silence
const ABOVE_NOISE = 3;     // a voice is this many times louder than the room

const loudness = (block: Float32Array) => {
  let sum = 0;
  for (const s of block) sum += s * s;
  return Math.sqrt(sum / block.length);
};

export class PhraseFinder {
  private blocks: Float32Array[] = [];
  private noise = QUIETEST / ABOVE_NOISE;
  private talking = false;
  private loudMs = 0;
  private voiceMs = 0;
  private quietMs = 0;
  private totalMs = 0;
  private tooLong = false;
  private readonly rate: number;

  constructor(rate: number) { this.rate = rate; }

  /** Takes the next block. Returns a whole phrase on the block that ends it, else null. */
  push(block: Float32Array): Float32Array | null {
    const ms = (block.length / this.rate) * 1000;
    const level = loudness(block);
    const loud = level > Math.max(QUIETEST, this.noise * ABOVE_NOISE);

    if (!this.talking) {
      // Follows the room: quickly when it gets quieter, slowly when it gets louder.
      this.noise += (level - this.noise) * (level < this.noise ? 0.2 : 0.02);
      this.blocks.push(block);
      while ((this.blocks.length - 1) * ms > BEFORE_MS) this.blocks.shift();
      this.loudMs = loud ? this.loudMs + ms : 0;
      if (this.loudMs >= START_MS) {
        this.talking = true;
        this.voiceMs = this.loudMs;
        this.quietMs = 0;
        this.totalMs = this.blocks.length * ms;
        this.tooLong = false;
      }
      return null;
    }

    this.totalMs += ms;
    if (loud) { this.voiceMs += ms; this.quietMs = 0; } else this.quietMs += ms;
    if (this.totalMs > MAX_MS) { this.tooLong = true; this.blocks = []; }
    if (this.tooLong) this.noise += (level - this.noise) * 0.02; // steady music becomes the new silence
    else this.blocks.push(block);
    if (this.quietMs < END_MS) return null;

    const phrase = !this.tooLong && this.voiceMs >= MIN_VOICE_MS ? join(this.blocks) : null;
    this.reset();
    return phrase;
  }

  /** Forgets a phrase in progress, but not how loud the room is. */
  reset() {
    this.blocks = [];
    this.talking = this.tooLong = false;
    this.loudMs = this.voiceMs = this.quietMs = this.totalMs = 0;
  }
}

function join(blocks: Float32Array[]): Float32Array {
  const all = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) { all.set(b, at); at += b.length; }
  return all;
}

/** 16-bit mono WAV at 16 kHz. Averages neighbouring samples on the way down, which is enough for speech. */
export function toWav(samples: Float32Array, rate: number): ArrayBuffer {
  const step = rate / RATE;
  const count = Math.floor(samples.length / step);
  const out = new ArrayBuffer(44 + count * 2);
  const v = new DataView(out);
  const tag = (at: number, text: string) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, text.charCodeAt(i)); };
  tag(0, "RIFF"); v.setUint32(4, 36 + count * 2, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i++) {
    const from = Math.floor(i * step), to = Math.max(from + 1, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j];
    const s = Math.max(-1, Math.min(1, sum / (to - from)));
    v.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return out;
}

/** Keeps voice requests to a few a minute, so they can't use up the limit that live commentary shares. */
export class Budget {
  private times: number[] = [];
  private pausedUntil = 0;
  private readonly perMinute: number;

  constructor(perMinute: number) { this.perMinute = perMinute; }

  take(now: number): boolean {
    this.times = this.times.filter((t) => now - t < 60_000);
    if (now < this.pausedUntil || this.times.length >= this.perMinute) return false;
    this.times.push(now);
    return true;
  }
  pause(now: number, ms: number) { this.pausedUntil = now + ms; }
}
