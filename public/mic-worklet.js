// Runs on the audio thread. Passes the microphone on in blocks of about 20 ms; src/mic.ts does the rest.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(1024);
    this.size = 0;
  }
  process([input]) {
    const samples = input[0];
    if (!samples) return true;
    for (const s of samples) {
      this.block[this.size++] = s;
      if (this.size < this.block.length) continue;
      this.port.postMessage(this.block, [this.block.buffer]);
      this.block = new Float32Array(1024);
      this.size = 0;
    }
    return true;
  }
}
registerProcessor("mic", Mic);
