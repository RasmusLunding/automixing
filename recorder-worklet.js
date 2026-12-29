class StereoRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(16384);
    this.used = 0;
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      if (this.used) this.send(this.samples.slice(0, this.used));
      this.port.postMessage('stopped');
    };
  }
  send(samples) {
    this.port.postMessage(samples.buffer, [samples.buffer]);
  }
  process(inputs, outputs) {
    if (this.done) return false;
    const [left, right = left] = inputs[0];
    // The output stays silent. Its render quantum also clocks silent passages.
    for (let i = 0; i < outputs[0][0].length; i++) {
      this.samples[this.used++] = this.pcm(left?.[i] ?? 0);
      this.samples[this.used++] = this.pcm(right?.[i] ?? 0);
      if (this.used === this.samples.length) {
        this.send(this.samples);
        this.samples = new Int16Array(16384);
        this.used = 0;
      }
    }
    return true;
  }
  pcm(value) {
    return Math.round(Math.max(-1, Math.min(1, value)) * (value < 0 ? 32768 : 32767));
  }
}
registerProcessor('automixing-stereo-recorder', StereoRecorder);
