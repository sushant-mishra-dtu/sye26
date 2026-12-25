// Calls a running copy of the app the way the phone does.  node scripts/check-live.mjs <url>
import { PHRASES } from "../shared/phrases.ts";
const url = process.argv[2] ?? "http://localhost:8787";
const Origin = new URL(url).origin;
const t = () => performance.now();
let t0 = t();
const clips = await Promise.all(Object.keys(PHRASES["hi-IN"]).map(async (id) => {
  const r = await fetch(`${url}/api/phrase?lang=hi-IN&id=${id}`);
  return [id, r.status, (await r.arrayBuffer()).byteLength];
}));
const bad = clips.filter(([, s, n]) => s !== 200 || n < 2000);
console.log(`${clips.length} clips in ${Math.round(t() - t0)} ms, bad: ${JSON.stringify(bad)}`);
const event = { lang: "hi-IN", exercise: "squat", rep: 2, target: 10, secs: 2.6, depth: 0.85, trend: "steady" };
const post = (body, origin = Origin) => fetch(`${url}/api/call`, { method: "POST",
  headers: { "Content-Type": "application/json", Origin: origin }, body: JSON.stringify(body) });
for (const change of [{}, { rep: 5, depth: 0.5 }, { rep: 7, trend: "slower" }, { rep: 8, depth: 0.95 }]) {
  t0 = t();
  const r = await post({ ...event, ...change });
  let first, bytes = 0;
  for await (const c of r.body) { first ??= t() - t0; bytes += c.length; }
  console.log(r.status, `first audio ${Math.round(first)} ms, ${(bytes / 48000).toFixed(1)} s:`, decodeURIComponent(r.headers.get("x-line") ?? ""));
}
console.log("extra field:", (await post({ ...event, note: "hi" })).status, " other site:", (await post(event, "https://example.com")).status,
  " unknown phrase:", (await fetch(`${url}/api/phrase?lang=hi-IN&id=zzz`)).status);
