import { describe, expect, it } from "vitest";
import { SquatCounter, type Point } from "../src/reps";

const THIGH_LEN = 0.43;
const SHIN_LEN = 0.43;
const HIP_HALF_WIDTH = 0.1;

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function emptyPose(): Point[] {
  return Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
}

function rotateY(p: Point, yawRad: number): Point {
  const c = Math.cos(yawRad);
  const s = Math.sin(yawRad);
  return {
    x: p.x * c + p.z * s,
    y: p.y,
    z: -p.x * s + p.z * c,
    visibility: p.visibility,
  };
}

/**
 * Generates a 33-landmark world pose from thigh and shin flexion angles.
 * Angles are in degrees from vertical: thigh bends backward, shin leans forward.
 */
function poseFromAngles(opts: {
  leftThighDeg: number;
  leftShinDeg: number;
  rightThighDeg: number;
  rightShinDeg: number;
  yawDeg?: number;
  noiseM?: number;
  rng?: () => number;
  leftVis?: number;
  rightVis?: number;
  hipDropOffset?: number;
}): Point[] {
  const {
    leftThighDeg,
    leftShinDeg,
    rightThighDeg,
    rightShinDeg,
    yawDeg = 0,
    noiseM = 0,
    rng = Math.random,
    leftVis = 0.95,
    rightVis = 0.95,
    hipDropOffset = 0,
  } = opts;

  const legPoints = (side: number, thighDeg: number, shinDeg: number, vis: number) => {
    const tRad = (thighDeg * Math.PI) / 180;
    const sRad = (shinDeg * Math.PI) / 180;
    const x = side * HIP_HALF_WIDTH;
    const ankle: Point = { x, y: 0, z: 0, visibility: vis };
    const knee: Point = {
      x,
      y: ankle.y - SHIN_LEN * Math.cos(sRad),
      z: ankle.z + SHIN_LEN * Math.sin(sRad),
      visibility: vis,
    };
    const hip: Point = {
      x,
      y: knee.y - THIGH_LEN * Math.cos(tRad),
      z: knee.z - THIGH_LEN * Math.sin(tRad),
      visibility: vis,
    };
    return { hip, knee, ankle };
  };

  const left = legPoints(-1, leftThighDeg, leftShinDeg, leftVis);
  const right = legPoints(1, rightThighDeg, rightShinDeg, rightVis);

  // Shift origin to midpoint of hips (matches MediaPipe worldLandmarks).
  const midY = (left.hip.y + right.hip.y) / 2 - hipDropOffset;
  const midZ = (left.hip.z + right.hip.z) / 2;
  const yawRad = (yawDeg * Math.PI) / 180;
  const jitter = () => (noiseM > 0 ? (rng() * 2 - 1) * noiseM : 0);

  const transform = (p: Point): Point => {
    const shifted: Point = { x: p.x, y: p.y - midY, z: p.z - midZ, visibility: p.visibility };
    const rot = rotateY(shifted, yawRad);
    return {
      x: rot.x + jitter(),
      y: rot.y + jitter(),
      z: rot.z + jitter(),
      visibility: rot.visibility,
    };
  };

  const pose = emptyPose();
  pose[23] = transform(left.hip);
  pose[25] = transform(left.knee);
  pose[27] = transform(left.ankle);
  pose[24] = transform(right.hip);
  pose[26] = transform(right.knee);
  pose[28] = transform(right.ankle);
  return pose;
}

/** Squat progress p in [0, 1]: 0 = standing straight, 1 = thighs parallel to the floor. */
function squatPose(
  p: number,
  opts: { yawDeg?: number; noiseM?: number; rng?: () => number; leftVis?: number; rightVis?: number } = {},
): Point[] {
  const thighDeg = 90 * p;
  const shinDeg = 15 * p;
  return poseFromAngles({
    leftThighDeg: thighDeg,
    leftShinDeg: shinDeg,
    rightThighDeg: thighDeg,
    rightShinDeg: shinDeg,
    ...opts,
  });
}

/** Smooth raised-cosine squat wave from 0 -> peak -> 0. */
function runReps(
  counter: SquatCounter,
  opts: {
    reps: number;
    repMs: number;
    fps: number;
    yawDeg?: number;
    peak?: number;
    noiseM?: number;
    pauseMs?: number;
    restMs?: number;
    startMs?: number;
    seed?: number;
    leftVis?: number;
    rightVis?: number;
  },
) {
  const {
    reps,
    repMs,
    fps,
    yawDeg = 0,
    peak = 1,
    noiseM = 0,
    pauseMs = 0,
    restMs = 200,
    startMs = 0,
    seed = 42,
    leftVis = 0.95,
    rightVis = 0.95,
  } = opts;

  const dt = 1000 / fps;
  const rng = makeRng(seed);
  const events: Array<{ n: number; secs: number; depth: number; timeMs: number; repEndMs: number }> = [];

  let t = startMs;
  // Warm up with a few standing frames so the baseline locks in.
  for (let i = 0; i < Math.ceil(fps * 0.3); i++) {
    counter.update(squatPose(0, { yawDeg, noiseM, rng, leftVis, rightVis }), t);
    t += dt;
  }

  for (let r = 0; r < reps; r++) {
    const downMs = repMs / 2;
    const upMs = repMs / 2;
    const totalMs = downMs + pauseMs + upMs;
    const repStart = t;
    const repEndMs = repStart + totalMs;

    for (let elapsed = 0; elapsed <= totalMs; elapsed += dt) {
      let p: number;
      if (elapsed < downMs) {
        p = 0.5 * (1 - Math.cos((Math.PI * elapsed) / downMs));
      } else if (elapsed < downMs + pauseMs) {
        p = 1;
      } else {
        const upElapsed = elapsed - downMs - pauseMs;
        p = 0.5 * (1 + Math.cos((Math.PI * upElapsed) / upMs));
      }
      const res = counter.update(squatPose(p * peak, { yawDeg, noiseM, rng, leftVis, rightVis }), t);
      if (res.rep) {
        events.push({ ...res.rep, timeMs: t, repEndMs });
      }
      t += dt;
    }

    for (let elapsed = 0; elapsed < restMs; elapsed += dt) {
      const res = counter.update(squatPose(0, { yawDeg, noiseM, rng, leftVis, rightVis }), t);
      if (res.rep) {
        events.push({ ...res.rep, timeMs: t, repEndMs });
      }
      t += dt;
    }
  }

  return events;
}

describe("SquatCounter", () => {
  it.each([
    { view: "front", yawDeg: 0, fps: 15 },
    { view: "front", yawDeg: 0, fps: 30 },
    { view: "side", yawDeg: 90, fps: 15 },
    { view: "side", yawDeg: 90, fps: 30 },
    { view: "45deg", yawDeg: 45, fps: 30 },
  ])("counts 10 clean reps from $view at $fps fps", ({ yawDeg, fps }) => {
    const counter = new SquatCounter();
    const events = runReps(counter, { reps: 10, repMs: 1800, fps, yawDeg });

    expect(events).toHaveLength(10);
    expect(events.map((e) => e.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const e of events) {
      expect(e.depth).toBeGreaterThan(0.9);
      expect(e.secs).toBeGreaterThan(1.0);
      expect(e.secs).toBeLessThan(2.0);
    }
  });

  it("counts cleanly before full standing (on the way up)", () => {
    const counter = new SquatCounter();
    const events = runReps(counter, { reps: 5, repMs: 2000, fps: 30, yawDeg: 0 });

    expect(events).toHaveLength(5);
    for (const e of events) {
      const leadMs = e.repEndMs - e.timeMs;
      // With a 1000 ms ascent, passing 70% back to standing lands hundreds of ms before full lockout.
      expect(leadMs).toBeGreaterThan(200);
      expect(leadMs).toBeLessThan(650);
    }
  });

  it("handles 2 cm landmark noise across 10 reps", () => {
    const counter = new SquatCounter();
    const events = runReps(counter, { reps: 10, repMs: 1800, fps: 30, yawDeg: 0, noiseM: 0.02, seed: 7 });

    expect(events).toHaveLength(10);
    expect(events.map((e) => e.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const e of events) {
      expect(e.depth).toBeGreaterThan(0.85);
    }
  });

  it("counts slow reps and valid fast reps, ignores reps faster than 0.6 s", () => {
    const slowCounter = new SquatCounter();
    const slow = runReps(slowCounter, { reps: 3, repMs: 4500, fps: 30, yawDeg: 45 });
    expect(slow).toHaveLength(3);
    expect(slow[0].secs).toBeGreaterThan(2.8);

    const fastCounter = new SquatCounter();
    const fast = runReps(fastCounter, { reps: 3, repMs: 1000, fps: 30, yawDeg: 0 });
    expect(fast).toHaveLength(3);
    for (const e of fast) {
      expect(e.secs).toBeGreaterThanOrEqual(0.6);
    }

    const tooFastCounter = new SquatCounter();
    const tooFast = runReps(tooFastCounter, { reps: 5, repMs: 450, fps: 30, yawDeg: 0 });
    expect(tooFast).toHaveLength(0);
  });

  it("ignores shallow dips under ~35% depth", () => {
    const counter = new SquatCounter();
    const events = runReps(counter, { reps: 6, repMs: 1600, fps: 30, yawDeg: 0, peak: 0.35 });
    expect(events).toHaveLength(0);
  });

  it("counts a rep with a long pause at the bottom only once, on the way up", () => {
    const counter = new SquatCounter();
    const events = runReps(counter, { reps: 2, repMs: 1600, pauseMs: 3000, fps: 30, yawDeg: 90 });

    expect(events).toHaveLength(2);
    for (const e of events) {
      expect(e.secs).toBeGreaterThan(3.5);
      expect(e.depth).toBeGreaterThan(0.9);
    }
  });

  it("does not count when sitting down for good", () => {
    const counter = new SquatCounter();
    const dt = 1000 / 30;
    let t = 0;
    let count = 0;

    for (let i = 0; i < 15; i++) {
      if (counter.update(squatPose(0), t).rep) count++;
      t += dt;
    }
    for (let i = 0; i < 30; i++) {
      if (counter.update(squatPose(i / 29), t).rep) count++;
      t += dt;
    }
    for (let i = 0; i < 300; i++) {
      const res = counter.update(squatPose(1), t);
      if (res.rep) count++;
      expect(res.phase).toBe("down");
      t += dt;
    }

    expect(count).toBe(0);
  });

  it("survives dropped frames and variable frame rate (12-60 fps)", () => {
    const counter = new SquatCounter();
    const rng = makeRng(99);
    const dt = 1000 / 60;
    const events: number[] = [];

    let t = 0;
    for (let i = 0; i < 20; i++) {
      counter.update(squatPose(0), t);
      t += dt;
    }

    for (let r = 0; r < 5; r++) {
      const repMs = 1800;
      for (let elapsed = 0; elapsed <= repMs; elapsed += dt) {
        // Randomly drop ~70% of frames so effective fps bounces around ~12-25 fps.
        if (rng() < 0.7) {
          t += dt;
          continue;
        }
        const p = 0.5 * (1 - Math.cos((2 * Math.PI * elapsed) / repMs));
        const res = counter.update(squatPose(p), t);
        if (res.rep) events.push(res.rep.n);
        t += dt;
      }
      for (let elapsed = 0; elapsed < 250; elapsed += dt) {
        const res = counter.update(squatPose(0), t);
        if (res.rep) events.push(res.rep.n);
        t += dt;
      }
    }

    expect(events).toEqual([1, 2, 3, 4, 5]);
  });

  it("ignores a single bad frame spike while standing or at the bottom", () => {
    const counter = new SquatCounter();
    const dt = 1000 / 30;
    let t = 0;
    let count = 0;

    // Standing with single deep glitch frame.
    for (let i = 0; i < 30; i++) {
      const frame = i === 15 ? squatPose(1) : squatPose(0);
      const res = counter.update(frame, t);
      if (res.rep) count++;
      t += dt;
    }
    expect(count).toBe(0);

    // Real rep with one glitched standing frame at the bottom.
    for (let i = 0; i < 60; i++) {
      const p = i === 30 ? 0 : 0.5 * (1 - Math.cos((2 * Math.PI * i) / 60));
      const res = counter.update(squatPose(p), t);
      if (res.rep) count++;
      t += dt;
    }
    expect(count).toBe(1);

    // Single empty frame does not reset count or flip phase immediately.
    const missed = counter.update([], t);
    expect(missed.phase).toBe("up");
  });

  it("cancels the rep in progress and keeps n when legs are unseen for over 1 s", () => {
    const counter = new SquatCounter();
    const dt = 1000 / 30;
    let t = 0;

    // Complete 2 clean reps first.
    const initial = runReps(counter, { reps: 2, repMs: 1600, fps: 30, startMs: t });
    expect(initial.map((e) => e.n)).toEqual([1, 2]);
    t = initial[1].repEndMs + 400;

    // Descend halfway into rep 3.
    for (let i = 0; i < 20; i++) {
      const p = i / 19;
      counter.update(squatPose(p), t);
      t += dt;
    }

    // Leave frame for 1.2 s.
    let lastPhase = "";
    for (let elapsed = 0; elapsed <= 1200; elapsed += dt) {
      lastPhase = counter.update([], t).phase;
      t += dt;
    }
    expect(lastPhase).toBe("unseen");

    // Return standing: cancelled rep must NOT count.
    let countAfterReturn = 0;
    for (let i = 0; i < 15; i++) {
      const res = counter.update(squatPose(0), t);
      if (res.rep) countAfterReturn++;
      t += dt;
    }
    expect(countAfterReturn).toBe(0);

    // Next completed rep continues from n = 3.
    const resumed = runReps(counter, { reps: 1, repMs: 1600, fps: 30, startMs: t });
    expect(resumed).toHaveLength(1);
    expect(resumed[0].n).toBe(3);
  });

  it.each([0, 90])("ignores walking about at yaw %d deg", (yawDeg) => {
    const counter = new SquatCounter();
    const dt = 1000 / 30;
    let t = 0;
    let count = 0;

    for (let i = 0; i < 15; i++) {
      counter.update(squatPose(0, { yawDeg }), t);
      t += dt;
    }

    // 10 seconds of alternating stride swings (legs out of phase).
    for (let elapsed = 0; elapsed < 10000; elapsed += dt) {
      const phase = (2 * Math.PI * elapsed) / 900;
      const leftSwing = Math.max(0, Math.sin(phase));
      const rightSwing = Math.max(0, -Math.sin(phase));
      const pose = poseFromAngles({
        leftThighDeg: 35 * leftSwing,
        leftShinDeg: 25 * leftSwing,
        rightThighDeg: 35 * rightSwing,
        rightShinDeg: 25 * rightSwing,
        yawDeg,
      });
      const res = counter.update(pose, t);
      if (res.rep) count++;
      t += dt;
    }

    expect(count).toBe(0);
  });

  it("weights legs by visibility when one leg is occluded", () => {
    const counter = new SquatCounter();
    const events = runReps(counter, {
      reps: 5,
      repMs: 1800,
      fps: 30,
      yawDeg: 90,
      leftVis: 0.95,
      rightVis: 0.15,
    });
    expect(events.map((e) => e.n)).toEqual([1, 2, 3, 4, 5]);
  });
});
