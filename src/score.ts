import { MAX } from "../shared/tips";
import type { CardEvent, Lang } from "../shared/types";
import type { Fault, RepForm } from "./form";

export interface Card {
  total: number;
  depth: number;
  control: number;
  tempo: number;
  finish: number;
  best: "depth" | "control" | "tempo" | "finish";
  fix: Fault | null;
}

const { depth: MAX_DEPTH, control: MAX_CONTROL, tempo: MAX_TEMPO, finish: MAX_FINISH } = MAX;

const MIN_TEMPO_REPS = 3; // Need at least 3 reps before measuring pace variation.
const NEUTRAL_TEMPO_FRAC = 0.75; // Neutral tempo fraction when fewer than 3 reps are logged.
const TEMPO_STEADY_CV = 0.1; // Coefficient of variation <= 10% earns full tempo score.
const TEMPO_UNSTEADY_CV = 0.45; // Coefficient of variation >= 45% earns zero tempo score.

const MIN_FIX_REPS = 2; // A fault needs at least 2 reps (or 1/3 of the set) to become the fix.
const FAULTY_CONTROL = 0.4; // A rep with a posture fault keeps this share of its control points.
const FIX_ORDER: readonly Fault[] = ["knees", "lean", "drop", "shallow"]; // Tie-break order.

function clamp01(v: number): number {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

/** True if the posture was fine. A shallow rep already loses depth points, a drop loses speed points. */
const posture = (form: RepForm) => !form.faults.includes("lean") && !form.faults.includes("knees");

function tempoFraction(secs: number[]): number {
  if (secs.length < MIN_TEMPO_REPS) return NEUTRAL_TEMPO_FRAC;
  const mean = secs.reduce((s, x) => s + x, 0) / secs.length;
  if (mean <= 0) return 0;
  const variance = secs.reduce((s, x) => s + (x - mean) ** 2, 0) / secs.length;
  const cv = Math.sqrt(variance) / mean;
  return clamp01((TEMPO_UNSTEADY_CV - cv) / (TEMPO_UNSTEADY_CV - TEMPO_STEADY_CV));
}

function pickFix(reps: { form: RepForm }[]): Fault | null {
  const counts = new Map<Fault, number>();
  for (const r of reps) {
    for (const f of new Set(r.form.faults)) {
      counts.set(f, (counts.get(f) ?? 0) + 1);
    }
  }

  let bestFault: Fault | null = null;
  let bestCount = 0;
  for (const f of FIX_ORDER) {
    const c = counts.get(f) ?? 0;
    if (c > bestCount) {
      bestCount = c;
      bestFault = f;
    }
  }

  if (bestFault === null) return null;
  return bestCount >= MIN_FIX_REPS || bestCount * 3 >= reps.length ? bestFault : null;
}

export function scoreSet(
  reps: { secs: number; depth: number; form: RepForm }[],
  target: number,
): Card {
  if (reps.length === 0 || target <= 0) {
    return { total: 0, depth: 0, control: 0, tempo: 0, finish: 0, best: "depth", fix: null };
  }

  const completion = clamp01(reps.length / target);
  const depthFrac = reps.reduce((s, r) => s + clamp01(r.depth), 0) / reps.length;
  const controlFrac = reps.reduce((s, r) => s + clamp01(r.form.control) * (posture(r.form) ? 1 : FAULTY_CONTROL), 0) / reps.length;
  const tempoFrac = tempoFraction(reps.map((r) => r.secs));

  const depth = Math.round(MAX_DEPTH * depthFrac * completion);
  const control = Math.round(MAX_CONTROL * controlFrac * completion);
  const tempo = Math.round(MAX_TEMPO * tempoFrac * completion);
  const finish = Math.round(MAX_FINISH * completion);
  const total = depth + control + tempo + finish;

  const scores: Array<{ key: Card["best"]; frac: number }> = [
    { key: "depth", frac: depth / MAX_DEPTH },
    { key: "control", frac: control / MAX_CONTROL },
    { key: "tempo", frac: tempo / MAX_TEMPO },
    { key: "finish", frac: finish / MAX_FINISH },
  ];
  let best: Card["best"] = scores[0].key;
  let bestFrac = scores[0].frac;
  for (let i = 1; i < scores.length; i++) {
    if (scores[i].frac > bestFrac) {
      bestFrac = scores[i].frac;
      best = scores[i].key;
    }
  }

  return { total, depth, control, tempo, finish, best, fix: pickFix(reps) };
}

/** The set as the server needs it: the score, and how many reps had each fault. Needs at least one rep. */
export function cardEvent(reps: { secs: number; depth: number; form: RepForm }[], target: number, lang: Lang): CardEvent {
  const faults = { shallow: 0, lean: 0, knees: 0, drop: 0 };
  for (const r of reps) for (const f of new Set(r.form.faults)) faults[f]++;
  return { lang, ...scoreSet(reps, target), reps: reps.length, target, faults };
}
