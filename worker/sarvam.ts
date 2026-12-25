import { PHRASES } from "../shared/phrases";
import type { Lang, RepEvent } from "../shared/types";

const API = "https://api.sarvam.ai";
const LINE_MS = 1500;   // a later line would land on the next rep
const VOICE_MS = 6000;  // time allowed for the voice to start, not to finish
const RETRY_WAIT_MS = 150;
const RETRYABLE = [429, 500, 502, 503]; // not 402: that means no credits
const MAX_CHARS = 90;
const SHALLOW = 0.65;   // reps under about 0.35 are never counted
const DEEP = 0.9;

export const VOICES: Record<Lang, string> = { "hi-IN": "ratan_hi_sports" };

/** Posts to Sarvam, retrying once. Errors carry only the status, never Sarvam's reply or the key. */
async function post(path: string, body: object, key: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(API + path, {
      method: "POST", signal, body: JSON.stringify(body),
      headers: { "api-subscription-key": key, "Content-Type": "application/json" },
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

// 1-50. The first thirty are the spoken counts in phrases.ts, without the "!".
const NUMBERS = [
  ...Array.from({ length: 30 }, (_, i) => PHRASES["hi-IN"][`n${i + 1}`].replace("!", "")),
  ..."इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस चालीस".split(" "),
  ..."इकतालीस बयालीस तैंतालीस चौवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास".split(" "),
];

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
export function fits(line: string, e: RepEvent): boolean {
  if (!/\p{Script=Devanagari}/u.test(line) || /[^\p{Script=Devanagari}\s,।!?.'\u200c\u200d-]/u.test(line)) return false;
  const allowed = [e.rep, e.target, e.target - e.rep];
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
export async function writeLine(e: RepEvent, key: string): Promise<string> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { reject(new Error("line late")); abort.abort(); }, LINE_MS);
  });
  const ask = async () => {
    const r = await post("/v2/chat/completions", {
      model: "sarvam-105b-conversations", stream: true, max_tokens: 60, temperature: 0.9,
      messages: prompt(e, Date.now()),
    }, key, abort.signal);
    return clean(await readLine(r.body as ReadableStream<Uint8Array>));
  };
  try {
    const line = await Promise.race([ask(), late]);
    return fits(line, e) ? line : fallback(e);
  } catch {
    return fallback(e);
  } finally {
    clearTimeout(timer!);
  }
}
