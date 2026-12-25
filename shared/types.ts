export type Lang = "hi-IN"; // more languages are added in step 4
export type Exercise = "squat";

/** What the phone tells the server about one rep. Numbers and fixed words only, never free text. */
export interface RepEvent {
  lang: Lang;
  exercise: Exercise;
  rep: number;      // 1-50
  target: number;   // 1-50
  secs: number;     // time this rep took
  depth: number;    // 0 = barely moved, 1 = thighs level with the floor or lower
  trend: "faster" | "steady" | "slower";
}

/** 21 -> "n21"; the shouts are listed in phrases.ts */
export type PhraseId = string;
