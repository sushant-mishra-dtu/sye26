import { describe, expect, it } from "vitest";
import type { Fault, RepForm, View } from "../src/form";
import { scoreSet } from "../src/score";

function makeRep(opts: {
  secs?: number;
  depth?: number;
  control?: number;
  faults?: Fault[];
  view?: View;
}): { secs: number; depth: number; form: RepForm } {
  return {
    secs: opts.secs ?? 1.8,
    depth: opts.depth ?? 1,
    form: {
      view: opts.view ?? "front",
      faults: opts.faults ?? [],
      leanDeg: null,
      kneeRatio: 1,
      control: opts.control ?? 1,
    },
  };
}

describe("scoreSet", () => {
  it("gives 0 for an empty set", () => {
    expect(scoreSet([], 10)).toEqual({
      total: 0,
      depth: 0,
      control: 0,
      tempo: 0,
      finish: 0,
      best: "depth",
      fix: null,
    });
  });

  it("scores a perfect complete set 100 with parts summing exactly", () => {
    const reps = Array.from({ length: 10 }, () => makeRep({ secs: 1.8, depth: 1, control: 1 }));
    const card = scoreSet(reps, 10);
    expect(card.total).toBe(100);
    expect(card.depth).toBe(35);
    expect(card.control).toBe(25);
    expect(card.tempo).toBe(20);
    expect(card.finish).toBe(20);
    expect(card.total).toBe(card.depth + card.control + card.tempo + card.finish);
    expect(card.fix).toBeNull();
  });

  it("prevents 1 perfect rep of 10 from scoring high", () => {
    const card = scoreSet([makeRep({ secs: 1.8, depth: 1, control: 1 })], 10);
    expect(card.total).toBeLessThan(20);
    expect(card.total).toBe(card.depth + card.control + card.tempo + card.finish);
  });

  it("uses neutral tempo when fewer than 3 reps are logged", () => {
    const reps = [makeRep({ secs: 1.0 }), makeRep({ secs: 3.0 })];
    const card = scoreSet(reps, 2);
    expect(card.tempo).toBe(15);
    expect(card.total).toBe(95);
    expect(card.total).toBe(card.depth + card.control + card.tempo + card.finish);
  });

  it("penalizes wildly inconsistent tempo across 3+ reps", () => {
    const reps = [
      makeRep({ secs: 0.9 }),
      makeRep({ secs: 3.8 }),
      makeRep({ secs: 1.0 }),
      makeRep({ secs: 3.5 }),
    ];
    const card = scoreSet(reps, 4);
    expect(card.tempo).toBe(0);
    expect(card.best).toBe("depth");
    expect(card.total).toBe(card.depth + card.control + card.tempo + card.finish);
  });

  it("caps extra reps past target at 100", () => {
    const reps = Array.from({ length: 12 }, () => makeRep({ secs: 1.5, depth: 1, control: 1 }));
    const card = scoreSet(reps, 10);
    expect(card.total).toBe(100);
    expect(card.finish).toBe(20);
  });

  it("selects fix only when a fault hits at least 2 reps or a third of the set", () => {
    // 1 fault in 6 reps -> below both 2 and 6/3=2.
    const oneOfSix = Array.from({ length: 6 }, (_, i) =>
      makeRep({ faults: i === 0 ? ["shallow"] : [] }),
    );
    expect(scoreSet(oneOfSix, 6).fix).toBeNull();

    // 2 faults in 10 reps -> hits 2 reps.
    const twoOfTen = Array.from({ length: 10 }, (_, i) =>
      makeRep({ faults: i < 2 ? ["lean"] : [] }),
    );
    expect(scoreSet(twoOfTen, 10).fix).toBe("lean");

    // 1 fault in 3 reps -> hits a third of the set.
    const oneOfThree = [makeRep({ faults: ["knees"] }), makeRep({}), makeRep({})];
    expect(scoreSet(oneOfThree, 3).fix).toBe("knees");

    // Most frequent fault wins.
    const mixed = [
      makeRep({ faults: ["lean"] }),
      makeRep({ faults: ["lean"] }),
      makeRep({ faults: ["shallow"] }),
      makeRep({ faults: ["shallow"] }),
      makeRep({ faults: ["shallow"] }),
    ];
    expect(scoreSet(mixed, 5).fix).toBe("shallow");
  });

  it("picks best category by highest fraction of its max", () => {
    const reps = Array.from({ length: 5 }, () => makeRep({ depth: 0.5, control: 0.5, secs: 1.8 }));
    const card = scoreSet(reps, 5);
    expect(card.best).toBe("tempo");
    expect(card.total).toBe(card.depth + card.control + card.tempo + card.finish);
  });
});

describe("posture", () => {
  it("costs control points on the reps with a posture fault, and nothing else", () => {
    const rep = (faults: ("lean" | "knees")[]) =>
      ({ secs: 2, depth: 1, form: { view: "side" as const, faults, leanDeg: null, kneeRatio: null, control: 1 } });
    const clean = scoreSet(Array.from({ length: 6 }, () => rep([])), 6);
    const bent = scoreSet(Array.from({ length: 6 }, () => rep(["lean"])), 6);
    expect(clean.total).toBe(100);
    expect(bent).toMatchObject({ total: 85, control: 10, fix: "lean" });
    expect(bent.best).not.toBe("control");
  });
});
