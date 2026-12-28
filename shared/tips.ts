import { PHRASES } from "./phrases";
import type { CardEvent, Lang, Tip } from "./types";

/** Most points for each part of the score. They add up to 100. */
export const MAX = { depth: 35, control: 25, tempo: 20, finish: 20 } as const;

const OWN: Record<Lang, Record<"tempo" | "finish" | "more", string>> = {
  "hi-IN": {
    tempo: "हर रेप एक जैसी रफ़्तार से!",
    finish: "सारे रेप पूरे कीजिए!",
    more: "थोड़े रेप और बढ़ाइए!",
  },
};
/** The fixed line for a tip. Posture tips use the same words as the corrections during the set. */
export const tipText = (tip: Tip, lang: Lang): string =>
  tip === "tempo" || tip === "finish" || tip === "more" ? OWN[lang][tip] : PHRASES[lang][tip];

/** How good a part was on the reps that were done, 0-100. The points also shrink when reps are missing. */
export const quality = (c: CardEvent, part: "depth" | "control" | "tempo") =>
  Math.min(100, Math.round((100 * c[part] * c.target) / (MAX[part] * c.reps)));

const GOOD = 90; // from here up a part is not worth a tip

/** The tips this set's numbers support, so a model can never pick a fault that was not seen. */
export function tipsFor(c: CardEvent): Tip[] {
  const tips: Tip[] = (["knees", "lean", "drop"] as const).filter((f) => c.faults[f] > 0);
  if (c.faults.shallow > 0 || quality(c, "depth") < GOOD) tips.push("shallow");
  if (c.reps >= 3 && quality(c, "tempo") < GOOD) tips.push("tempo"); // fewer reps get a neutral tempo score
  if (c.reps < c.target) tips.push("finish");
  else if (c.fix === null) tips.push("more");
  return tips;
}
