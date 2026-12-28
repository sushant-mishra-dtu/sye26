import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHRASES } from "../shared/phrases";
import { MAX, quality, tipsFor, tipText } from "../shared/tips";
import type { CardEvent, Tip } from "../shared/types";
import { cardEvent, scoreSet } from "../src/score";
import type { Fault } from "../src/form";
import worker, { type Env } from "../worker/index";

const SITE = "https://gym.example";
const KEY = "test-key-123";
const none = { shallow: 0, lean: 0, knees: 0, drop: 0 };
/** A full set of 10 with a few leaning and one shallow rep. */
const card: CardEvent = { lang: "hi-IN", total: 82, depth: 32, control: 18, tempo: 12, finish: 20, reps: 10, target: 10,
  best: "finish", fix: "lean", faults: { ...none, lean: 3, shallow: 1 } };
const rep = (faults: Fault[] = [], secs = 2, depth = 1) =>
  ({ secs, depth, form: { view: "side" as const, faults, leanDeg: null, kneeRatio: null, control: 1 } });

describe("which tips a set supports", () => {
  it("offers only what the numbers show", () => {
    expect(tipsFor(card)).toEqual(["lean", "shallow", "tempo"]);
    expect(tipsFor({ ...card, faults: none, fix: null, depth: 35, tempo: 20 })).toEqual(["more"]);
    expect(tipsFor({ ...card, faults: { ...none, knees: 1 }, fix: null, depth: 35, tempo: 20 })).toEqual(["knees", "more"]);
  });
  it("does not mistake missing reps for poor depth or tempo", () => {
    const half = cardEvent(Array.from({ length: 5 }, () => rep()), 10, "hi-IN");
    expect([half.depth, quality(half, "depth"), quality(half, "tempo")]).toEqual([18, 100, 100]);
    expect(tipsFor(half)).toEqual(["finish"]);
    expect(tipsFor(cardEvent([rep(), rep()], 10, "hi-IN"))).toEqual(["finish"]); // too few reps to judge tempo
  });
  it("has a line for every tip", () => {
    for (const tip of ["shallow", "lean", "knees", "drop", "tempo", "finish", "more"] as Tip[]) {
      expect(tipText(tip, "hi-IN")).toMatch(/\p{Script=Devanagari}/u);
    }
  });
});

describe("the card the phone sends", () => {
  it("matches the score, and counts each fault once a rep", () => {
    const reps = [rep(["lean", "shallow"]), rep(["lean"], 3), rep([], 2, 0.6)];
    const sent = cardEvent(reps, 6, "hi-IN");
    const score = scoreSet(reps, 6);
    expect(sent).toEqual({ lang: "hi-IN", ...score, reps: 3, target: 6, faults: { ...none, lean: 2, shallow: 1 } });
    expect(sent.total).toBe(sent.depth + sent.control + sent.tempo + sent.finish);
  });
  it("adds up to 100 at most", () => expect(MAX.depth + MAX.control + MAX.tempo + MAX.finish).toBe(100));
});

describe("POST /api/card with Prism", () => {
  const limit = async () => ({ success: true });
  const env: Env = { SARVAM_API_KEY: KEY, CALL_LIMIT: { limit }, PHRASE_LIMIT: { limit } };
  const sarvam = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  const ask = (body: unknown = card) => worker.fetch(new Request(`${SITE}/api/card`, { method: "POST",
    headers: { Origin: SITE }, body: JSON.stringify(body) }), env, { waitUntil: () => {} });
  const bodyTo = (end: string) => JSON.parse(sarvam.mock.calls.find(([url]) => url.endsWith(end))![1].body as string);
  const prism = (answer: () => Response | Promise<Response>) => sarvam.mockImplementation(async (url) =>
    url.endsWith("/v2/systemone") ? answer()
      : url.endsWith("/chat/completions") ? new Response('data: {"choices":[{"delta":{"content":"क्या लय है!"}}]}\n\ndata: [DONE]\n\n')
      : new Response(new Uint8Array([1, 2])));
  const picks = (choice: unknown) => () => Response.json({ model: "sarvam-prism", usage: { input_tokens: 90, output_tokens: 0 },
    answers: { next: { type: "choice", choice, confidence: 0.7, probabilities: {} } } });
  const tipOf = (r: Response) => [r.headers.get("x-tip"), r.headers.get("x-tip-by")];

  beforeEach(() => { sarvam.mockReset(); vi.stubGlobal("fetch", sarvam); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it("shows and speaks the tip Prism picked", async () => {
    prism(picks("tempo"));
    const r = await ask();
    expect(tipOf(r)).toEqual(["tempo", "prism"]);
    expect(decodeURIComponent(r.headers.get("x-line")!)).toBe("आपका स्कोर, सौ में से 82! क्या लय है!");
    expect(bodyTo("/text-to-speech/stream").text)
      .toBe(`आपका स्कोर, सौ में से 82! क्या लय है! अगली पारी के लिए: ${tipText("tempo", "hi-IN")}`);
  });

  it("asks in the documented shape, with numbers and fixed labels only", async () => {
    prism(picks("lean"));
    await ask();
    const [, init] = sarvam.mock.calls.find(([url]) => url === "https://api.sarvam.ai/v2/systemone")!;
    expect(init.headers).toMatchObject({ "api-subscription-key": KEY, "Content-Type": "application/json" });
    const body = bodyTo("/v2/systemone");
    expect(Object.keys(body).sort()).toEqual(["model", "questions", "state"]); // Prism refuses extra settings
    expect(body.model).toBe("sarvam-prism");
    expect(Object.keys(body.questions)).toEqual(["next"]);
    expect(Object.keys(body.questions.next).sort()).toEqual(["criteria", "instructions", "type"]);
    expect(body.questions.next.type).toBe("choice");
    expect(Object.keys(body.questions.next.criteria)).toEqual(["lean", "shallow", "tempo"]);
    expect(body.state).toEqual({ exercise: "squat", reps_done: 10, reps_planned: 10, score_out_of_100: 82,
      depth_percent: 91, control_percent: 72, steady_tempo_percent: 60,
      reps_with_fault: { too_shallow: 1, chest_dropped_forward: 3, knees_caved_in: 0, dropped_too_fast: 0 } });
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["an error", () => new Response(`secret ${KEY}`, { status: 422 })],
    ["no credits", () => new Response("no", { status: 402 })],
    ["a tip it was not offered", picks("knees")], ["an inherited name", picks("toString")],
    ["an odd answer", picks(null)], ["another shape", () => Response.json({ answers: {} })],
    ["junk", () => new Response("{oops")], ["no connection", () => Promise.reject(new Error("offline"))],
  ])("keeps the app's own tip, not labelled as Prism, on %s", async (_name, answer) => {
    prism(answer);
    const r = await ask();
    expect(r.status).toBe(200);
    expect(tipOf(r)).toEqual(["lean", "app"]);
    expect(bodyTo("/text-to-speech/stream").text).toContain(PHRASES["hi-IN"].lean);
  });

  it("does not wait for a slow Prism", async () => {
    vi.useFakeTimers();
    prism(() => new Promise(() => {}));
    let r: Response | undefined;
    void ask().then((x) => { r = x; });
    await vi.advanceTimersByTimeAsync(2400);
    expect(r).toBeUndefined();
    await vi.advanceTimersByTimeAsync(200);
    expect(tipOf(r!)).toEqual(["lean", "app"]);
  });

  it("does not ask when only one tip fits, and shows that one as the app's", async () => {
    prism(picks("more"));
    const perfect = { ...card, total: 100, depth: 35, control: 25, tempo: 20, fix: null, faults: none };
    expect(tipOf(await ask(perfect))).toEqual(["more", "app"]);
    expect(sarvam.mock.calls.some(([url]) => url.endsWith("/v2/systemone"))).toBe(false);
  });

  it("shows no tip when Prism fails and the app has none of its own", async () => {
    prism(() => new Response("no", { status: 422 }));
    expect(tipOf(await ask({ ...card, fix: null, faults: none }))).toEqual([null, null]);
  });

  it("refuses numbers that cannot be a real set", async () => {
    for (const bad of [{ ...card, total: 81 }, { ...card, depth: 36, total: 86 }, { ...card, reps: 0 }, { ...card, reps: 11 },
      { ...card, target: 51 }, { ...card, faults: { ...none, lean: 11 } }, { ...card, faults: { ...none, lean: -1 } },
      { ...card, faults: none }, { ...card, faults: { lean: 3 } }, { ...card, faults: { ...card.faults, note: "hi" } },
      { ...card, faults: null }, { ...card, faults: [3] }]) expect((await ask(bad)).status, JSON.stringify(bad)).toBe(400);
    expect(sarvam).not.toHaveBeenCalled();
  });
});
