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
  onLevel?: (level: number) => void;                     // 0-1, for the on-screen meter
}
```
Counts always play at once. While a shout plays, a live line drops to a quarter of its volume, then comes back.
Only one live line at a time: a new one is dropped while another is still playing.

## Score card
`POST /api/card` with `CardEvent` (`shared/types.ts`) answers like `/api/call`: streamed PCM plus `x-line`.
The score and the tip are fixed text; only the praise is written by the model.
