import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCommand } from "../shared/commands";
import { PHRASES } from "../shared/phrases";
import { WorkoutLog } from "../src/log";
import { Budget, PhraseFinder, toWav } from "../src/speech";
import worker, { isClip, type Env } from "../worker/index";

const SITE = "https://gym.example";
const KEY = "test-key-123";
const start = { do: "start" }, stop = { do: "stop" };
const kg = (kg: number, reps: number) => ({ do: "log", kg, reps });

describe("commands", () => {
  it.each(["next set", "Next set.", "नेक्स्ट सेट", "अगला set", "अगला सेट!", "agla set", "अगली पारी", "ok next set", "चलो अगला सेट शुरू करो",
    "एक और सेट", "शुरू करो", "शुरू", "start", "Start karo", "set start karo", "सेट शुरू कीजिए", "भाई, अगला सेट"])(
    "%j starts", (text) => expect(parseCommand(text)).toEqual(start));

  it.each(["बस", "बस।", "Bas!", "bus", "बस बस बस", "बस करो", "बस हो गया", "बस भाई बस", "stop", "रुको", "रुक जाओ", "ruko", "सेट खत्म",
    "ख़त्म", "खत्म हो गया", "band karo", "stop the set"])(
    "%j stops", (text) => expect(parseCommand(text)).toEqual(stop));

  it.each<[string, number, number]>([
    ["40 kilo, 10 reps", 40, 10], ["40 किलो, 10 रेप", 40, 10], ["चालीस किलो दस रेप्स", 40, 10], ["४० किलो १० रेप", 40, 10],
    ["40kg 10reps", 40, 10], ["10 reps 40 kilo", 40, 10], ["12.5 kg, 8 reps.", 12.5, 8], ["साढ़े बारह किलो आठ रेप", 12.5, 8],
    ["60 kilo के 5 reps", 60, 5], ["साठ किलो, पाँच बार", 60, 5], ["ढाई किलो बीस रेप", 2.5, 20], ["बीस किलो दो रेप", 20, 2],
  ])("%j is logged", (text, w, r) => expect(parseCommand(text)).toEqual(kg(w, r)));

  it.each(["", "...", "बस तीन और", "बस एक और सेट", "बस आ गई", "अभी मत रुको", "start मत करो", "अगला सेट नहीं", "next set कब है",
    "मैं अगला सेट देख रहा हूँ", "एक और", "40 kilo", "10 reps", "40 10", "3 set 40 kilo 10 reps", "40 kilo 50 kilo 10 reps",
    "सौ बीस किलो दस रेप", "0 kilo 10 reps", "600 kilo 10 reps", "40 kilo 10.5 reps", "40 kilo 0 reps", "साढ़े किलो दस रेप",
    "1.2.3 kilo 10 reps"])(
    "%j does nothing", (text) => expect(parseCommand(text)).toBeNull());

  it("never obeys the commentator", () => {
    for (const line of Object.values(PHRASES["hi-IN"])) expect(parseCommand(line), line).toBeNull();
  });
});

const RATE = 48000, BLOCK = 1024;
/** Feeds `ms` of a tone at this loudness and returns the phrases that came out. */
function feed(finder: PhraseFinder, ms: number, level: number) {
  const out: Float32Array[] = [];
  for (let n = 0; n < Math.round((ms / 1000) * RATE / BLOCK); n++) {
    const phrase = finder.push(Float32Array.from({ length: BLOCK }, (_, i) => level * Math.SQRT2 * Math.sin(i / 8)));
    if (phrase) out.push(phrase);
  }
  return out;
}
const secs = (p: Float32Array) => p.length / RATE;

describe("finding a phrase", () => {
  it("returns the phrase once, with a little sound from before it", () => {
    const f = new PhraseFinder(RATE);
    expect(feed(f, 1000, 0.002)).toEqual([]);
    expect(feed(f, 700, 0.1)).toEqual([]);
    const [phrase, ...more] = feed(f, 2000, 0.002);
    expect(more).toEqual([]);
    expect(secs(phrase)).toBeGreaterThan(0.7 + 0.6 + 0.15);
    expect(secs(phrase)).toBeLessThan(0.7 + 0.6 + 0.4);
  });
  it("keeps a short pause inside one phrase", () => {
    const f = new PhraseFinder(RATE);
    const got = [[500, 0.002], [600, 0.1], [300, 0.002], [600, 0.1], [1000, 0.002]].flatMap(([ms, l]) => feed(f, ms, l));
    expect(got).toHaveLength(1);
  });
  it("ignores a thud, silence and long talk", () => {
    const f = new PhraseFinder(RATE);
    expect([[500, 0.002], [90, 0.5], [1000, 0.002], [8000, 0.1], [1000, 0.002]].flatMap(([ms, l]) => feed(f, ms, l))).toEqual([]);
    expect(feed(f, 600, 0.1).concat(feed(f, 1000, 0.002))).toHaveLength(1); // and still works after
  });
  it("gets used to steady music and hears a voice over it", () => {
    const f = new PhraseFinder(RATE);
    expect(feed(f, 15000, 0.05)).toEqual([]);
    expect(feed(f, 700, 0.4).concat(feed(f, 1500, 0.05))).toHaveLength(1);
  });
  it("forgets a phrase on reset", () => {
    const f = new PhraseFinder(RATE);
    feed(f, 500, 0.1);
    f.reset();
    expect(feed(f, 1000, 0.002)).toEqual([]);
  });
  it.each([48000, 44100, 16000])("makes a WAV the server accepts from %i Hz, at most 6 s", (rate) => {
    const wav = toWav(new Float32Array(rate).fill(0.5), rate);
    expect(wav.byteLength).toBe(44 + 32000);
    expect(new DataView(wav).getInt16(44, true)).toBe(16384);
    expect(isClip(new Uint8Array(wav))).toBe(true);
    const f = new PhraseFinder(RATE);
    const [longest] = [feed(f, 400, 0.002), feed(f, 4000, 0.1), feed(f, 1000, 0.002)].flat();
    expect(isClip(new Uint8Array(toWav(longest, RATE)))).toBe(true);
  });
});

it("spends at most so many requests a minute, and none while paused", () => {
  const b = new Budget(2);
  expect([b.take(0), b.take(1000), b.take(2000), b.take(60_500), b.take(60_600)]).toEqual([true, true, false, true, false]);
  b.pause(200_000, 60_000);
  expect([b.take(259_999), b.take(260_000)]).toEqual([false, true]);
});

describe("workout log", () => {
  const box = (saved: string | null = null) => {
    let value = saved;
    return { getItem: () => value, setItem: (_: string, v: string) => { value = v; } };
  };
  const noon = new Date(2026, 11, 26, 12).getTime(), DAY = 24 * 3600_000;
  it("keeps entries, shows today's and removes one", () => {
    const store = box();
    const log = new WorkoutLog(store);
    log.add({ at: noon - DAY, kg: 30, reps: 5 });
    log.add({ at: noon, kg: 40, reps: 10 });
    log.add({ at: noon + 1, kg: 45, reps: 8 });
    log.remove(noon + 1);
    expect(new WorkoutLog(store).today(noon)).toEqual([{ at: noon, kg: 40, reps: 10 }]);
    expect(log.all()).toHaveLength(2);
  });
  it("survives broken or blocked storage", () => {
    for (const bad of ["{", "null", '{"a":1}', '[null,{"at":1},{"at":1,"kg":"x","reps":2}]']) expect(new WorkoutLog(box(bad)).all()).toEqual([]);
    const blocked = { getItem: () => { throw new Error("no"); }, setItem: () => { throw new Error("no"); } };
    expect(new WorkoutLog(blocked).all()).toEqual([]);
    expect(new WorkoutLog(blocked).add({ at: 1, kg: 1, reps: 1 })).toBe(false);
  });
});

describe("POST /api/voice", () => {
  const limit = vi.fn(async (_: { key: string }) => ({ success: true }));
  const other = vi.fn(async (_: { key: string }) => ({ success: true }));
  const env: Env = { SARVAM_API_KEY: KEY, CALL_LIMIT: { limit }, PHRASE_LIMIT: { limit: other } };
  const sarvam = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const clip = toWav(new Float32Array(16000).fill(0.1), 16000);
  const send = (body: BodyInit | null = clip, { query = "?lang=hi-IN", Origin = SITE, method = "POST" } = {}) =>
    worker.fetch(new Request(`${SITE}/api/voice${query}`, { method, body, headers: { Origin, "CF-Connecting-IP": "203.0.113.9" } }),
      env, { waitUntil: () => {} });
  const hears = (transcript: unknown) => sarvam.mockImplementation(async () => Response.json({ transcript }));

  beforeEach(() => {
    limit.mockReset().mockResolvedValue({ success: true });
    sarvam.mockReset();
    vi.stubGlobal("fetch", sarvam);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends the clip to Saaras with the key and answers with the command", async () => {
    hears("अगला set");
    const r = await send();
    expect(await r.json()).toEqual({ command: start, text: "अगला set" });
    expect(r.headers.get("Cache-Control")).toBe("no-store");
    const [url, init] = sarvam.mock.calls[0];
    expect(url).toBe("https://api.sarvam.ai/speech-to-text");
    // No Content-Type of our own: it would lack the form's boundary.
    expect(init.headers).toEqual({ "api-subscription-key": KEY });
    const form = init.body as FormData;
    expect([form.get("model"), form.get("mode"), form.get("language_code")]).toEqual(["saaras:v4", "codemix", "hi-IN"]);
    expect(JSON.parse(form.get("keyterms") as string)).toContain("next set");
    const file = form.get("file") as File;
    expect(file.type).toBe("audio/wav");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(new Uint8Array(clip));
  });

  it("does nothing for other talk, and cuts it short", async () => {
    hears("क".repeat(500));
    expect(await (await send()).json()).toEqual({ command: null, text: "क".repeat(80) });
  });

  it("refuses anything but a short clip of our own kind", async () => {
    const edit = (change: (v: DataView) => void) => { const c = clip.slice(0); change(new DataView(c)); return c; };
    const bad: (BodyInit | null)[] = [null, "hi", new Uint8Array(32044), clip.slice(0, 5000), clip.slice(0, -2),
      toWav(new Float32Array(16000 * 6 + 1), 16000), new Uint8Array(5_000_000),
      edit((v) => v.setUint16(22, 2, true)), edit((v) => v.setUint32(24, 8000, true)), edit((v) => v.setUint16(34, 8, true))];
    for (const body of bad) expect((await send(body)).status).toBe(400);
    for (const query of ["", "?lang=xx", "?lang=toString"]) expect((await send(clip, { query })).status).toBe(400);
    expect((await send(null, { method: "GET" })).status).toBe(405);
    expect((await send(clip, { Origin: "https://evil.example" })).status).toBe(403);
    expect(sarvam).not.toHaveBeenCalled();
  });

  it("shares the live commentary's rate limit", async () => {
    limit.mockResolvedValue({ success: false });
    const r = await send();
    expect([r.status, r.headers.get("Retry-After")]).toEqual([429, "60"]);
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(other).not.toHaveBeenCalled();
    expect(sarvam).not.toHaveBeenCalled();
  });

  it("retries a busy Saaras once, and gives nothing private away when it fails", async () => {
    sarvam.mockImplementation(async () => new Response(`secret ${KEY}`, { status: 503 }));
    const r = await send();
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: "voice unavailable" });
    expect(sarvam).toHaveBeenCalledTimes(2);
    hears(undefined);
    expect((await send()).status).toBe(502);
  });
});
