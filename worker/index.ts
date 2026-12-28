import { parseCommand } from "../shared/commands";
import { PHRASES } from "../shared/phrases";
import { MAX, tipText } from "../shared/tips";
import type { CardEvent, Heard, Lang, RepEvent } from "../shared/types";
import { type CardLine, speak, transcribe, VOICES, writeCard, writeLine } from "./sarvam";

interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }
export interface Env { SARVAM_API_KEY: string; CALL_LIMIT: Limiter; PHRASE_LIMIT: Limiter }
interface Context { waitUntil(work: Promise<unknown>): void }

const WEEK = 7 * 24 * 3600;
const MAX_BODY = 1024; // bytes; the body must be smaller than this
const WAV_RATE = 32000; // bytes a second
const MAX_CLIP = 44 + 6 * WAV_RATE;
const MAX_HEARD = 80;  // characters sent back
const FIELDS = ["lang", "exercise", "rep", "target", "secs", "depth", "trend"];
const TRENDS = ["faster", "steady", "slower"];

const fail = (status: number, error: string, headers: Record<string, string> = {}) =>
  Response.json({ error }, { status, headers: { "Cache-Control": "no-store", ...headers } });

const allowed = async (limiter: Limiter, request: Request) =>
  (await limiter.limit({ key: request.headers.get("CF-Connecting-IP") ?? "unknown" })).success;

/** Compares hosts, not schemes: behind an https tunnel the Worker itself may see http. */
function sameOrigin(request: Request, url: URL): boolean {
  try {
    return new URL(request.headers.get("Origin") ?? "").host === url.host;
  } catch {
    return false;
  }
}

/** Reads a body smaller than `max` bytes. Null if it is too big, without reading the rest. */
async function readBytes(request: Request, max: number): Promise<Uint8Array | null> {
  if (!request.body) return new Uint8Array();
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size >= max) {
      void reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.byteLength; }
  return all;
}

const readSmall = async (request: Request) => {
  const body = await readBytes(request, MAX_BODY);
  return body && new TextDecoder().decode(body);
};

/** True for exactly what the app records: a 44-byte header, then 16-bit mono at 16 kHz, 0.2 to 6 seconds. */
export function isClip(wav: Uint8Array): boolean {
  if (wav.byteLength < 44 + 0.2 * WAV_RATE || wav.byteLength > MAX_CLIP) return false;
  const v = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => String.fromCharCode(...wav.subarray(at, at + 4));
  return tag(0) === "RIFF" && tag(8) === "WAVE" && tag(12) === "fmt " && v.getUint32(16, true) === 16
    && v.getUint16(20, true) === 1 && v.getUint16(22, true) === 1 && v.getUint32(24, true) === 16000
    && v.getUint32(28, true) === WAV_RATE && v.getUint16(32, true) === 2 && v.getUint16(34, true) === 16
    && tag(36) === "data" && v.getUint32(40, true) === wav.byteLength - 44;
}

/** Listens to one clip and answers with the command in it, if any. The sound is not kept. */
async function hear(request: Request, url: URL, env: Env): Promise<Response> {
  const lang = url.searchParams.get("lang") ?? "";
  if (!Object.hasOwn(PHRASES, lang)) return fail(400, "bad request");
  const wav = await readBytes(request, MAX_CLIP + 1);
  if (!wav || !isClip(wav)) return fail(400, "bad request");
  const text = await transcribe(wav.buffer as ArrayBuffer, lang as Lang, env.SARVAM_API_KEY);
  const heard: Heard = { command: parseCommand(text), text: text.slice(0, MAX_HEARD) };
  return Response.json(heard, { headers: { "Cache-Control": "no-store" } });
}

const CARD_FIELDS = ["lang", "total", "depth", "control", "tempo", "finish", "reps", "target", "best", "fix", "faults"];
const BEST = ["depth", "control", "tempo", "finish"];
const FIX = ["shallow", "lean", "knees", "drop"];

/** The card if every field is exactly right, else null. */
export function parseCard(text: string): CardEvent | null {
  let c: unknown;
  try { c = JSON.parse(text); } catch { return null; }
  if (typeof c !== "object" || c === null || Array.isArray(c)) return null;
  const { lang, total, depth, control, tempo, finish, reps, target, best, fix, faults } = c as Record<string, unknown>;
  const whole = (v: unknown, min: number, max: number): v is number =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  const ok = Object.keys(c).length === CARD_FIELDS.length && CARD_FIELDS.every((f) => Object.hasOwn(c, f))
    && typeof lang === "string" && Object.hasOwn(PHRASES, lang)
    && whole(depth, 0, MAX.depth) && whole(control, 0, MAX.control) && whole(tempo, 0, MAX.tempo)
    && whole(finish, 0, MAX.finish) && total === depth + control + tempo + finish
    && whole(target, 1, 50) && whole(reps, 1, target)
    && typeof faults === "object" && faults !== null && Object.keys(faults).length === FIX.length
    && FIX.every((f) => Object.hasOwn(faults, f) && whole((faults as Record<string, unknown>)[f], 0, reps))
    && typeof best === "string" && BEST.includes(best)
    && (fix === null || (typeof fix === "string" && FIX.includes(fix) && (faults as Record<string, number>)[fix] > 0));
  return ok ? c as CardEvent : null;
}

/** The event if every field is exactly right, else null. */
export function parseEvent(text: string): RepEvent | null {
  let e: unknown;
  try { e = JSON.parse(text); } catch { return null; }
  if (typeof e !== "object" || e === null || Array.isArray(e)) return null;
  const { lang, exercise, rep, target, secs, depth, trend } = e as Record<string, unknown>;
  const whole = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 50;
  const ok = Object.keys(e).length === FIELDS.length && FIELDS.every((f) => Object.hasOwn(e, f))
    && typeof lang === "string" && Object.hasOwn(PHRASES, lang) && exercise === "squat"
    && whole(rep) && whole(target) && rep <= target
    && typeof secs === "number" && secs > 0 && secs <= 120
    && typeof depth === "number" && depth >= 0 && depth <= 1
    && typeof trend === "string" && TRENDS.includes(trend);
  return ok ? e as RepEvent : null;
}

async function phrase(url: URL, env: Env, ctx: Context): Promise<Response> {
  const lang = url.searchParams.get("lang") ?? "", id = url.searchParams.get("id") ?? "";
  if (!Object.hasOwn(PHRASES, lang) || !Object.hasOwn(PHRASES[lang as Lang], id)) return fail(404, "unknown phrase");
  const text = PHRASES[lang as Lang][id];

  // The text and voice are in the key, so changing either one makes a new clip.
  const key = `https://phrase.cache/?${new URLSearchParams({ lang, id, text, voice: VOICES[lang as Lang] })}`;
  const cache = await caches.open("phrases");
  let clip = await (await cache.match(key))?.arrayBuffer();
  if (!clip) {
    // Read in full first, so a clip that was cut off is never cached.
    clip = await (await speak(text, lang as Lang, "mp3", env.SARVAM_API_KEY)).arrayBuffer();
    if (!clip.byteLength) throw new Error("empty clip");
    ctx.waitUntil(cache.put(key, new Response(clip, {
      headers: { "Content-Type": "audio/mpeg", "Cache-Control": `public, max-age=${WEEK}` },
    })).catch(() => {}));
  }
  // The browser's key is only the URL, so it keeps clips for less time.
  return new Response(clip, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=3600" } });
}

/** Writes and speaks a line: for one rep, or for the card after a set. */
async function call(request: Request, env: Env, card: boolean): Promise<Response> {
  const text = await readSmall(request);
  const event = text === null || card ? null : parseEvent(text);
  const result = text === null || !card ? null : parseCard(text);
  const lang = event?.lang ?? result?.lang;
  if (!lang) return fail(400, "bad request");
  const { line, tip, by }: CardLine = event ? { line: await writeLine(event, env.SARVAM_API_KEY), tip: null, by: "app" }
    : await writeCard(result!, env.SARVAM_API_KEY);
  const spoken = tip ? `${line} अगली पारी के लिए: ${tipText(tip, lang)}` : line;
  const voice = await speak(spoken, lang, "linear16", env.SARVAM_API_KEY);
  return new Response(voice.body, {
    headers: { "Content-Type": "audio/pcm", "Cache-Control": "no-store", "x-line": encodeURIComponent(line),
      ...(tip ? { "x-tip": tip, "x-tip-by": by } : {}) },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: Context): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api/phrase") {
        if (request.method !== "GET") return fail(405, "use GET", { Allow: "GET" });
        if (!await allowed(env.PHRASE_LIMIT, request)) return fail(429, "too many requests", { "Retry-After": "60" });
        return await phrase(url, env, ctx);
      }
      if (url.pathname === "/api/call" || url.pathname === "/api/card" || url.pathname === "/api/voice") {
        if (request.method !== "POST") return fail(405, "use POST", { Allow: "POST" });
        if (!sameOrigin(request, url)) return fail(403, "wrong origin");
        if (!await allowed(env.CALL_LIMIT, request)) return fail(429, "too many requests", { "Retry-After": "60" });
        if (url.pathname === "/api/voice") return await hear(request, url, env);
        return await call(request, env, url.pathname === "/api/card");
      }
      return fail(404, "not found");
    } catch {
      return fail(502, "voice unavailable");
    }
  },
};
