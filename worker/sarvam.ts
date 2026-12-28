import { NUMBERS } from "../shared/numbers";
import { PHRASES } from "../shared/phrases";
import { quality, tipsFor } from "../shared/tips";
import type { CardEvent, Lang, RepEvent, Tip } from "../shared/types";

const API = "https://api.sarvam.ai";
const LINE_MS = 1500;   // a later line would land on the next rep
const CARD_MS = 2500;  // the victory shout covers this wait
const VOICE_MS = 6000;  // time allowed for the voice to start, not to finish
const HEAR_MS = 5000;   // a command that takes longer is no longer wanted
const RETRY_WAIT_MS = 150;
const RETRYABLE = [429, 500, 502, 503]; // not 402: that means no credits
const MAX_CHARS = 90;
const SHALLOW = 0.65;   // reps under about 0.35 are never counted
const DEEP = 0.9;

export const VOICES: Record<Lang, string> = { "hi-IN": "ratan_hi_sports" };

/** Posts to Sarvam, retrying once. Errors carry only the status, never Sarvam's reply or the key. */
async function post(path: string, body: object | FormData, key: string, signal: AbortSignal): Promise<Response> {
  const form = body instanceof FormData; // fetch writes the form's Content-Type itself
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(API + path, {
      method: "POST", signal, body: form ? body : JSON.stringify(body),
      headers: { "api-subscription-key": key, ...(form ? {} : { "Content-Type": "application/json" }) },
    });
    if (r.ok && r.body) return r;
    void r.body?.cancel().catch(() => {});
    if (attempt > 0 || !RETRYABLE.includes(r.status)) throw new Error(`sarvam ${r.status}`);
    await new Promise((done) => setTimeout(done, RETRY_WAIT_MS));
    signal.throwIfAborted();
  }
}

/** Speaks text. The reply's body is still streaming when this returns. */
export async function speak(text: string, lang: Lang, codec: "mp3" | "linear16", key: string): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), VOICE_MS);
  try {
    return await post("/text-to-speech/stream", {
      text, language_code: lang, model: "bulbul:v4-flash", speaker: VOICES[lang],
      output_audio_codec: codec, speech_sample_rate: 24000,
    }, key, abort.signal);
  } finally {
    clearTimeout(timer);
  }
}

// Words Saaras should lean towards. No stop words: a set that ends by mistake is worse than saying "बस" twice.
const KEYTERMS = ["next set", "अगला सेट", "kilo", "reps"];

/** Writes down a short WAV clip. "codemix" keeps English words in English: "अगला set". */
export async function transcribe(wav: ArrayBuffer, lang: Lang, key: string): Promise<string> {
  const form = new FormData();
  form.set("file", new Blob([wav], { type: "audio/wav" }), "clip.wav");
  form.set("model", "saaras:v4");
  form.set("mode", "codemix");
  form.set("language_code", lang);
  form.set("keyterms", JSON.stringify(KEYTERMS));
  const r = await post("/speech-to-text", form, key, AbortSignal.timeout(HEAR_MS));
  const { transcript } = await r.json() as { transcript?: unknown };
  if (typeof transcript !== "string") throw new Error("no transcript");
  return transcript;
}

const SYSTEM = [
  "तुम जोशीले हिंदी क्रिकेट कमेंटेटर हो और जिम में चल रहे स्क्वाट सेट की लाइव कमेंट्री कर रहे हो।",
  "नियम:",
  "- सिर्फ़ एक वाक्य, ज़्यादा से ज़्यादा 8 शब्द, आम बोलचाल की हिंदी, सिर्फ़ देवनागरी लिपि में।",
  "- इमोजी, markdown, उद्धरण चिह्न या कोई भूमिका नहीं। सिर्फ़ बोली जाने वाली लाइन लिखो।",
  "- संख्या बोलनी हो तो शब्दों में, और सिर्फ़ वही रेप संख्या जो डेटा में दी गई है। कोई और संख्या नहीं।",
  "- सेहत, दर्द, चोट या इलाज की कोई सलाह नहीं।",
  "- खिलाड़ी के शरीर, वज़न, कपड़ों या रूप-रंग पर कुछ नहीं। सिर्फ़ खेल और मेहनत की बात।",
].join("\n");

const THEMES = ["कवर ड्राइव", "स्टेडियम का शोर", "यॉर्कर का जवाब", "पुल शॉट", "कप्तान का भरोसा", "रन चेज़",
  "हेलिकॉप्टर शॉट", "पावरप्ले", "ड्रेसिंग रूम की तालियाँ", "स्पिन पर फुटवर्क", "फ़्री हिट", "बाउंड्री की रस्सी",
  "नई गेंद का सामना"];

/** The next rep always gets the next theme. The start moves every ten minutes, so sets differ too. */
export const themeFor = (rep: number, now: number) => THEMES[(rep + Math.floor(now / 600_000)) % THEMES.length];

export function prompt(e: RepEvent, now: number) {
  const left = e.target - e.rep;
  const mood = [];
  if (left === 0) mood.push("सेट पूरा हुआ, जीत का जश्न मनाओ");
  else if (left <= 3) mood.push("आख़िरी ओवर जैसा रोमांच और तनाव दिखाओ");
  if (e.depth < SHALLOW) mood.push("मज़ाकिया अंदाज़ में थोड़ा और नीचे जाने को उकसाओ");
  if (e.trend === "slower") mood.push("रफ़्तार धीमी पड़ रही है, हौसला बढ़ाओ");
  if (e.trend === "faster") mood.push("बढ़ती रफ़्तार पर उत्साह दिखाओ");
  if (!mood.length) mood.push(e.depth >= DEEP ? "शानदार गहराई की तारीफ़ करो" : "अच्छी लय की तारीफ़ करो");
  return [
    { role: "system", content: SYSTEM },
    { role: "user", content: [
      `रेप संख्या: ${NUMBERS[e.rep - 1]}`,
      `बाकी रेप: ${left ? NUMBERS[left - 1] : "कोई नहीं"}`,
      `रेप की चाल: ${e.secs < 1.5 ? "फुर्तीली" : e.secs > 4 ? "धीमी" : "सधी हुई"}`,
      `गहराई: ${e.depth < SHALLOW ? "कम" : e.depth >= DEEP ? "पूरी" : "अच्छी"}`,
      `अंदाज़: ${mood.join("; ")}`,
      `क्रिकेट थीम: ${themeFor(e.rep, now)}`,
    ].join("\n") },
  ];
}

/** Collects the text of a chat stream. Stops early once a whole sentence is in. */
export async function readLine(body: ReadableStream<Uint8Array>): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) throw new Error("line cut off");
      buffer += decoder.decode(value, { stream: true });
      const rows = buffer.split("\n");
      buffer = rows.pop()!;
      for (const row of rows) {
        if (!row.startsWith("data:")) continue;
        const data = row.slice(5).trim();
        if (data === "[DONE]") return text;
        const choice = JSON.parse(data).choices?.[0];
        text += choice?.delta?.content ?? "";
        if (/[।!?]$/.test(clean(text))) return text;
        if (choice?.finish_reason === "length") throw new Error("line too long");
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** First sentence only, no symbols, digits as words, at most 90 characters. */
export function clean(raw: string): string {
  const plain = raw
    .replace(/\([^)]*\)|\[[^\]]*\]/g, "")   // stage directions
    .replace(/\.{2,}|…|\s*[–—:;]\s*/g, ", ")
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[^\p{Script=Devanagari}\p{L}\p{N}\s,।!?.'\u200c\u200d-]/gu, "")
    .replace(/(?<!\u094d)[\u200c\u200d]/g, ""); // joiners left behind by emoji
  const sentence = plain.match(/[\p{L}\p{N}].*?(?:[।!?\n]|\.(?!\d)|$)/su)?.[0] ?? "";
  let line = sentence
    .replace(/\d+(?:\.\d+)?/g, (n) => NUMBERS[Number(n) - 1] ?? n)
    .replace(/\s+/g, " ").replace(/ (?=[,।!?.])/g, "").replace(/,+/g, ",");
  if (line.length > MAX_CHARS) line = line.slice(0, MAX_CHARS + 1).replace(/\s\S*$/, "").slice(0, MAX_CHARS);
  return line.replace(/[\s,-]+$/, "");
}

const fold = (word: string) => word.normalize("NFC").replace(/ँ/g, "ं").replace(/न्द/g, "ंद");
const VALUES = new Map(NUMBERS.map((w, i) => [fold(w), i + 1]));
for (const [word, n] of [["छः", 6], ["छ", 6], ["छे", 6], ["पहल", 1], ["दूसर", 2], ["तीसर", 3], ["चौथ", 4],
  ["छठ", 6]] as const) VALUES.set(word, n);

/** True for a Devanagari line whose numbers all match the rep, the reps left or the target. */
export const fits = (line: string, e: RepEvent) => speakable(line, [e.rep, e.target, e.target - e.rep]);

function speakable(line: string, allowed: number[]): boolean {
  if (!/\p{Script=Devanagari}/u.test(line) || /[^\p{Script=Devanagari}\s,।!?.'\u200c\u200d-]/u.test(line)) return false;
  return line.split(/[\s,।!?.'-]+/).every((raw) => {
    const word = fold(raw);
    if (word === "एक" || word === "दो") return true; // also mean "a" and "give"
    const n = VALUES.get(word) ?? VALUES.get(word.replace(/(वां|वीं|वें|ा|ी|े)$/, ""));
    return n === undefined || allowed.includes(n);
  });
}

/** A stock line that suits the rep, for when the model is late or wrong. */
export function fallback(e: RepEvent): string {
  const left = e.target - e.rep;
  const id = left === 0 ? "done" : left === 1 ? "last" : left === 3 ? "last3"
    : e.depth < SHALLOW ? "shallow" : e.trend === "slower" ? "slow" : e.trend === "faster" ? "fast"
    : e.depth >= DEEP ? "deep" : e.rep % 2 ? "four" : "six";
  return PHRASES[e.lang][id];
}

/** One line for this rep, always within LINE_MS. */
export const writeLine = (e: RepEvent, key: string) =>
  write(prompt(e, Date.now()), LINE_MS, (line) => fits(line, e), fallback(e), key);

const PRAISE: Record<CardEvent["best"], [about: string, stock: string]> = {
  depth: ["स्क्वाट की शानदार गहराई", "हर शॉट में कमाल की गहराई!"],
  control: ["नीचे जाते समय बेहतरीन नियंत्रण", "क्या नियंत्रण है, जैसे कोई मँझा हुआ बल्लेबाज़!"],
  tempo: ["पूरे सेट में एक जैसी लय", "लय ऐसी, जैसे टेस्ट मैच की पारी!"],
  finish: ["आख़िर तक डटे रहना", "आख़िरी गेंद तक डटे रहे!"],
};

export interface CardLine { line: string; tip: Tip | null; by: "prism" | "app" }

/** The card: the score and the tip are fixed text, only the praise is written live. */
export async function writeCard(c: CardEvent, key: string): Promise<CardLine> {
  const [about, stock] = PRAISE[c.best];
  const tips = tipsFor(c);
  const [praise, picked] = await Promise.all([write([
    { role: "system", content: SYSTEM },
    { role: "user", content: `सेट ख़त्म हुआ। मैन ऑफ़ द मैच समारोह की तरह खिलाड़ी की इस ख़ूबी की तारीफ़ करो: ${about}। कोई संख्या या सलाह नहीं।` },
  ], CARD_MS, (line) => speakable(line, []), stock, key), pickTip(c, tips, key)]);
  const end = /[।!?]$/.test(praise) ? "" : "!";
  return { line: `आपका स्कोर, सौ में से ${c.total}! ${praise}${end}`, tip: picked ?? c.fix ?? (tips.length === 1 ? tips[0] : null), by: picked ? "prism" : "app" };
}

// When each tip applies, for Prism to choose between.
const WHEN: Record<Tip, string> = {
  knees: "The knees caved in on some reps. Work on keeping the knees out.",
  lean: "The chest dropped too far forward on some reps. Work on keeping the chest up.",
  drop: "The way down was too fast on some reps. Work on lowering slowly.",
  shallow: "The reps were not deep enough. Work on going lower.",
  tempo: "The reps were uneven in speed. Work on a steady pace.",
  finish: "The set stopped well before the planned reps. Work on finishing every rep.",
  more: "The set was finished with no clear weakness. Add a few reps next time.",
};

/** Asks Sarvam Prism which tip matters most. Null if there is no choice to make, or it is late or wrong. */
async function pickTip(c: CardEvent, tips: Tip[], key: string): Promise<Tip | null> {
  if (tips.length < 2) return null; // Prism needs two options
  try {
    return await within(CARD_MS, async (signal) => {
      const r = await post("/v2/systemone", {
        model: "sarvam-prism",
        state: {
          exercise: "squat", reps_done: c.reps, reps_planned: c.target, score_out_of_100: c.total,
          depth_percent: quality(c, "depth"), control_percent: quality(c, "control"),
          steady_tempo_percent: quality(c, "tempo"),
          reps_with_fault: { too_shallow: c.faults.shallow, chest_dropped_forward: c.faults.lean,
            knees_caved_in: c.faults.knees, dropped_too_fast: c.faults.drop },
        },
        questions: { next: {
          type: "choice",
          instructions: "This is one set of squats. Which one thing should the player work on in the next set? "
            + "A posture fault seen on many reps matters more than depth, pace or missing reps.",
          criteria: Object.fromEntries(tips.map((tip) => [tip, WHEN[tip]])),
        } },
      }, key, signal);
      const { answers } = await r.json() as { answers?: { next?: { choice?: unknown } } };
      return tips.find((tip) => tip === answers?.next?.choice) ?? null;
    });
  } catch {
    return null;
  }
}

/** Runs the work, but gives up and cancels it after `ms`. */
async function within<T>(ms: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error("late")); abort.abort(); }, ms);
  });
  try {
    return await Promise.race([work(abort.signal), late]);
  } finally {
    clearTimeout(timer!);
  }
}

/** Asks the model for a line. Uses the stock line if the model is late or wrong. */
async function write(messages: object[], ms: number, ok: (line: string) => boolean, stock: string, key: string) {
  try {
    const line = await within(ms, async (signal) => {
      const r = await post("/v2/chat/completions", {
        model: "sarvam-105b-conversations", stream: true, max_tokens: 60, temperature: 0.9,
        messages,
      }, key, signal);
      return clean(await readLine(r.body as ReadableStream<Uint8Array>));
    });
    return ok(line) ? line : stock;
  } catch {
    return stock;
  }
}
