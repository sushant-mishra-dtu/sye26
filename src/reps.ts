export interface Point {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export type RepUpdate = {
  phase: "up" | "down" | "unseen";
  depth: number;
  rep?: { n: number; secs: number; depth: number };
};

// MediaPipe pose landmark indices for hips, knees, and ankles.
const LEFT_HIP = 23;
const RIGHT_HIP = 24;
const LEFT_KNEE = 25;
const RIGHT_KNEE = 26;
const LEFT_ANKLE = 27;
const RIGHT_ANKLE = 28;
const MIN_LANDMARKS = RIGHT_ANKLE + 1; // Need indices through 28 to read both legs.

const MIN_VISIBILITY = 0.5; // Ignore occluded or low-confidence joints.
const MIN_SEGMENT_M = 0.1; // Reject collapsed zero-length bone artifacts.
const MIN_LEG_LEN_M = 0.25; // Floor for total leg length so scaling stays stable.

const STAND_ANGLE_DEG = 170; // Slight natural knee softness still reads as standing.
const PARALLEL_ANGLE_DEG = 90; // Thigh level with the floor maps to depth 1.0.
const PARALLEL_DROP_RATIO = 0.46; // Hip drop as a fraction of leg length at parallel.

const ANGLE_WEIGHT = 0.55; // Primary squat flexion cue from the 3D hip-knee-ankle angle.
const DROP_WEIGHT = 0.45; // Secondary cue that stays strong in front-view foreshortening.
const MAX_LEG_DIFF_DEG = 30; // Larger left/right angle mismatch indicates walking or lunging.

const BASELINE_STAND_DEG = 155; // Only update standing height when legs are nearly straight.
const BASELINE_TAU_MS = 2000; // Slow adaptation to avoid drifting down during holds.

const SMOOTH_TAU_MS = 25; // Light EMA time constant (~12 ms lag at 30 fps after 3-tap median).
const MEDIAN_WINDOW = 3; // Rejects any single bad frame spike (~33 ms lag at 30 fps).

const START_DESCENT_DEPTH = 0.12; // Depth where downward intent starts timing the rep.
const DOWN_DEPTH = 0.35; // Minimum depth required to count as a real squat descent.
const ASCENT_RETURN_FRACTION = 0.7; // Count once 70% of the way back up from the bottom.
const MIN_REP_SECS = 0.6; // Ignore bounces or glitches completed faster than 0.6 s.
const UNSEEN_TIMEOUT_MS = 1000; // Cancel in-progress rep after legs are unseen for over 1 s.

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function vecLen(dx: number, dy: number, dz: number): number {
  return Math.hypot(dx, dy, dz);
}

interface LegSample {
  angleDeg: number;
  angleDepth: number;
  height: number;
  legLen: number;
  weight: number;
}

function readLeg(hip: Point, knee: Point, ankle: Point): LegSample | null {
  const weight = Math.min(hip.visibility, knee.visibility, ankle.visibility);
  if (weight < MIN_VISIBILITY) return null;

  const tdx = hip.x - knee.x;
  const tdy = hip.y - knee.y;
  const tdz = hip.z - knee.z;
  const thighLen = vecLen(tdx, tdy, tdz);

  const sdx = ankle.x - knee.x;
  const sdy = ankle.y - knee.y;
  const sdz = ankle.z - knee.z;
  const shinLen = vecLen(sdx, sdy, sdz);

  if (thighLen < MIN_SEGMENT_M || shinLen < MIN_SEGMENT_M) return null;

  const dot = tdx * sdx + tdy * sdy + tdz * sdz;
  const cos = Math.max(-1, Math.min(1, dot / (thighLen * shinLen)));
  const angleDeg = (Math.acos(cos) * 180) / Math.PI;
  const angleDepth = clamp01((STAND_ANGLE_DEG - angleDeg) / (STAND_ANGLE_DEG - PARALLEL_ANGLE_DEG));

  // In MediaPipe world coordinates y grows downward, so ankle.y - hip.y is leg vertical span.
  const height = ankle.y - hip.y;
  if (height < -0.2) return null;

  return { angleDeg, angleDepth, height, legLen: thighLen + shinLen, weight };
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  if (values.length === 1) return values[0];
  if (values.length === 2) return (values[0] + values[1]) * 0.5;
  const [a, b, c] = values;
  if (a > b) {
    if (b > c) return b;
    return a > c ? c : a;
  }
  if (a > c) return a;
  return b > c ? c : b;
}

export class SquatCounter {
  private count = 0;
  private phase: "up" | "down" | "unseen" = "unseen";
  private smoothedDepth = 0;
  private prevDepth = 0;
  private peakDepth = 0;
  private descentStartMs: number | null = null;
  private lastTimeMs: number | null = null;
  private unseenSinceMs: number | null = null;
  private standingH: number | null = null;
  private legLen: number | null = null;
  private medianBuf: number[] = [];

  reset(): void {
    this.count = 0;
    this.phase = "unseen";
    this.smoothedDepth = 0;
    this.prevDepth = 0;
    this.peakDepth = 0;
    this.descentStartMs = null;
    this.lastTimeMs = null;
    this.unseenSinceMs = null;
    this.standingH = null;
    this.legLen = null;
    this.medianBuf = [];
  }

  update(world: Point[], timeMs: number): RepUpdate {
    const sample = world.length >= MIN_LANDMARKS ? this.measureFrame(world) : null;

    if (!sample) {
      if (this.unseenSinceMs === null) {
        this.unseenSinceMs = timeMs;
      }
      if (timeMs - this.unseenSinceMs > UNSEEN_TIMEOUT_MS) {
        this.phase = "unseen";
        this.smoothedDepth = 0;
        this.prevDepth = 0;
        this.peakDepth = 0;
        this.descentStartMs = null;
        this.medianBuf = [];
        this.lastTimeMs = timeMs;
        return { phase: "unseen", depth: 0 };
      }
      this.lastTimeMs = timeMs;
      return { phase: this.phase, depth: this.smoothedDepth };
    }

    const dtMs = this.lastTimeMs === null ? 0 : Math.max(0, timeMs - this.lastTimeMs);
    this.lastTimeMs = timeMs;
    this.unseenSinceMs = null;

    if (this.phase === "unseen") {
      this.phase = "up";
      this.prevDepth = 0;
      this.descentStartMs = null;
    }

    const rawDepth = this.computeDepth(sample, dtMs);

    this.medianBuf.push(rawDepth);
    if (this.medianBuf.length > MEDIAN_WINDOW) {
      this.medianBuf.shift();
    }
    const medDepth = median(this.medianBuf);

    if (this.medianBuf.length === 1 || dtMs === 0) {
      this.smoothedDepth = medDepth;
    } else {
      const alpha = 1 - Math.exp(-dtMs / SMOOTH_TAU_MS);
      this.smoothedDepth += alpha * (medDepth - this.smoothedDepth);
    }
    const depth = clamp01(this.smoothedDepth);
    this.smoothedDepth = depth;

    let rep: RepUpdate["rep"];

    if (this.phase === "up") {
      if (depth <= START_DESCENT_DEPTH) {
        this.descentStartMs = null;
      } else if (this.descentStartMs === null && depth > this.prevDepth) {
        this.descentStartMs = timeMs;
      }

      if (depth >= DOWN_DEPTH) {
        this.phase = "down";
        this.peakDepth = depth;
        if (this.descentStartMs === null) {
          this.descentStartMs = timeMs;
        }
      }
    } else {
      if (depth > this.peakDepth) {
        this.peakDepth = depth;
      }
      const countThreshold = this.peakDepth * (1 - ASCENT_RETURN_FRACTION);
      if (depth <= countThreshold) {
        const secs = this.descentStartMs === null ? 0 : (timeMs - this.descentStartMs) / 1000;
        if (secs >= MIN_REP_SECS) {
          this.count += 1;
          rep = { n: this.count, secs, depth: this.peakDepth };
        }
        this.phase = "up";
        this.peakDepth = 0;
        this.descentStartMs = null;
      }
    }

    this.prevDepth = depth;
    return rep ? { phase: this.phase, depth, rep } : { phase: this.phase, depth };
  }

  private measureFrame(world: Point[]): {
    angleDeg: number;
    angleDepth: number;
    height: number;
    legLen: number;
  } | null {
    const left = readLeg(world[LEFT_HIP], world[LEFT_KNEE], world[LEFT_ANKLE]);
    const right = readLeg(world[RIGHT_HIP], world[RIGHT_KNEE], world[RIGHT_ANKLE]);

    if (!left && !right) return null;
    if (left && !right) return left;
    if (right && !left) return right;

    const l = left!;
    const r = right!;
    const totalW = l.weight + r.weight;
    const legLen = (l.legLen * l.weight + r.legLen * r.weight) / totalW;

    // When one leg bends much more than the other (walking, lunging, stepping),
    // follow the straighter leg and the lower/planted ankle so stride swings do not count.
    if (Math.abs(l.angleDeg - r.angleDeg) > MAX_LEG_DIFF_DEG) {
      const straight = l.angleDeg >= r.angleDeg ? l : r;
      return {
        angleDeg: straight.angleDeg,
        angleDepth: straight.angleDepth,
        height: Math.max(l.height, r.height),
        legLen,
      };
    }

    return {
      angleDeg: (l.angleDeg * l.weight + r.angleDeg * r.weight) / totalW,
      angleDepth: (l.angleDepth * l.weight + r.angleDepth * r.weight) / totalW,
      height: (l.height * l.weight + r.height * r.weight) / totalW,
      legLen,
    };
  }

  private computeDepth(
    sample: { angleDeg: number; angleDepth: number; height: number; legLen: number },
    dtMs: number,
  ): number {
    const baseAlpha = dtMs > 0 ? 1 - Math.exp(-dtMs / BASELINE_TAU_MS) : 0.05;

    if (this.legLen === null) {
      this.legLen = Math.max(MIN_LEG_LEN_M, sample.legLen);
    } else {
      this.legLen += baseAlpha * (Math.max(MIN_LEG_LEN_M, sample.legLen) - this.legLen);
    }

    if (sample.angleDeg >= BASELINE_STAND_DEG) {
      if (this.standingH === null || sample.height > this.standingH) {
        this.standingH = sample.height;
      } else {
        this.standingH += baseAlpha * (sample.height - this.standingH);
      }
    } else if (this.standingH === null) {
      this.standingH = this.legLen;
    }

    const drop = Math.max(0, this.standingH - sample.height);
    const dropDepth = clamp01(drop / (this.legLen * PARALLEL_DROP_RATIO));

    return clamp01(ANGLE_WEIGHT * sample.angleDepth + DROP_WEIGHT * dropDepth);
  }
}
