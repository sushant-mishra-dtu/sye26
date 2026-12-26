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
  total: number; // 0-100
  best: "depth" | "control" | "tempo" | "finish";
  fix: "shallow" | "lean" | "knees" | "drop" | null;
}

/** What the server answers after listening to one short clip. */
export interface Heard {
  command: Command | null;
  text: string; // what Saaras wrote, cut short; shown only with ?debug
}
