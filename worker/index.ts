import { PHRASES } from "../shared/phrases";
import type { CardEvent, Lang, RepEvent } from "../shared/types";
import { speak, VOICES, writeCard, writeLine } from "./sarvam";

interface Limiter { limit(options: { key: string }): Promise<{ success: boolean }> }
export interface Env { SARVAM_API_KEY: string; CALL_LIMIT: Limiter; PHRASE_LIMIT: Limiter }
interface Context { waitUntil(work: Promise<unknown>): void }

const WEEK = 7 * 24 * 3600;
const MAX_BODY = 1024; // bytes; the body must be smaller than this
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

/** Reads a small body as text. Null if it is too big, without reading the rest. */
async function readSmall(request: Request): Promise<string | null> {
  if (!request.body) return "";
  const reader = (request.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let size = 0, text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size >= MAX_BODY) {
      void reader.cancel().catch(() => {});
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

const CARD_FIELDS = ["lang", "total", "best", "fix"];
const BEST = ["depth", "control", "tempo", "finish"];
const FIX = ["shallow", "lean", "knees", "drop"];

/** The card if every field is exactly right, else null. */
export function parseCard(text: string): CardEvent | null {
  let c: unknown;
  try { c = JSON.parse(text); } catch { return null; }
  if (typeof c !== "object" || c === null || Array.isArray(c)) return null;
  const { lang, total, best, fix } = c as Record<string, unknown>;
  const ok = Object.keys(c).length === CARD_FIELDS.length && CARD_FIELDS.every((f) => Object.hasOwn(c, f))
    && typeof lang === "string" && Object.hasOwn(PHRASES, lang)
    && Number.isInteger(total) && (total as number) >= 0 && (total as number) <= 100
    && typeof best === "string" && BEST.includes(best)
    && (fix === null || (typeof fix === "string" && FIX.includes(fix)));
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
  const line = event ? await writeLine(event, env.SARVAM_API_KEY) : await writeCard(result!, env.SARVAM_API_KEY);
  const voice = await speak(line, lang, "linear16", env.SARVAM_API_KEY);
  return new Response(voice.body, {
    headers: { "Content-Type": "audio/pcm", "Cache-Control": "no-store", "x-line": encodeURIComponent(line) },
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
      if (url.pathname === "/api/call" || url.pathname === "/api/card") {
        if (request.method !== "POST") return fail(405, "use POST", { Allow: "POST" });
        if (!sameOrigin(request, url)) return fail(403, "wrong origin");
        if (!await allowed(env.CALL_LIMIT, request)) return fail(429, "too many requests", { "Retry-After": "60" });
        return await call(request, env, url.pathname === "/api/card");
      }
      return fail(404, "not found");
    } catch {
      return fail(502, "voice unavailable");
    }
  },
};
