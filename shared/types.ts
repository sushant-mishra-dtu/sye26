import type { Command } from "./commands";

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

/** What the server needs to read the player card out after a set. */
export interface CardEvent {
  lang: Lang;
  total: number; // 0-100, the sum of the next four
  depth: number;   // 0-35
  control: number; // 0-25
  tempo: number;   // 0-20
  finish: number;  // 0-20
  reps: number;    // 1-50, at most the target
  target: number;  // 1-50
  best: "depth" | "control" | "tempo" | "finish";
  fix: PostureFault | null;             // the app's own tip
  faults: Record<PostureFault, number>; // how many reps had each fault
}
export type PostureFault = "shallow" | "lean" | "knees" | "drop";

/** The one thing to work on in the next set. Each has a fixed line in tips.ts. */
export type Tip = PostureFault | "tempo" | "finish" | "more";

/** What the server answers after listening to one short clip. */
export interface Heard {
  command: Command | null;
  text: string; // what Saaras wrote, cut short; shown only with ?debug
}
