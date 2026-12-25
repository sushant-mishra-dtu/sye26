// Measures how quickly Sarvam speech and commentary come back.
// node --env-file=.env scripts/latency-api.mjs   (writes docs/latency-api.json)
import { mkdir, writeFile } from "node:fs/promises";

const API = "https://api.sarvam.ai";
const headers = { "api-subscription-key": process.env.SARVAM_API_KEY, "Content-Type": "application/json" };
const RATE = 24000;
const RUNS = 8;
const VOICE = { model: "bulbul:v4-flash", speaker: "ratan_hi_sports", language_code: "hi-IN" };
const LINES = {
  count: "सात!",
  shout: "और ये लगा शानदार छक्का!",
  line: "क्या कमाल की लय है! सातवाँ स्क्वाट भी पूरा, और खिलाड़ी अभी भी पूरे जोश में दिख रहा है!",
};
const SYSTEM = "तुम जोशीले हिंदी क्रिकेट कमेंटेटर हो और जिम में स्क्वाट की लाइव कमेंट्री कर रहे हो। " +
  "सिर्फ़ एक छोटा वाक्य बोलो, ज़्यादा से ज़्यादा 12 शब्द। कोई इमोजी या markdown नहीं।";

async function post(path, body) {
  const r = await fetch(API + path, { method: "POST", headers, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  return r;
}

async function speak(text, t0 = performance.now()) {
  const r = await post("/text-to-speech/stream", {
    ...VOICE, text, output_audio_codec: "linear16", speech_sample_rate: RATE });
  let first;
  const parts = [];
  for await (const c of r.body) { first ??= performance.now() - t0; parts.push(c); }
  const pcm = Buffer.concat(parts);
  // Leading silence delays the voice just as much as the network does.
  let i = 0;
  while (i + 1 < pcm.length && Math.abs(pcm.readInt16LE(i)) < 650) i += 2;
  return { first_ms: first, total_ms: performance.now() - t0, silence_ms: i / 2 / RATE * 1000,
    audio_ms: pcm.length / 2 / RATE * 1000, pcm };
}

async function comment(rep) {
  const t0 = performance.now();
  const r = await post("/v2/chat/completions", {
    model: "sarvam-105b-conversations", stream: true, max_tokens: 60,
    messages: [{ role: "system", content: SYSTEM },
      { role: "user", content: `रेप ${rep}/12, रफ़्तार ${(1.8 + rep / 10).toFixed(1)} सेकंड, गहराई ${rep % 3 ? "अच्छी" : "कम"}` }] });
  let first, text = "", buf = "";
  const dec = new TextDecoder();
  for await (const c of r.body) {
    buf += dec.decode(c, { stream: true });
    const rows = buf.split("\n"); buf = rows.pop();
    for (const row of rows) {
      const data = row.replace(/^data:\s*/, "").trim();
      if (!row.startsWith("data:") || data === "[DONE]") continue;
      const d = JSON.parse(data).choices?.[0]?.delta?.content;
      if (d) { first ??= performance.now() - t0; text += d; }
    }
  }
  const written = performance.now() - t0;
  const audio = await speak(text.trim(), t0);
  return { text: text.trim(), first_token_ms: first, written_ms: written,
    first_audio_ms: audio.first_ms, silence_ms: audio.silence_ms, audio_ms: audio.audio_ms };
}

const stat = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return { median: Math.round(s[Math.floor(s.length / 2)]), min: Math.round(s[0]), max: Math.round(s.at(-1)) };
};
const summarise = (rows) => Object.fromEntries(Object.keys(rows[0])
  .filter((k) => typeof rows[0][k] === "number").map((k) => [k, stat(rows.map((r) => r[k]))]));

const wav = (pcm) => {
  const h = Buffer.alloc(44);
  h.write("RIFF"); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28);
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
};

await speak("शुरू"); // open the connection first, so handshakes are not counted
const speech = Object.fromEntries(Object.keys(LINES).map((k) => [k, []]));
const live = [];
await mkdir("data/latency", { recursive: true });
for (let n = 0; n < RUNS; n++) {
  for (const [k, text] of Object.entries(LINES)) {
    const { pcm, ...t } = await speak(text);
    speech[k].push(t);
    if (n === 0) await writeFile(`data/latency/${k}.wav`, wav(pcm));
  }
  live.push(await comment(n + 1));
}
const out = {
  measured: new Date().toISOString(), runs: RUNS, voice: VOICE, node: process.version,
  note: "Milliseconds, from the developer's computer, over an already open connection.",
  speech: Object.fromEntries(Object.entries(speech).map(([k, v]) => [k, { text: LINES[k], ...summarise(v) }])),
  live_commentary: { ...summarise(live), samples: live.map((l) => l.text) },
};
await mkdir("docs", { recursive: true });
await writeFile("docs/latency-api.json", JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(out, null, 1));
