export interface Entry { at: number; kg: number; reps: number }

const KEY = "gym-log";
const MAX = 500;

const isEntry = (e: unknown): e is Entry => typeof e === "object" && e !== null
  && (["at", "kg", "reps"] as const).every((k) => Number.isFinite((e as Record<string, unknown>)[k]));

/** The workout log. It is kept only in this browser, newest last. */
export class WorkoutLog {
  private readonly store: Pick<Storage, "getItem" | "setItem">;
  constructor(store: Pick<Storage, "getItem" | "setItem">) { this.store = store; }

  all(): Entry[] {
    try {
      const saved: unknown = JSON.parse(this.store.getItem(KEY) ?? "[]");
      return Array.isArray(saved) ? saved.filter(isEntry) : [];
    } catch {
      return [];
    }
  }
  today(now: number): Entry[] {
    const day = new Date(now).toDateString();
    return this.all().filter((e) => new Date(e.at).toDateString() === day);
  }
  add(entry: Entry): boolean { return this.save([...this.all(), entry].slice(-MAX)); }
  remove(at: number): boolean { return this.save(this.all().filter((e) => e.at !== at)); }

  /** False when the browser refuses, as with storage turned off or full. */
  private save(entries: Entry[]): boolean {
    try {
      this.store.setItem(KEY, JSON.stringify(entries));
      return true;
    } catch {
      return false;
    }
  }
}
