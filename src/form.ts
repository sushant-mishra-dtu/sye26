import type { Point } from "./reps";

export type View = "side" | "front" | "angled";
export type Fault = "shallow" | "lean" | "knees" | "drop";

export interface RepForm {
  view: View;
  faults: Fault[];
  leanDeg: number | null;
  kneeRatio: number | null;
  control: number;
}

// MediaPipe pose landmark indices needed for torso and leg geometry.
const LEFT_SHOULDER = 11;
const RIGHT_SHOULDER = 12;
const LEFT_HIP = 23;
const RIGHT_HIP = 24;
const LEFT_KNEE = 25;
const RIGHT_KNEE = 26;
const LEFT_ANKLE = 27;
const RIGHT_ANKLE = 28;
const MIN_LANDMARKS = RIGHT_ANKLE + 1; // Need indices through 28 for shoulders and legs.

const MIN_VISIBILITY = 0.5; // Ignore low-confidence or occluded landmarks.
const MIN_LINE_SPAN_M = 0.05; // Ignore degenerate left-right pairs when estimating camera view.
const MIN_TORSO_LEN_M = 0.25; // Reject collapsed hip-to-shoulder segments.
const MIN_SHIN_LEN_M = 0.15; // Reject collapsed ankle-to-knee segments.
const MIN_ANKLE_SEP_M = 0.12; // Skip knee ratio when feet are too close for a stable division.

const FRONT_MAX_DEG = 25; // Body line within 25 deg of camera plane reads as front view.
const SIDE_MIN_DEG = 65; // Body line past 65 deg from camera plane reads as side view.
const VIEW_HYSTERESIS_DEG = 5; // Prevent view flickering near front/angled or side/angled borders.
const VIEW_TAU_MS = 400; // Slow view smoothing so camera angle stays steady mid-rep.

const MAX_DT_MS = 100; // Cap per-frame hold contribution so gaps cannot trigger faults alone.
const METRIC_TAU_MS = 80; // Smooth lean and knee ratio to suppress 2 cm landmark jitter.
const VEL_TAU_MS = 70; // Smooth depth velocity so noise does not look like a fast drop.

const LEAN_MIN_DEPTH = 0.5; // Only judge torso lean in the lower half of the squat.
const MAX_LEAN_EXCESS_DEG = 35; // Flag torso leaning over 35 deg further forward than the shins.
const LEAN_HOLD_MS = 150; // Excessive lean must persist across frames before flagging.

const RISE_MIN_PEAK_DEPTH = 0.45; // Ignore knee wobble on shallow dips or standing sway.
const RISE_DROP_MARGIN = 0.04; // Require moving past the bottom turn before judging ascent knees.
const KNEE_MIN_DEPTH = 0.2; // Stop judging knees once nearly back to standing.
const KNEE_CAVE_RATIO = 0.72; // Flag clear inward knee collapse below 72% of ankle separation.
const KNEE_HOLD_MS = 150; // Knee cave must persist across frames before flagging.

const DROP_SPEED_PER_S = 3.2; // Standing to parallel in about half a second: a drop, not a descent.
const DROP_HOLD_MS = 100; // Fast descent must persist across frames before flagging.
const CONTROL_IDEAL_SPEED = 2.2; // Peak descent speed at or below this earns full speed control.
const CONTROL_FAST_SPEED = 4.2; // Peak descent speed at or above this earns zero speed control.
const ACCEL_SMOOTH_GOOD = 6.0; // Mean |dv/dt| below this counts as smooth descent (tolerates noise).
const ACCEL_SMOOTH_BAD = 18.0; // Mean |dv/dt| at or above this yields zero smoothness score.
const MAX_SPEED_GAP_MS = 90; // Below about 11 fps speed is a guess, so it is not judged.
const MAX_HUMAN_SPEED = 8; // Faster than anyone can drop: the video stalled and jumped ahead.
const MIN_SPEED_FRAMES = 5; // Fewer judged descent frames than this say nothing about control.
const NEUTRAL_CONTROL = 0.75; // Used when the phone was too slow to judge control.
const SPEED_CONTROL_WEIGHT = 0.7; // Descent speed dominates the control score.
const SMOOTH_CONTROL_WEIGHT = 0.3; // Smoothness penalizes jerky stop-start descents.

const SHALLOW_DEPTH = 0.65; // Rep peak depth below this is flagged only when the rep finishes.

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function visible(p: Point): boolean {
  return p.visibility >= MIN_VISIBILITY;
}

function ema(current: number | null, next: number, dtMs: number, tauMs: number): number {
  if (current === null || dtMs <= 0) return next;
  const alpha = 1 - Math.exp(-dtMs / tauMs);
  return current + alpha * (next - current);
}

function lineAngleDeg(a: Point, b: Point): number | null {
  if (!visible(a) || !visible(b)) return null;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  if (Math.hypot(dx, dz) < MIN_LINE_SPAN_M) return null;
  return (Math.atan2(Math.abs(dz), Math.abs(dx)) * 180) / Math.PI;
}

function midpoint(a: Point, b: Point): Point {
  return {
    x: (a.x + b.x) * 0.5,
    y: (a.y + b.y) * 0.5,
    z: (a.z + b.z) * 0.5,
    visibility: Math.min(a.visibility, b.visibility),
  };
}

function readTorsoDeg(world: Point[]): number | null {
  const ls = world[LEFT_SHOULDER];
  const rs = world[RIGHT_SHOULDER];
  const lh = world[LEFT_HIP];
  const rh = world[RIGHT_HIP];

  let shoulder: Point | null = null;
  let hip: Point | null = null;

  if (visible(ls) && visible(rs) && visible(lh) && visible(rh)) {
    shoulder = midpoint(ls, rs);
    hip = midpoint(lh, rh);
  } else if (visible(ls) && visible(lh)) {
    shoulder = ls;
    hip = lh;
  } else if (visible(rs) && visible(rh)) {
    shoulder = rs;
    hip = rh;
  } else {
    return null;
  }

  const dx = shoulder.x - hip.x;
  const dy = shoulder.y - hip.y;
  const dz = shoulder.z - hip.z;
  if (Math.hypot(dx, dy, dz) < MIN_TORSO_LEN_M) return null;

  // In MediaPipe world coordinates y grows downward, so upward vertical is hip.y - shoulder.y.
  const upY = -dy;
  const horiz = Math.hypot(dx, dz);
  return (Math.atan2(horiz, upY) * 180) / Math.PI;
}

function readShinDeg(world: Point[]): number | null {
  const legs: Array<[Point, Point]> = [
    [world[LEFT_KNEE], world[LEFT_ANKLE]],
    [world[RIGHT_KNEE], world[RIGHT_ANKLE]],
  ];
  let weightedSum = 0;
  let weightTotal = 0;

  for (const [knee, ankle] of legs) {
    const w = Math.min(knee.visibility, ankle.visibility);
    if (w < MIN_VISIBILITY) continue;
    const dx = knee.x - ankle.x;
    const dy = knee.y - ankle.y;
    const dz = knee.z - ankle.z;
    if (Math.hypot(dx, dy, dz) < MIN_SHIN_LEN_M) continue;
    const upY = -dy;
    const horiz = Math.hypot(dx, dz);
    weightedSum += ((Math.atan2(horiz, upY) * 180) / Math.PI) * w;
    weightTotal += w;
  }

  return weightTotal > 0 ? weightedSum / weightTotal : null;
}

function readKneeRatio(world: Point[]): number | null {
  const lk = world[LEFT_KNEE];
  const rk = world[RIGHT_KNEE];
  const la = world[LEFT_ANKLE];
  const ra = world[RIGHT_ANKLE];
  if (!visible(lk) || !visible(rk) || !visible(la) || !visible(ra)) return null;

  const ankleSep = Math.hypot(ra.x - la.x, ra.z - la.z);
  if (ankleSep < MIN_ANKLE_SEP_M) return null;
  const kneeSep = Math.hypot(rk.x - lk.x, rk.z - lk.z);
  return kneeSep / ankleSep;
}

export class FormWatcher {
  private view: View = "front";
  private viewAngleDeg: number | null = null;

  private lastTimeMs: number | null = null;
  private prevDepth: number | null = null;
  private smoothVel = 0;
  private prevSmoothVel: number | null = null;
  private peakDepth = 0;

  private smoothLeanDeg: number | null = null;
  private smoothKneeRatio: number | null = null;
  private maxLeanDeg: number | null = null;
  private minKneeRatio: number | null = null;

  private peakDownSpeed = 0;
  private accelSum = 0;
  private accelCount = 0;

  private leanHoldMs = 0;
  private kneeHoldMs = 0;
  private dropHoldMs = 0;

  private faults = new Set<Fault>();
  private calledFault: Fault | null = null;

  reset(): void {
    this.view = "front";
    this.viewAngleDeg = null;
    this.resetRep();
  }

  private resetRep(): void {
    this.lastTimeMs = null;
    this.prevDepth = null;
    this.smoothVel = 0;
    this.prevSmoothVel = null;
    this.peakDepth = 0;
    this.smoothLeanDeg = null;
    this.smoothKneeRatio = null;
    this.maxLeanDeg = null;
    this.minKneeRatio = null;
    this.peakDownSpeed = 0;
    this.accelSum = 0;
    this.accelCount = 0;
    this.leanHoldMs = 0;
    this.kneeHoldMs = 0;
    this.dropHoldMs = 0;
    this.faults.clear();
    this.calledFault = null;
  }

  private updateView(world: Point[], dtMs: number): void {
    const hipAngle = lineAngleDeg(world[LEFT_HIP], world[RIGHT_HIP]);
    const shoulderAngle = lineAngleDeg(world[LEFT_SHOULDER], world[RIGHT_SHOULDER]);

    let raw: number | null = null;
    if (hipAngle !== null && shoulderAngle !== null) {
      raw = (hipAngle + shoulderAngle) * 0.5;
    } else if (hipAngle !== null) {
      raw = hipAngle;
    } else if (shoulderAngle !== null) {
      raw = shoulderAngle;
    }
    if (raw === null) return;

    this.viewAngleDeg = ema(this.viewAngleDeg, raw, dtMs, VIEW_TAU_MS);
    const a = this.viewAngleDeg;

    if (this.view === "front") {
      if (a >= SIDE_MIN_DEG) this.view = "side";
      else if (a > FRONT_MAX_DEG + VIEW_HYSTERESIS_DEG) this.view = "angled";
    } else if (this.view === "side") {
      if (a <= FRONT_MAX_DEG) this.view = "front";
      else if (a < SIDE_MIN_DEG - VIEW_HYSTERESIS_DEG) this.view = "angled";
    } else {
      if (a <= FRONT_MAX_DEG) this.view = "front";
      else if (a >= SIDE_MIN_DEG) this.view = "side";
    }
  }

  private recordFault(fault: Fault): Fault | null {
    this.faults.add(fault);
    if (this.calledFault === null) {
      this.calledFault = fault;
      return fault;
    }
    return null;
  }

  update(world: Point[], timeMs: number, depth: number): Fault | null {
    if (world.length < MIN_LANDMARKS) return null;

    const dtMs = this.lastTimeMs === null ? 0 : Math.max(0, timeMs - this.lastTimeMs);
    this.lastTimeMs = timeMs;
    const holdDtMs = Math.min(dtMs, MAX_DT_MS);

    this.updateView(world, dtMs);

    if (depth > this.peakDepth) {
      this.peakDepth = depth;
    }

    let triggered: Fault | null = null;

    // Descent speed and smoothness tracking (works in every view).
    const jumped = this.prevDepth !== null && dtMs > 0 &&
      Math.abs(depth - this.prevDepth) / (dtMs / 1000) > MAX_HUMAN_SPEED;
    if (dtMs > MAX_SPEED_GAP_MS || jumped) {
      this.smoothVel = 0;
      this.prevSmoothVel = null;
      this.dropHoldMs = 0;
    } else if (this.prevDepth !== null && dtMs > 0) {
      const dtSec = dtMs / 1000;
      const rawVel = (depth - this.prevDepth) / dtSec;
      this.smoothVel = ema(this.smoothVel, rawVel, dtMs, VEL_TAU_MS);

      const descending = this.smoothVel > 0 && depth >= 0.15;
      if (descending) {
        if (this.smoothVel > this.peakDownSpeed) {
          this.peakDownSpeed = this.smoothVel;
        }
        if (this.prevSmoothVel !== null) {
          this.accelSum += Math.abs(this.smoothVel - this.prevSmoothVel) / dtSec;
          this.accelCount += 1;
        }
      }
      this.prevSmoothVel = this.smoothVel;

      if (this.smoothVel > DROP_SPEED_PER_S) {
        this.dropHoldMs += holdDtMs;
        if (this.dropHoldMs >= DROP_HOLD_MS) {
          triggered ??= this.recordFault("drop");
        }
      } else {
        this.dropHoldMs = 0;
      }
    }

    // Torso lean check near the bottom (side and angled views only).
    if (this.view !== "front" && depth >= LEAN_MIN_DEPTH) {
      const torsoDeg = readTorsoDeg(world);
      const shinDeg = readShinDeg(world);
      if (torsoDeg !== null) {
        this.smoothLeanDeg = ema(this.smoothLeanDeg, torsoDeg, dtMs, METRIC_TAU_MS);
        this.maxLeanDeg =
          this.maxLeanDeg === null ? this.smoothLeanDeg : Math.max(this.maxLeanDeg, this.smoothLeanDeg);

        if (shinDeg !== null && this.smoothLeanDeg - shinDeg > MAX_LEAN_EXCESS_DEG) {
          this.leanHoldMs += holdDtMs;
          if (this.leanHoldMs >= LEAN_HOLD_MS) {
            triggered ??= this.recordFault("lean");
          }
        } else {
          this.leanHoldMs = 0;
        }
      } else {
        this.leanHoldMs = 0;
      }
    } else {
      this.leanHoldMs = 0;
    }

    // Knee valgus check while rising (front view only).
    const rising =
      this.peakDepth >= RISE_MIN_PEAK_DEPTH &&
      depth <= this.peakDepth - RISE_DROP_MARGIN &&
      depth >= KNEE_MIN_DEPTH &&
      this.prevDepth !== null &&
      depth < this.prevDepth;

    if (this.view === "front" && rising) {
      const ratio = readKneeRatio(world);
      if (ratio !== null) {
        this.smoothKneeRatio = ema(this.smoothKneeRatio, ratio, dtMs, METRIC_TAU_MS);
        this.minKneeRatio =
          this.minKneeRatio === null
            ? this.smoothKneeRatio
            : Math.min(this.minKneeRatio, this.smoothKneeRatio);

        if (this.smoothKneeRatio < KNEE_CAVE_RATIO) {
          this.kneeHoldMs += holdDtMs;
          if (this.kneeHoldMs >= KNEE_HOLD_MS) {
            triggered ??= this.recordFault("knees");
          }
        } else {
          this.kneeHoldMs = 0;
        }
      } else {
        this.kneeHoldMs = 0;
      }
    } else {
      this.kneeHoldMs = 0;
    }

    this.prevDepth = depth;
    return triggered;
  }

  finishRep(rep: { secs: number; depth: number }): RepForm {
    const view = this.view;
    const faults = new Set(this.faults);

    if (view === "front") {
      faults.delete("lean");
    } else {
      faults.delete("knees");
    }

    if (rep.depth < SHALLOW_DEPTH) {
      faults.add("shallow");
    }

    const speedScore = clamp01(
      (CONTROL_FAST_SPEED - this.peakDownSpeed) / (CONTROL_FAST_SPEED - CONTROL_IDEAL_SPEED),
    );
    const meanAccel = this.accelCount > 0 ? this.accelSum / this.accelCount : 0;
    const smoothScore = clamp01(
      (ACCEL_SMOOTH_BAD - meanAccel) / (ACCEL_SMOOTH_BAD - ACCEL_SMOOTH_GOOD),
    );
    const control = this.accelCount < MIN_SPEED_FRAMES ? NEUTRAL_CONTROL
      : clamp01(SPEED_CONTROL_WEIGHT * speedScore + SMOOTH_CONTROL_WEIGHT * smoothScore);

    const form: RepForm = {
      view,
      faults: [...faults],
      leanDeg: view === "front" ? null : this.maxLeanDeg,
      kneeRatio: view === "front" ? this.minKneeRatio : null,
      control,
    };

    this.resetRep();
    return form;
  }
}
