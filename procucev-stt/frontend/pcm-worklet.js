// Downsamples mic audio to 16 kHz mono Int16 and posts ~200 ms chunks.
class PCM extends AudioWorkletProcessor {
  constructor() { super(); this.r = sampleRate / 16000; this.ph = 0; this.acc = 0; this.n = 0; this.b = new Int16Array(3200); this.i = 0; }
  process(inputs) {
    const ch = inputs[0][0];
    if (!ch) return true;
    for (const s of ch) {
      this.acc += s; this.n++; this.ph++;
      if (this.ph >= this.r) {
        this.ph -= this.r;
        const v = Math.max(-1, Math.min(1, this.acc / this.n));
        this.b[this.i++] = v < 0 ? v * 32768 : v * 32767;
        this.acc = 0; this.n = 0;
        if (this.i === this.b.length) { this.port.postMessage(this.b.slice().buffer); this.i = 0; }
      }
    }
    return true;
  }
}
registerProcessor("pcm", PCM);
