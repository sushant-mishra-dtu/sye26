import { NUMBERS } from "./numbers";

/** What the app can do with something it heard. Anything else is null. */
export type Command = { do: "start" } | { do: "stop" } | { do: "log"; kg: number; reps: number };

/** Same letters however they were typed: no nukta, one kind of nasal dot, small Latin letters. */
const fold = (word: string) => word.normalize("NFD").replace(/\u093c/g, "").replace(/ँ/g, "ं").toLowerCase();

// Each spoken form, in either script, and the one word the rules below use for it.
const WORDS = new Map<string, string>();
const same = (as: string, forms: string) => forms.split(" ").forEach((f) => WORDS.set(fold(f), as));
same("next", "next नेक्स्ट नेक्सट अगला अगली अगले agla agli agle");
same("another", "दूसरा दूसरी नया नई dusra doosra naya");
same("more", "और aur");
same("set", "set सेट सैट पारी pari paari innings");
same("start", "start स्टार्ट शुरू शुरु shuru shuroo चालू chalu chaalu");
same("stop", "stop स्टॉप स्टाप रुको रुकिए रोको रोकिए रुक रोक ruko roko ruk rok बंद band खत्म khatam khatm finish");
same("bas", "बस bas bus बास"); // Saaras may hear "bas" as the English "bus"
same("do", "करो करिए कीजिए कीजिये कर करें करते करना karo kar karen karte kijiye जाओ jao");
same("over", "हो ho गया gaya हुआ hua");
same("kg", "kg kgs kilo kilos kilogram kilograms किलो किलोग्राम केजी");
same("reps", "rep reps रेप रेप्स रैप रैप्स बार baar");
same("no", "नहीं नही मत ना न nahi nahin mat not no don't");
// Said around a command without changing it.
same("", "ok okay ओके अरे are भाई bhai यार yaar please प्लीज प्लीज़ चलो चलिए chalo अब ab अभी abhi जी ji the");

const VALUES = new Map<string, number>(NUMBERS.map((word, i) => [fold(word), i + 1]));
for (const [word, n] of [["छः", 6], ["पचपन", 55], ["साठ", 60], ["पैंसठ", 65], ["सत्तर", 70], ["पचहत्तर", 75],
  ["अस्सी", 80], ["नब्बे", 90], ["सौ", 100], ["डेढ़", 1.5], ["ढाई", 2.5]] as const) VALUES.set(fold(word), n);
const HALF = fold("साढ़े"); // "साढ़े बारह" is 12.5

const START = /^((next|another|(ek )?more) set( start)?|next|(set )?start|start (next )?set)( do)?$/;
const STOP = /^(bas( (do|over|stop))*|(set )?stop( set)?( (do|over))*)$/;

/**
 * Only a whole utterance counts as a command. The commentator itself says "बस तीन और!", and people chat
 * between sets, so finding "बस" somewhere inside a sentence must not end the set.
 */
export function parseCommand(heard: string): Command | null {
  const words = fold(heard)
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/(\d)(?=[^\d.\s])/g, "$1 ")                 // 40kg
    .replace(/(?<!\d)\.|\.(?!\d)/g, " ")
    .replace(/[^\p{L}\p{M}\p{N}.']+/gu, " ").trim().split(" ")
    .map((w) => WORDS.get(w) ?? w).filter(Boolean)
    .filter((w, i, all) => w !== all[i - 1] || VALUES.has(w) || /^\d/.test(w)); // "बस बस बस"
  if (words.includes("no")) return null;
  const said = words.map((w) => (w === fold("एक") ? "ek" : w)).join(" ");
  if (START.test(said)) return { do: "start" };
  if (STOP.test(said)) return { do: "stop" };
  return parseLog(words);
}

/** "40 kilo, 10 reps": one weight and one rep count. Any number left over makes it unclear, so nothing is saved. */
function parseLog(words: string[]): Command | null {
  const found: { kg?: number; reps?: number } = {};
  for (let i = 0; i < words.length; i++) {
    const half = words[i] === HALF;
    if (half) i++;
    const n = valueOf(words[i]);
    if (n === undefined) {
      if (half) return null;
      continue;
    }
    const unit = words[i + 1];
    if ((unit !== "kg" && unit !== "reps") || found[unit] !== undefined) return null;
    found[unit] = half ? n + 0.5 : n;
  }
  const { kg, reps } = found;
  if (kg === undefined || reps === undefined) return null;
  return kg > 0 && kg <= 500 && Number.isInteger(reps) && reps >= 1 && reps <= 100 ? { do: "log", kg, reps } : null;
}

const valueOf = (word: string | undefined) => word === undefined ? undefined
  : /^\d+(\.\d+)?$/.test(word) ? Number(word) : VALUES.get(word);
