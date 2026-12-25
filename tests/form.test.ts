import { describe, expect, it } from "vitest";
import { FormWatcher, type Fault } from "../src/form";
import type { Point } from "../src/reps";

const THIGH_LEN = 0.43;
const SHIN_LEN = 0.43;
const TORSO_LEN = 0.5;
const HIP_HALF_WIDTH = 0.1;
const SHOULDER_HALF_WIDTH = 0.18;

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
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

function buildPose(opts: {
  p: number;
  yawDeg: number;
  torsoDeg?: number;
  shinDeg?: number;
  kneeRatio?: number;
  noiseM?: number;
  rng?: () => number;
  vis?: number;
  hipVis?: number;
  shoulderVis?: number;
}): Point[] {
  const {
    p,
    yawDeg,
    torsoDeg = 28 * p,
    shinDeg = 15 * p,
    kneeRatio = 1,
    noiseM = 0,
    rng = Math.random,
    vis = 0.95,
    hipVis = vis,
    shoulderVis = vis,
  } = opts;

  const thighRad = ((90 * p) * Math.PI) / 180;
  const shinRad = (shinDeg * Math.PI) / 180;
  const torsoRad = (torsoDeg * Math.PI) / 180;

  const ankleSepHalf = 0.18;
  const kneeSepHalf = ankleSepHalf * kneeRatio;

  const makeLeg = (side: number) => {
    const ax = side * ankleSepHalf;
    const kx = side * kneeSepHalf;
    const hx = side * HIP_HALF_WIDTH;
    const ankle: Point = { x: ax, y: 0, z: 0, visibility: vis };
    const knee: Point = {
      x: kx,
      y: ankle.y - SHIN_LEN * Math.cos(shinRad),
      z: ankle.z + SHIN_LEN * Math.sin(shinRad),
      visibility: vis,
    };
    const hip: Point = {
      x: hx,
      y: knee.y - THIGH_LEN * Math.cos(thighRad),
      z: knee.z - THIGH_LEN * Math.sin(thighRad),
      visibility: hipVis,
    };
    return { hip, knee, ankle };
  };

  const left = makeLeg(-1);
  const right = makeLeg(1);

  const midHipY = (left.hip.y + right.hip.y) / 2;
  const midHipZ = (left.hip.z + right.hip.z) / 2;

  const shY = midHipY - TORSO_LEN * Math.cos(torsoRad);
  const shZ = midHipZ + TORSO_LEN * Math.sin(torsoRad);

  const leftSh: Point = { x: -SHOULDER_HALF_WIDTH, y: shY, z: shZ, visibility: shoulderVis };
  const rightSh: Point = { x: SHOULDER_HALF_WIDTH, y: shY, z: shZ, visibility: shoulderVis };

  const yawRad = (yawDeg * Math.PI) / 180;
  const jitter = () => (noiseM > 0 ? (rng() * 2 - 1) * noiseM : 0);

  const xform = (pt: Point): Point => {
    const centered: Point = { x: pt.x, y: pt.y - midHipY, z: pt.z - midHipZ, visibility: pt.visibility };
    const r = rotateY(centered, yawRad);
    return { x: r.x + jitter(), y: r.y + jitter(), z: r.z + jitter(), visibility: r.visibility };
  };

  const world: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.9 }));
  world[11] = xform(leftSh);
  world[12] = xform(rightSh);
  world[23] = xform(left.hip);
  world[24] = xform(right.hip);
  world[25] = xform(left.knee);
  world[26] = xform(right.knee);
  world[27] = xform(left.ankle);
  world[28] = xform(right.ankle);
  return world;
}

function runRep(
  watcher: FormWatcher,
  opts: {
    yawDeg: number;
    downMs?: number;
    upMs?: number;
    peak?: number;
    fps?: number;
    noiseM?: number;
    seed?: number;
    torsoAt?: (p: number, rising: boolean) => number;
    kneeRatioAt?: (p: number, rising: boolean) => number;
  },
) {
  const {
    yawDeg,
    downMs = 900,
    upMs = 900,
    peak = 1,
    fps = 30,
    noiseM = 0,
    seed = 11,
    torsoAt = (p) => 28 * p,
    kneeRatioAt = () => 1,
  } = opts;

  const dt = 1000 / fps;
  const rng = makeRng(seed);
  const called: Fault[] = [];
  let t = 0;

  // Brief standing warmup so view settles cleanly.
  for (let i = 0; i < 6; i++) {
    const f = watcher.update(buildPose({ p: 0, yawDeg, noiseM, rng }), t, 0);
    if (f) called.push(f);
    t += dt;
  }

  const totalMs = downMs + upMs;
  for (let elapsed = 0; elapsed <= totalMs; elapsed += dt) {
    const rising = elapsed > downMs;
    const p = rising
      ? peak * 0.5 * (1 + Math.cos((Math.PI * (elapsed - downMs)) / upMs))
      : peak * 0.5 * (1 - Math.cos((Math.PI * elapsed) / downMs));
    const pose = buildPose({
      p,
      yawDeg,
      torsoDeg: torsoAt(p, rising),
      kneeRatio: kneeRatioAt(p, rising),
      noiseM,
      rng,
    });
    const f = watcher.update(pose, t, p);
    if (f) called.push(f);
    t += dt;
  }

  const form = watcher.finishRep({ secs: totalMs / 1000, depth: peak });
  return { called, form };
}

describe("FormWatcher", () => {
  it("reports no faults on clean side, front, and angled squats", () => {
    for (const [yawDeg, view] of [
      [90, "side"],
      [0, "front"],
      [45, "angled"],
    ] as const) {
      const watcher = new FormWatcher();
      const { called, form } = runRep(watcher, { yawDeg });
      expect(form.view).toBe(view);
      expect(form.faults).toEqual([]);
      expect(called).toEqual([]);
      expect(form.control).toBeGreaterThan(0.8);
      if (view === "front") {
        expect(form.leanDeg).toBeNull();
        expect(form.kneeRatio).not.toBeNull();
      } else {
        expect(form.leanDeg).not.toBeNull();
        expect(form.kneeRatio).toBeNull();
      }
    }
  });

  it("catches excessive lean in side and angled views, never in front view", () => {
    for (const yawDeg of [90, 45]) {
      const watcher = new FormWatcher();
      const { called, form } = runRep(watcher, {
        yawDeg,
        torsoAt: (p) => 70 * p,
      });
      expect(form.faults).toContain("lean");
      expect(called).toEqual(["lean"]);
      expect(form.leanDeg).toBeGreaterThan(55);
    }

    const frontWatcher = new FormWatcher();
    const front = runRep(frontWatcher, {
      yawDeg: 0,
      torsoAt: (p) => 70 * p,
    });
    expect(front.form.view).toBe("front");
    expect(front.form.faults).not.toContain("lean");
    expect(front.form.leanDeg).toBeNull();
    expect(front.called).toEqual([]);
  });

  it("catches knee valgus while rising in front view, never in side or angled views", () => {
    const frontWatcher = new FormWatcher();
    const front = runRep(frontWatcher, {
      yawDeg: 0,
      kneeRatioAt: (_p, rising) => (rising ? 0.55 : 1),
    });
    expect(front.form.view).toBe("front");
    expect(front.form.faults).toContain("knees");
    expect(front.called).toEqual(["knees"]);
    expect(front.form.kneeRatio).toBeLessThan(0.7);

    for (const yawDeg of [90, 45]) {
      const watcher = new FormWatcher();
      const res = runRep(watcher, {
        yawDeg,
        kneeRatioAt: (_p, rising) => (rising ? 0.55 : 1),
      });
      expect(res.form.faults).not.toContain("knees");
      expect(res.form.kneeRatio).toBeNull();
      expect(res.called).toEqual([]);
    }
  });

  it("catches a fast uncontrolled drop and lowers control score", () => {
    const watcher = new FormWatcher();
    const { called, form } = runRep(watcher, {
      yawDeg: 90,
      downMs: 300,
      upMs: 900,
    });
    expect(form.faults).toContain("drop");
    expect(called).toEqual(["drop"]);
    expect(form.control).toBeLessThan(0.4);
  });

  it("reports shallow only in finishRep, never from update", () => {
    const watcher = new FormWatcher();
    const { called, form } = runRep(watcher, { yawDeg: 0, peak: 0.55 });
    expect(called).toEqual([]);
    expect(form.faults).toEqual(["shallow"]);
  });

  it("calls at most one fault per rep from update", () => {
    const watcher = new FormWatcher();
    const { called, form } = runRep(watcher, {
      yawDeg: 90,
      downMs: 280,
      upMs: 900,
      torsoAt: (p) => 75 * p,
    });
    expect(called).toHaveLength(1);
    expect(form.faults).toContain("drop");
    expect(form.faults).toContain("lean");
  });

  it("produces no false faults under 2 cm noise in front and side views", () => {
    for (const yawDeg of [0, 90]) {
      const watcher = new FormWatcher();
      for (let r = 0; r < 5; r++) {
        const { called, form } = runRep(watcher, { yawDeg, noiseM: 0.02, seed: 100 + r });
        expect(called).toEqual([]);
        expect(form.faults).toEqual([]);
      }
    }
  });

  it("ignores low-visibility joints near the bottom", () => {
    const watcher = new FormWatcher();
    const dt = 1000 / 30;
    let t = 0;
    const called: Fault[] = [];

    for (let i = 0; i < 60; i++) {
      const p = 0.5 * (1 - Math.cos((2 * Math.PI * i) / 60));
      const pose = buildPose({ p, yawDeg: 90, torsoDeg: 80 * p, shoulderVis: 0.2 });
      const f = watcher.update(pose, t, p);
      if (f) called.push(f);
      t += dt;
    }

    const form = watcher.finishRep({ secs: 2, depth: 1 });
    expect(called).toEqual([]);
    expect(form.faults).toEqual([]);
    expect(form.leanDeg).toBeNull();
  });

  it("ignores a brief single-frame lean spike even when fully visible", () => {
    const watcher = new FormWatcher();
    const dt = 1000 / 30;
    let t = 0;
    const called: Fault[] = [];

    for (let i = 0; i < 60; i++) {
      const p = 0.5 * (1 - Math.cos((2 * Math.PI * i) / 60));
      const badLean = i === 30 ? 85 : 25 * p;
      const f = watcher.update(buildPose({ p, yawDeg: 90, torsoDeg: badLean }), t, p);
      if (f) called.push(f);
      t += dt;
    }

    const form = watcher.finishRep({ secs: 2, depth: 1 });
    expect(called).toEqual([]);
    expect(form.faults).toEqual([]);
  });

  it("caps frame gap hold time so a single dropped-frame jump cannot trigger a fault", () => {
    const watcher = new FormWatcher();
    const f1 = watcher.update(buildPose({ p: 0.8, yawDeg: 90, torsoDeg: 75 }), 0, 0.8);
    const f2 = watcher.update(buildPose({ p: 0.8, yawDeg: 90, torsoDeg: 75 }), 500, 0.8);
    expect(f1).toBeNull();
    expect(f2).toBeNull();
    expect(watcher.finishRep({ secs: 0.5, depth: 0.8 }).faults).not.toContain("lean");
  });
});

describe("frame rate", () => {
  /** One squat with a one-second descent, seen at the given frame gap. */
  const squat = (gapMs: number, descentMs = 1000) => {
    const watcher = new FormWatcher();
    const called: Fault[] = [];
    for (let t = 0; t <= descentMs * 2; t += gapMs) {
      const p = (1 - Math.cos((Math.PI * t) / descentMs)) / 2;
      const fault = watcher.update(buildPose({ p, yawDeg: 90 }), t, p);
      if (fault) called.push(fault);
    }
    return { called, form: watcher.finishRep({ secs: (descentMs * 2) / 1000, depth: 1 }) };
  };

  it("gives a normal one-second descent good marks at 12 to 30 fps", () => {
    for (const gap of [33, 50, 80]) {
      const { called, form } = squat(gap);
      expect(called).toEqual([]);
      expect(form.control).toBeGreaterThan(0.85);
    }
  });

  it("does not judge speed on a phone that is too slow", () => {
    for (const descent of [400, 1000]) {
      const { called, form } = squat(125, descent);
      expect(called).toEqual([]);
      expect(form.control).toBe(0.75);
    }
  });

  it("does not take a stalled video that jumps ahead for a drop", () => {
    const watcher = new FormWatcher();
    const depths = [0, 0, 0, 0, 0.7, 0.72, 0.74, 0.76, 0.78, 0.8, 0.8];
    expect(depths.map((d, i) => watcher.update(buildPose({ p: d, yawDeg: 90 }), i * 33, d)).filter(Boolean)).toEqual([]);
  });
});
