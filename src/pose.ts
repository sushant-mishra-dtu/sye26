import type { Point } from "./reps";

export interface PoseFrame {
  image: Point[];
  world: Point[];
  timeMs: number;
  inferMs: number;
}

const WASM_PATH = "/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task";

type VideoFrameCallback = (now: number, metadata: { mediaTime: number }) => void;
type VideoWithFrameCallback = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: VideoFrameCallback) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

function toPoints(landmarks: Array<{ x: number; y: number; z: number; visibility?: number }>): Point[] {
  return landmarks.map((p) => ({
    x: p.x,
    y: p.y,
    z: p.z,
    visibility: p.visibility ?? 0,
  }));
}

export async function startPose(
  video: HTMLVideoElement,
  onFrame: (f: PoseFrame | null) => void,
): Promise<() => void> {
  const { FilesetResolver, PoseLandmarker } = await import("@mediapipe/tasks-vision");
  const vision = await FilesetResolver.forVisionTasks(WASM_PATH);

  const createLandmarker = (delegate: "GPU" | "CPU") =>
    PoseLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numPoses: 1,
    });

  let delegate: "GPU" | "CPU" = "GPU";
  let landmarker = await createLandmarker("GPU").catch(async () => {
    delegate = "CPU";
    return createLandmarker("CPU");
  });

  const v = video as VideoWithFrameCallback;
  const hasVfc = typeof v.requestVideoFrameCallback === "function";

  let stopped = false;
  let closed = false;
  let switching = false;
  let firstDetect = true;
  let lastVideoTime = -1;
  let lastTimeMs = -1;
  let pendingHandle: number | null = null;

  const closeLandmarker = () => {
    if (closed) return;
    closed = true;
    try {
      landmarker.close();
    } catch {
      // ignore errors when closing an already-failed delegate instance
    }
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (pendingHandle !== null) {
      if (hasVfc && typeof v.cancelVideoFrameCallback === "function") {
        v.cancelVideoFrameCallback(pendingHandle);
      } else {
        cancelAnimationFrame(pendingHandle);
      }
      pendingHandle = null;
    }
    if (!switching) {
      closeLandmarker();
    }
  };

  const schedule = () => {
    if (stopped) return;
    if (hasVfc && v.requestVideoFrameCallback) {
      pendingHandle = v.requestVideoFrameCallback((_, meta) => {
        pendingHandle = null;
        tick(meta.mediaTime);
      });
    } else {
      pendingHandle = requestAnimationFrame(() => {
        pendingHandle = null;
        tick(video.currentTime);
      });
    }
  };

  const tick = (mediaTime: number) => {
    if (stopped || switching) return;

    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0 || mediaTime === lastVideoTime) {
      schedule();
      return;
    }
    lastVideoTime = mediaTime;

    const rawNow = performance.now();
    const timeMs = rawNow > lastTimeMs ? rawNow : lastTimeMs + 1;
    lastTimeMs = timeMs;

    const t0 = performance.now();
    let result;
    try {
      result = landmarker.detectForVideo(video, timeMs);
      firstDetect = false;
    } catch (err) {
      if (firstDetect && delegate === "GPU") {
        firstDetect = false;
        switching = true;
        delegate = "CPU";
        try {
          landmarker.close();
        } catch {
          // ignore close failure on broken GPU instance
        }
        void createLandmarker("CPU").then(
          (cpuLandmarker) => {
            landmarker = cpuLandmarker;
            switching = false;
            if (stopped) {
              closeLandmarker();
              return;
            }
            schedule();
          },
          () => {
            switching = false;
            closed = true;
            stopped = true;
          },
        );
        return;
      }
      throw err;
    }

    const inferMs = performance.now() - t0;
    const image = result.landmarks[0];
    const world = result.worldLandmarks[0];
    if (!image || !world || image.length === 0 || world.length === 0) {
      onFrame(null);
    } else {
      onFrame({
        image: toPoints(image),
        world: toPoints(world),
        timeMs,
        inferMs,
      });
    }

    schedule();
  };

  schedule();
  return stop;
}
