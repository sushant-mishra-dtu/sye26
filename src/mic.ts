import { PhraseFinder, toWav } from "./speech";

const ECHO_MS = 300; // the room still rings with the commentator's voice for a moment

/**
 * Listens until stop() is called and hands over each short phrase as a WAV file.
 * Sound heard while `deaf()` is true is thrown away. Call inside a tap.
 */
export async function startMic(deaf: () => boolean, onPhrase: (wav: ArrayBuffer) => void, onLost: () => void) {
  const ctx = new AudioContext();
  let stream: MediaStream | undefined;
  const wake = () => { if (document.visibilityState === "visible") void ctx.resume().catch(() => {}); };
  const stop = () => {
    document.removeEventListener("visibilitychange", wake);
    stream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    if (ctx.state !== "closed") void ctx.close().catch(() => {});
  };
  try {
    const running = ctx.resume();
    stream = await navigator.mediaDevices.getUserMedia({
      video: false, audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    });
    await Promise.all([running, ctx.audioWorklet.addModule("/mic-worklet.js")]);
    const node = new AudioWorkletNode(ctx, "mic", { numberOfOutputs: 0 });
    const finder = new PhraseFinder(ctx.sampleRate);
    let deafUntil = 0;
    node.port.onmessage = ({ data }: MessageEvent<Float32Array>) => {
      const now = performance.now();
      if (deaf()) deafUntil = now + ECHO_MS;
      if (now < deafUntil) { finder.reset(); return; }
      const phrase = finder.push(data);
      if (phrase) onPhrase(toWav(phrase, ctx.sampleRate));
    };
    ctx.createMediaStreamSource(stream).connect(node);
    stream.getAudioTracks()[0].onended = () => { stop(); onLost(); }; // a phone call, or permission taken back
    document.addEventListener("visibilitychange", wake);
    return stop;
  } catch (e) {
    stop();
    throw e;
  }
}
