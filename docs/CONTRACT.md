# How the pieces fit

Phone camera -> `src/pose.ts` -> `src/reps.ts` -> `src/audio.ts` (count at once) and `POST /api/call` (live line).

Shared types are in `shared/types.ts`, fixed lines in `shared/phrases.ts`.

## Server: `worker/index.ts` (Cloudflare Worker, also serves the built app)
- `GET /api/phrase?lang=hi-IN&id=n7` -> `audio/mpeg`, Bulbul v4 Flash. Cached at the edge.
- `POST /api/call` with a `RepEvent` -> Sarvam 105B Conversations writes one line, Bulbul streams it back as
  raw PCM: 16-bit little-endian mono 24000 Hz, `Content-Type: audio/pcm`, header `x-line` = URI-encoded text.
- Errors: JSON `{"error": "<short safe message>"}` with a fitting status. The key never leaves the server.

## Rep counter: `src/reps.ts` (pure, no DOM)
```ts
export interface Point { x: number; y: number; z: number; visibility: number }
export type RepUpdate = { phase: "up" | "down" | "unseen"; depth: number;  // live depth 0-1
  rep?: { n: number; secs: number; depth: number } };                       // only on the frame a rep completes
export class SquatCounter { update(world: Point[], timeMs: number): RepUpdate; reset(): void }
```
## Pose: `src/pose.ts`
```ts
export interface PoseFrame { image: Point[]; world: Point[]; timeMs: number; inferMs: number }
export async function startPose(video: HTMLVideoElement, onFrame: (f: PoseFrame | null) => void): Promise<() => void>
```
## Audio: `src/audio.ts`
```ts
export class Commentator {
  unlock(): Promise<void>;                               // call inside a tap
  load(id: string, clip: ArrayBuffer): Promise<void>;    // decode a stock clip
  has(id: string): boolean;
  shout(id: string): number;                             // plays now; returns estimated ms until it is heard, -1 if missing
  live(pcm: ReadableStream<Uint8Array>): Promise<boolean>; // streams a line; false if it was dropped
  stop(): void;
  setMic(on: boolean): void;                             // before the microphone opens, and after it closes
  readonly speaking: boolean;                            // true while a shout or a live line plays
  onLevel?: (level: number) => void;                     // 0-1, for the on-screen meter
}
```
Counts always play at once. While a shout plays, a live line drops to a quarter of its volume, then comes back.
Only one live line at a time: a new one is dropped while another is still playing.

## Score card
`POST /api/card` with `CardEvent` (`shared/types.ts`) answers like `/api/call`: streamed PCM plus `x-line`.
The score and the tip are fixed text; only the praise is written by the model.

The tip is the one thing to work on next. `tipsFor` in `shared/tips.ts` lists the tips the numbers support, and Sarvam
Prism (`POST /v2/systemone`, a `choice` question) picks one. It gets numbers and fixed labels only, and has 2.5 seconds.
- `x-line` is the score and the praise. The voice also reads the tip, which comes separately in `x-tip`, a `Tip` name.
- `x-tip-by` is `prism`, or `app` when Prism was late, failed or had fewer than two tips to choose from. Then the tip is
  `fix`, the app's own choice, or else the only tip that fits. Without a tip, both headers are missing.
- Languages added later need the three lines in `shared/tips.ts`.

## Voice commands
`src/mic.ts` (microphone) -> `src/speech.ts` (finds a short phrase, makes a WAV; pure) -> `POST /api/voice`
-> `shared/commands.ts` (text to command; pure) -> `src/main.ts` acts on it.

- `POST /api/voice?lang=hi-IN` with a WAV body: 16-bit mono 16 kHz, plain 44-byte header, 0.2 to 6 seconds.
  Same-origin only, and it counts towards `CALL_LIMIT` like the live lines. The app sends at most 8 a minute.
- The server sends the clip to Saaras v4 (`/speech-to-text`, mode `codemix`) and answers with `Heard` from
  `shared/types.ts`: `{ "command": { "do": "start" } | { "do": "stop" } | { "do": "log", "kg": 40, "reps": 10 } | null, "text": "..." }`.
  `text` is cut to 80 characters and shown only with `?debug`.
- The whole phrase must be a command. "बस" stops the set, but "बस तीन और!" does nothing.
- Nothing is recorded while the commentator speaks. Languages added later need their command words in `shared/commands.ts`.
- The log is in the browser's `localStorage` under `gym-log`: `[{ "at": <ms>, "kg": 40, "reps": 10 }]`.
