import { cpSync } from "node:fs";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [{
    name: "pose-wasm", // served from our own site, so only the model file comes from Google
    buildStart() {
      cpSync("node_modules/@mediapipe/tasks-vision/wasm", "public/wasm", { recursive: true });
    },
  }],
});
