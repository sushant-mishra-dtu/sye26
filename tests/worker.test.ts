import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHRASES } from "../shared/phrases";
import type { RepEvent } from "../shared/types";
import worker, { type Env } from "../worker/index";
import { clean, fallback, fits, prompt, readLine, themeFor } from "../worker/sarvam";

const SITE = "https://gym.example";
const KEY = "test-key-123";
const good: RepEvent = { lang: "hi-IN", exercise: "squat", rep: 7, target: 20, secs: 2.4, depth: 0.8, trend: "steady" };
const bytes = (s: string) => new TextEncoder().encode(s);
const streamOf = (...chunks: Uint8Array[]) => new ReadableStream<Uint8Array>({
  start(c) { chunks.forEach((x) => c.enqueue(x)); c.close(); },
});
const sse = (...parts: string[]) => parts.map((content) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`).join("") + "data: [DONE]\n\n";

const limit = vi.fn(async (_: { key: string }) => ({ success: true }));
const env: Env = { SARVAM_API_KEY: KEY, CALL_LIMIT: { limit }, PHRASE_LIMIT: { limit } };
const sarvam = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const store = new Map<string, Response>();
let waiting: Promise<unknown>[] = [];
const send = (path: string, init?: RequestInit) =>
  worker.fetch(new Request(SITE + path, init), env, { waitUntil: (p) => { waiting.push(p); } });
const post = (body: unknown, headers: Record<string, string> = { Origin: SITE }) =>
  send("/api/call", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });

/** Sarvam: the chat replies with `line`, the voice with four bytes. */
const replies = (line: () => Response | Promise<Response>) => sarvam.mockImplementation(async (url) =>
  url.endsWith("/chat/completions") ? line() : new Response(streamOf(new Uint8Array([1, 2, 3, 4]))));
const lineOf = (r: Response) => decodeURIComponent(r.headers.get("x-line")!);
const callsTo = (end: string) => sarvam.mock.calls.filter(([url]) => url.endsWith(end));

beforeEach(() => {
  limit.mockReset().mockResolvedValue({ success: true });
  sarvam.mockReset();
  store.clear();
  waiting = [];
  vi.stubGlobal("fetch", sarvam);
  vi.stubGlobal("caches", { open: async () => ({
    match: async (k: string) => store.get(k)?.clone(),
    put: async (k: string, r: Response) => { store.set(k, r); },
  }) });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("POST /api/call validation", () => {
  const { trend: _, ...missing } = good;
  it.each<[string, unknown]>([
    ["not JSON", "{"], ["null", "null"], ["a list", []], ["a missing field", missing],
    ["an extra field", { ...good, note: "hi" }],
    ["unknown lang", { ...good, lang: "en-IN" }], ["inherited lang", { ...good, lang: "toString" }],
    ["unknown exercise", { ...good, exercise: "curl" }],
    ["rep 0", { ...good, rep: 0 }], ["rep 51", { ...good, rep: 51, target: 50 }],
    ["fractional rep", { ...good, rep: 1.5 }], ["rep as text", { ...good, rep: "7" }],
    ["target 0", { ...good, target: 0 }], ["target 51", { ...good, target: 51 }],
    ["fractional target", { ...good, target: 9.5 }], ["rep past the target", { ...good, rep: 9, target: 8 }],
    ["secs 0", { ...good, secs: 0 }], ["huge secs", { ...good, secs: 121 }], ["secs as text", { ...good, secs: "2" }],
    ["negative depth", { ...good, depth: -0.1 }], ["depth over 1", { ...good, depth: 1.1 }],
    ["depth null", { ...good, depth: null }],
    ["unknown trend", { ...good, trend: "wild" }], ["trend as a list", { ...good, trend: ["steady"] }],
    ["1024 bytes", JSON.stringify(good).padEnd(1024)],
  ])("rejects %s", async (_name, body) => {
    const r = await post(body);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "bad request" });
    expect(sarvam).not.toHaveBeenCalled();
  });

  it("accepts the edges", async () => {
    replies(() => new Response(sse("शानदार!")));
    expect((await post(JSON.stringify({ ...good, rep: 50, target: 50, depth: 0 }).padEnd(1023))).status).toBe(200);
    expect((await post({ ...good, rep: 1, target: 1, depth: 1 })).status).toBe(200);
  });

  it.each([[{}], [{ Origin: "https://evil.example" }], [{ Origin: "null" }]])("refuses origin %j", async (headers) => {
    expect((await post(good, headers as Record<string, string>)).status).toBe(403);
    expect(sarvam).not.toHaveBeenCalled();
  });

  it("refuses other methods and paths", async () => {
    expect((await send("/api/call")).status).toBe(405);
    expect((await send("/api/phrase", { method: "POST" })).status).toBe(405);
    expect((await send("/api/other")).status).toBe(404);
  });
});

describe("live line", () => {
  it("speaks the model's line and passes the audio on before it ends", async () => {
    let push!: ReadableStreamDefaultController<Uint8Array>;
    sarvam.mockImplementation(async (url) => new Response(url.endsWith("/chat/completions")
      ? sse("क्या कमाल ", "का शॉट!") : new ReadableStream<Uint8Array>({ start(c) { push = c; } })));
    const r = await post(good);
    expect(r.headers.get("Content-Type")).toBe("audio/pcm");
    expect(lineOf(r)).toBe("क्या कमाल का शॉट!");
    const reader = r.body!.getReader();
    push.enqueue(new Uint8Array([9, 8, 7]));
    expect([...(await reader.read()).value!]).toEqual([9, 8, 7]); // the voice has not finished yet
    push.close();
    expect((await reader.read()).done).toBe(true);
    const [, init] = callsTo("/text-to-speech/stream")[0];
    expect(JSON.parse(init.body as string)).toMatchObject({ text: "क्या कमाल का शॉट!", language_code: "hi-IN",
      model: "bulbul:v4-flash", speaker: "ratan_hi_sports", output_audio_codec: "linear16", speech_sample_rate: 24000 });
  });

  it("falls back after 1500 ms, even mid-stream", async () => {
    vi.useFakeTimers();
    replies(() => new Response(new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(bytes('data: {"choices":[{"delta":{"content":"क्या "}}]}\n\n')); },
    })));
    let settled = false;
    const pending = post({ ...good, trend: "slower" }).then((r) => { settled = true; return r; });
    await vi.advanceTimersByTimeAsync(1450);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(lineOf(await pending)).toBe(PHRASES["hi-IN"].slow);
    expect(callsTo("/chat/completions")[0][1].signal!.aborted).toBe(true);
  });

  it.each([
    ["the wrong rep number", sse("ये रहा नौवाँ धमाका!")], ["English", sse("What a shot!")], ["nothing", sse()],
    ["a stream that is cut off", 'data: {"choices":[{"delta":{"content":"क्या"}}]}\n\n'], ["junk", "data: {oops\n\n"],
  ])("falls back on %s", async (_name, body) => {
    replies(() => new Response(body));
    expect(lineOf(await post(good))).toBe(fallback(good));
  });

  it.each([429, 500, 502, 503])("retries %i once", async (status) => {
    const answers = [new Response("busy", { status }), new Response(sse("शानदार!"))];
    replies(() => answers.shift()!);
    expect(lineOf(await post(good))).toBe("शानदार!");
    expect(callsTo("/chat/completions")).toHaveLength(2);
  });

  it.each([402, 400, 401])("never retries %i", async (status) => {
    replies(() => new Response("no", { status }));
    expect(lineOf(await post(good))).toBe(fallback(good));
    expect(callsTo("/chat/completions")).toHaveLength(1);
  });

  it("returns and logs nothing private when Sarvam fails", async () => {
    const logs = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m));
    sarvam.mockImplementation(async () => new Response(`secret ${KEY}`, { status: 402 }));
    const r = await post(good, { Origin: SITE, "CF-Connecting-IP": "203.0.113.9" });
    expect(r.status).toBe(502);
    expect(await r.json()).toEqual({ error: "voice unavailable" });
    for (const log of logs) { expect(log).not.toHaveBeenCalled(); log.mockRestore(); }
  });
});

describe("reading the chat stream", () => {
  it("survives any split, even inside a letter", async () => {
    const all = bytes(sse("क्या ", "शानदार ", "शॉट").replaceAll("\n", "\r\n"));
    for (const size of [1, 2, 3, 7, 50]) {
      const chunks = [];
      for (let i = 0; i < all.length; i += size) chunks.push(all.slice(i, i + size));
      expect(await readLine(streamOf(...chunks))).toBe("क्या शानदार शॉट");
    }
  });
  it("stops at the first full sentence", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(bytes('data: {"choices":[{"delta":{"content":"क्या शॉट! और"}}]}\n\n')); }, cancel,
    });
    expect(clean(await readLine(body))).toBe("क्या शॉट!");
    expect(cancel).toHaveBeenCalled();
  });
});

describe("cleaning", () => {
  it.each([
    ["क्या शॉट है! अगली गेंद भी तैयार!", "क्या शॉट है!"],
    ["**क्या शॉट है** 🏏🔥!", "क्या शॉट है!"],
    ["\n- \"गज़ब की लय\"।\nदूसरा", "गज़ब की लय।"],
    ["(जोश में) और ये गया... छक्का!", "और ये गया, छक्का!"],
    ["7वाँ रेप — कमाल!", "सातवाँ रेप, कमाल!"],
    ["७ पूरे!", "सात पूरे!"],
    ["शाबाश 👨‍👩‍👧 चैंपियन", "शाबाश चैंपियन"],
    ["🔥🔥", ""],
  ])("%j -> %j", (raw, want) => expect(clean(raw)).toBe(want));

  it("caps at 90 characters on a word", () => {
    const line = clean("शानदार ".repeat(30));
    expect(line.length).toBeLessThanOrEqual(90);
    expect(line).toMatch(/^(शानदार )+शानदार$/);
    expect(clean("क".repeat(200))).toHaveLength(90);
  });

  it("allows only numbers from the data", () => {
    const e = { ...good, rep: 7, target: 12 };
    for (const ok of ["सातवाँ शॉट!", "सात पूरे, पांच बाकी!", "बारह की ओर!", "एक और शॉट!", "जान लगा दो!"]) {
      expect(fits(ok, e), ok).toBe(true);
    }
    for (const bad of ["आठवाँ शॉट!", "छठी गेंद!", "तीन बाकी!", "1.8 सेकंड!", "नाइस shot!", ""]) {
      expect(fits(bad, e), bad).toBe(false);
    }
  });
});

describe("prompt", () => {
  const user = (e: Partial<RepEvent>) => prompt({ ...good, ...e }, 0)[1].content;
  it("follows the data", () => {
    expect(user({ depth: 0.4 })).toContain("और नीचे");
    expect(user({ trend: "slower" })).toContain("हौसला");
    expect(user({ rep: 18 })).toContain("आख़िरी ओवर");
    expect(user({ rep: 41, target: 50 })).toContain("इकतालीस");
    for (let rep = 1; rep <= 50; rep++) expect(user({ rep, target: 50 })).not.toContain("undefined");
  });
  it("changes theme every rep, also when the ten minutes roll over", () => {
    for (let rep = 1; rep < 50; rep++) {
      expect(themeFor(rep, 0)).not.toBe(themeFor(rep + 1, 0));
      expect(themeFor(rep, 0)).not.toBe(themeFor(rep + 1, 600_000));
    }
  });
});

describe("GET /api/phrase", () => {
  it.each(["", "?lang=hi-IN", "?lang=hi-IN&id=n31", "?lang=xx&id=n1", "?lang=hi-IN&id=toString", "?lang=toString&id=name"])(
    "404 for %j", async (query) => {
      expect((await send("/api/phrase" + query)).status).toBe(404);
      expect(sarvam).not.toHaveBeenCalled();
    });

  it("asks Sarvam once, then uses the cache", async () => {
    sarvam.mockImplementation(async () => new Response(new Uint8Array([5, 6])));
    for (let i = 0; i < 2; i++) {
      const r = await send("/api/phrase?lang=hi-IN&id=n7");
      await Promise.all(waiting);
      expect(r.headers.get("Content-Type")).toBe("audio/mpeg");
      expect([...new Uint8Array(await r.arrayBuffer())]).toEqual([5, 6]);
    }
    expect(sarvam).toHaveBeenCalledTimes(1);
    const [[key, saved]] = [...store];
    expect(Object.fromEntries(new URL(key).searchParams)).toEqual(
      { lang: "hi-IN", id: "n7", text: "सात!", voice: "ratan_hi_sports" });
    expect(saved.headers.get("Cache-Control")).toBe("public, max-age=604800");
  });

  it("does not cache a failure", async () => {
    sarvam.mockImplementation(async () => new Response("no", { status: 402 }));
    expect((await send("/api/phrase?lang=hi-IN&id=n7")).status).toBe(502);
    expect(sarvam).toHaveBeenCalledTimes(1);
    expect(store.size).toBe(0);
  });
});

describe("rate limits", () => {
  it("answers 429 without calling Sarvam", async () => {
    limit.mockResolvedValue({ success: false });
    const headers = { Origin: SITE, "CF-Connecting-IP": "203.0.113.9" };
    for (const r of [await post(good, headers), await send("/api/phrase?lang=hi-IN&id=n7", { headers })]) {
      expect(r.status).toBe(429);
      expect(await r.text()).not.toContain("203.0.113.9");
    }
    expect(limit).toHaveBeenCalledWith({ key: "203.0.113.9" });
    expect(sarvam).not.toHaveBeenCalled();
  });
});

describe("the player card", () => {
  const card = { lang: "hi-IN", total: 82, depth: 30, control: 15, tempo: 20, finish: 17, reps: 17, target: 20,
    best: "tempo", fix: "lean", faults: { shallow: 0, lean: 5, knees: 0, drop: 0 } };
  const ask = (body: unknown, Origin = SITE) => send("/api/card", { method: "POST", headers: { Origin }, body: JSON.stringify(body) });
  const said = (r: Response) => decodeURIComponent(r.headers.get("x-line")!);

  it("reads the score, live praise and the fixed tip", async () => {
    replies(() => new Response(streamOf(bytes(sse("क्या लय है!")))));
    expect(said(await ask(card))).toBe("आपका स्कोर, सौ में से 82! क्या लय है!");
    expect(JSON.parse(callsTo("/text-to-speech/stream")[0][1].body as string).text)
      .toBe(`आपका स्कोर, सौ में से 82! क्या लय है! अगली पारी के लिए: ${PHRASES["hi-IN"].lean}`);
  });
  it("uses stock praise when the model fails or invents a number, and no tip without a fault", async () => {
    for (const line of [() => new Response("no", { status: 402 }), () => new Response(streamOf(bytes(sse("पूरे नब्बे अंक, बीस रेप!"))))]) {
      replies(line);
      expect(said(await ask({ ...card, fix: null }))).toBe("आपका स्कोर, सौ में से 82! लय ऐसी, जैसे टेस्ट मैच की पारी!");
    }
  });
  it("refuses anything else", async () => {
    for (const bad of [{ ...card, total: 101 }, { ...card, total: 1.5 }, { ...card, best: "body" }, { ...card, fix: "x" },
      { ...card, text: "hi" }, { ...card, lang: "toString" }, good, null]) expect((await ask(bad)).status).toBe(400);
    expect((await ask(card, "https://other.example")).status).toBe(403);
    expect((await post(card)).status).toBe(400);
    expect(sarvam).not.toHaveBeenCalled();
  });
});
