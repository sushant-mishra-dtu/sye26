import { PHRASES } from "../shared/phrases";
import { tipText } from "../shared/tips";
import type { CardEvent, Heard, Lang, RepEvent, Tip } from "../shared/types";
import { Commentator } from "./audio";
import { FormWatcher, type Fault, type RepForm } from "./form";
import { WorkoutLog } from "./log";
import { startMic } from "./mic";
import { startPose, type PoseFrame } from "./pose";
import { SquatCounter } from "./reps";
import { cardEvent, scoreSet } from "./score";
import { Budget } from "./speech";

const LANG: Lang = "hi-IN";
const el = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const video = el<HTMLVideoElement>("cam");
const bones = el<HTMLCanvasElement>("bones");
const voice = new Commentator();
const debug = new URLSearchParams(location.search).has("debug");

interface Rep { n: number; secs: number; depth: number; form: RepForm }
interface Match {
  target: number; reps: Rep[]; started: boolean; over: boolean;
  counter: SquatCounter; form: FormWatcher; told: Partial<Record<Fault, number>>; card?: Promise<Response>;
  stopPose?: () => void; stream?: MediaStream; lock?: WakeLockSentinel;
  timers: number[]; delays: number[]; unseenSince: number;
}
let match: Match | null = null;

const show = (screen: "home" | "play" | "result") => { document.body.dataset.screen = screen; };
const say = (text: string) => { el("msg").textContent = text; };

/** The clips this set can need. Fetched before the set, so a shout never waits for the network. */
async function loadClips(target: number) {
  const ids = Object.keys(PHRASES[LANG]).filter((id) => !/^n\d+$/.test(id) || Number(id.slice(1)) <= target);
  const missing = ids.filter((id) => !voice.has(id));
  let done = 0;
  await Promise.all(missing.map(async (id) => {
    const r = await fetch(`/api/phrase?lang=${LANG}&id=${id}`);
    if (!r.ok) throw new Error("voice");
    await voice.load(id, await r.arrayBuffer());
    say(`कमेंटेटर तैयार हो रहा है ${Math.round((++done / missing.length) * 100)}%`);
  }));
}

function camera() {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: "user", width: { ideal: 640 }, height: { ideal: 480 }, frameRate: { ideal: 30 } },
  });
}

async function begin() {
  const go = el<HTMLButtonElement>("go");
  if (go.disabled || match) return; // a voice command can arrive while a set is starting
  go.disabled = true;
  const target = Number(document.querySelector<HTMLInputElement>("[name=target]:checked")!.value);
  const m: Match = { target, reps: [], started: false, over: false, counter: new SquatCounter(),
    form: new FormWatcher(), told: {},
    timers: [], delays: [], unseenSince: 0 };
  try {
    const unlocked = voice.unlock(); // must be called inside the tap
    say("कैमरा चालू कीजिए");
    m.stream = await camera();
    await unlocked;
    video.srcObject = m.stream;
    await video.play();
    await loadClips(target);
    m.lock = await navigator.wakeLock?.request("screen").catch(() => undefined);
    match = m;
    el("reps").textContent = "0";
    el("of").textContent = String(target);
    el("pace").textContent = "–";
    el("line").textContent = "";
    el("hint").textContent = "कैमरे में पूरा शरीर दिखाइए";
    show("play");
    m.stopPose = await startPose(video, (f) => onFrame(m, f));
    if (m.over) m.stopPose();
    say("");
  } catch (e) {
    const name = (e as Error).name;
    clean(m);
    match = null;
    show("home");
    say(name === "NotAllowedError" ? "कैमरे की इजाज़त चाहिए। Allow the camera, then try again."
      : name === "NotFoundError" ? "कैमरा नहीं मिला। No camera found."
      : "शुरू नहीं हो पाया। Could not start. Check the network and try again.");
    if (debug) console.error(e);
  } finally {
    go.disabled = false;
  }
}

function onFrame(m: Match, frame: PoseFrame | null) {
  if (m.over) return;
  const now = performance.now();
  drawBones(frame);
  const update = m.counter.update(frame?.world ?? [], frame?.timeMs ?? now);
  const seen = update.phase !== "unseen" && frame !== null;
  if (seen) m.unseenSince = 0;
  else m.unseenSince ||= now;

  if (!m.started) {
    if (!seen) return;
    m.started = true;
    el("hint").textContent = "";
    voice.shout("start");
  } else {
    const lost = m.unseenSince > 0 && now - m.unseenSince > 2500;
    const hint = el("hint");
    if (lost && !hint.textContent) { hint.textContent = "कैमरे में पूरा शरीर दिखाइए"; voice.shout("lost"); }
    if (!lost && hint.textContent) hint.textContent = "";
  }
  el("depth").style.transform = `scaleX(${update.depth.toFixed(3)})`;
  // The camera keeps running during the victory line, but the set is over.
  if (seen && m.reps.length < m.target) {
    const fault = m.form.update(frame.world, frame.timeMs, update.depth);
    if (update.rep) onRep(m, { ...update.rep, form: m.form.finishRep(update.rep) }, frame);
    // Lean and drop show on the way down, so there is time to say it now. Knees show just before the count.
    else if ((fault === "lean" || fault === "drop") && mayTell(m, fault)) correct(m, fault);
  }
  if (debug) {
    showDebug(m, frame);
    trace.push([Math.round(frame?.timeMs ?? now), Number(update.depth.toFixed(3)), update.rep?.secs ?? 0]);
  }
}

/** The same correction at most every third rep: a coach who repeats himself is noise. */
const mayTell = (m: Match, fault: Fault) => m.reps.length - (m.told[fault] ?? -9) >= 3;
function correct(m: Match, fault: Fault) {
  m.told[fault] = m.reps.length;
  voice.shout(fault);
  showLine(PHRASES[LANG][fault]);
}

function onRep(m: Match, rep: Rep, frame: PoseFrame) {
  // Sound first, screen second. The last count silences any commentary still running.
  if (rep.n >= m.target) voice.stop();
  const wait = voice.shout(`n${rep.n}`);
  m.delays.push(performance.now() - frame.timeMs + Math.max(0, wait));
  m.reps.push(rep);
  const count = el("reps").parentElement!;
  el("reps").textContent = String(rep.n);
  count.classList.remove("hit");
  void count.offsetWidth; // restarts the animation
  count.classList.add("hit");
  el("pace").textContent = `${rep.secs.toFixed(1)}s`;

  if (rep.n >= m.target) {
    later(m, 700, () => voice.shout("done"));
    m.card = askCard(m); // written during the victory shout
    later(m, 3600, () => finish(m));
    return;
  }
  const left = m.target - rep.n;
  const stock = left === 1 ? "last" : left === 3 ? "last3" : rep.n === 4 ? "four" : rep.n === 6 ? "six" : "";
  const fault = (["knees", "shallow"] as const).find((f) => rep.form.faults.includes(f) && mayTell(m, f));
  if (fault && left > 1) later(m, 650, () => correct(m, fault));
  else if (stock) { later(m, 650, () => voice.shout(stock)); showLine(PHRASES[LANG][stock]); }
  else void callLive(m, rep);
}

function trend(m: Match): RepEvent["trend"] {
  const past = m.reps.slice(-4, -1);
  if (past.length < 2) return "steady";
  const ratio = m.reps.at(-1)!.secs / (past.reduce((s, r) => s + r.secs, 0) / past.length);
  return ratio < 0.85 ? "faster" : ratio > 1.2 ? "slower" : "steady";
}

const post = (path: string, body: RepEvent | CardEvent) => fetch(path, { method: "POST",
  headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });

function askCard(m: Match) {
  const asked = post("/api/card", cardEvent(m.reps, m.target, LANG));
  asked.catch(() => {}); // handled in readCard
  return asked;
}

function showTip(tip: Tip | null, byPrism = false) {
  el("r-tip").hidden = !tip;
  el("r-next").textContent = tip ? tipText(tip, LANG) : "";
  el("r-by").hidden = !byPrism;
}

let cardShown = 0;
async function readCard(card: Promise<Response>) {
  const id = ++cardShown;
  try {
    const r = await card;
    if (!r.ok || !r.body) return;
    if (id !== cardShown || document.body.dataset.screen !== "result") { void r.body.cancel(); return; }
    el("r-line").textContent = decodeURIComponent(r.headers.get("x-line") ?? "");
    const tip = r.headers.get("x-tip") as Tip | null; // one of our own names, set by our server
    if (tip) showTip(tip, r.headers.get("x-tip-by") === "prism");
    voice.stop();
    await voice.live(r.body);
  } catch (e) {
    if (debug) console.warn(e); // the card on screen is complete without the voice
  }
}

let calling = false;
async function callLive(m: Match, rep: Rep) {
  if (calling) return; // the last line is still being spoken
  calling = true;
  try {
    const event: RepEvent = { lang: LANG, exercise: "squat", rep: rep.n, target: m.target,
      secs: Math.round(rep.secs * 10) / 10, depth: Math.round(rep.depth * 100) / 100, trend: trend(m) };
    const r = await post("/api/call", event);
    if (!r.ok || !r.body) return; // the counts carry on without it
    if (m.over || m.reps.length >= m.target) { void r.body.cancel(); return; }
    showLine(decodeURIComponent(r.headers.get("x-line") ?? ""));
    await voice.live(r.body);
  } catch (e) {
    if (debug) console.warn(e);
  } finally {
    calling = false;
  }
}

const showLine = (text: string) => { el("line").textContent = text; };
const later = (m: Match, ms: number, fn: () => void) => {
  m.timers.push(window.setTimeout(() => { if (!m.over) fn(); }, ms));
};

function clean(m: Match) {
  m.over = true;
  m.timers.forEach(clearTimeout);
  m.stopPose?.();
  m.stream?.getTracks().forEach((t) => t.stop());
  void m.lock?.release().catch(() => {});
}

function finish(m: Match) {
  if (m.over) return;
  clean(m);
  match = null;
  const n = m.reps.length;
  el("r-reps").textContent = String(n);
  el("r-pace").textContent = n ? `${(m.reps.reduce((s, r) => s + r.secs, 0) / n).toFixed(1)}s` : "–";
  const card = scoreSet(m.reps, m.target);
  el("r-total").textContent = String(card.total);
  for (const [part, max] of [["depth", 35], ["control", 25], ["tempo", 20], ["finish", 20]] as const) {
    el(`r-${part}`).textContent = `${card[part]}/${max}`;
    el(`b-${part}`).style.transform = `scaleX(${card[part] / max})`;
  }
  el("r-line").textContent = "";
  showTip(card.fix); // Prism's pick replaces it, if it comes
  show("result");
  if (n) void readCard(m.card ?? askCard(m));
}

// Shoulders, arms, hips and legs.
const LINKS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [24, 26], [26, 28]];
function drawBones(frame: PoseFrame | null) {
  const w = (bones.width = video.videoWidth), h = (bones.height = video.videoHeight);
  const g = bones.getContext("2d")!;
  if (!frame) return;
  g.strokeStyle = "#ffb21a";
  g.lineWidth = Math.max(3, w / 130);
  g.lineCap = "round";
  g.beginPath();
  for (const [a, b] of LINKS) {
    const p = frame.image[a], q = frame.image[b];
    if (Math.min(p.visibility, q.visibility) < 0.4) continue;
    g.moveTo(p.x * w, p.y * h);
    g.lineTo(q.x * w, q.y * h);
  }
  g.stroke();
}

/** With ?debug: time, depth and rep seconds of every frame, for tuning the thresholds. */
const trace: number[][] = [];
if (debug) Object.assign(window, { trace });
const frames: number[] = [];
function showDebug(m: Match, frame: PoseFrame | null) {
  const now = performance.now();
  frames.push(now);
  while (frames[0] < now - 1000) frames.shift();
  const d = [...m.delays].sort((a, b) => a - b);
  el("debug").hidden = false;
  el("debug").textContent = `${frames.length} fps  pose ${frame?.inferMs.toFixed(0) ?? "-"} ms\n` +
    `rep to sound: last ${m.delays.at(-1)?.toFixed(0) ?? "-"} ms\n` +
    `median ${d.length ? d[d.length >> 1].toFixed(0) : "-"} ms  worst ${d.at(-1)?.toFixed(0) ?? "-"} ms`;
}

// Voice commands. Off until the player turns them on.
const budget = new Budget(8); // the server allows 30 requests a minute, shared with the live commentary
const log = new WorkoutLog({ // reading localStorage throws when the browser blocks it
  getItem: (key) => localStorage.getItem(key), setItem: (key, value) => localStorage.setItem(key, value) });
const heard = (text: string) => { el("heard").textContent = text; };
const PROMPT = "🎤 “अगला सेट”, “बस” या “40 किलो, 10 रेप”";
let stopMic: (() => void) | null = null;
let hearing = false;

function micOff(text = "") {
  stopMic?.();
  stopMic = null;
  voice.setMic(false);
  document.body.dataset.ear = "off";
  el("ear").setAttribute("aria-pressed", "false");
  say(text);
}

async function toggleMic() {
  if (stopMic) { micOff(); return; }
  const ear = el<HTMLButtonElement>("ear");
  ear.disabled = true;
  try {
    const unlocked = voice.unlock(); // so that a set started by voice may make sound
    voice.setMic(true);
    stopMic = await startMic(() => voice.speaking || document.hidden, (wav) => void hear(wav),
      () => micOff("माइक बंद हो गया। The microphone stopped."));
    await unlocked;
    document.body.dataset.ear = "on";
    ear.setAttribute("aria-pressed", "true");
    heard(PROMPT);
    say("");
  } catch (e) {
    micOff((e as Error).name === "NotAllowedError" ? "माइक की इजाज़त चाहिए। Allow the microphone, then try again."
      : "माइक नहीं चला। Could not use the microphone.");
    if (debug) console.error(e);
  } finally {
    ear.disabled = false;
  }
}

async function hear(wav: ArrayBuffer) {
  if (hearing) return;
  if (!budget.take(Date.now())) { heard("थोड़ा रुककर बोलिए · Wait a moment"); return; }
  hearing = true;
  const during = match; // "बस" may only stop the set it was said in
  try {
    const r = await fetch(`/api/voice?lang=${LANG}`, { method: "POST", headers: { "Content-Type": "audio/wav" },
      body: wav, signal: AbortSignal.timeout(8000) });
    if (r.status === 429) budget.pause(Date.now(), 60_000);
    if (!r.ok) throw new Error(`voice ${r.status}`);
    const { command, text } = await r.json() as Heard;
    if (!stopMic) return; // turned off while waiting
    if (command?.do === "start" && !match) {
      heard("✓ अगला सेट");
      newSet();
      void begin();
    } else if (command?.do === "stop" && match && match === during) {
      heard("✓ बस");
      voice.stop();
      finish(match);
    } else if (command?.do === "log") {
      const saved = log.add({ at: Date.now(), kg: command.kg, reps: command.reps });
      heard(saved ? `✓ ${command.kg} किलो × ${command.reps}` : "डायरी सेव नहीं हुई · Could not save");
      showLog();
    } else heard(debug ? `? ${text}` : PROMPT);
  } catch (e) {
    heard("सुन नहीं पाया · Could not hear, try again");
    if (debug) console.warn(e);
  } finally {
    hearing = false;
  }
}

function showLog() {
  const today = log.today(Date.now());
  for (const box of document.querySelectorAll<HTMLElement>(".log")) {
    box.hidden = !today.length;
    box.querySelector("ol")!.replaceChildren(...today.slice(-3).reverse().map((e) => {
      const row = document.createElement("li"), remove = document.createElement("button");
      row.textContent = `${e.kg} किलो × ${e.reps}`;
      remove.textContent = "हटाएँ";
      remove.setAttribute("aria-label", `हटाएँ: ${e.kg} किलो, ${e.reps} रेप`);
      remove.addEventListener("click", () => { log.remove(e.at); showLog(); });
      row.append(remove);
      return row;
    }));
  }
}

/** Leaves the score card for the home screen. */
function newSet() { cardShown++; voice.stop(); say(""); show("home"); }

voice.onLevel = (level) => { el("meter").style.transform = `scaleX(${level.toFixed(3)})`; };
el("go").addEventListener("click", () => void begin());
el("stop").addEventListener("click", () => { voice.stop(); if (match) finish(match); });
el("again").addEventListener("click", newSet);
el("ear").addEventListener("click", () => void toggleMic());
showLog();
