class StereoRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Uint8Array(8192 * 6);
    this.used = 0;
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      if (this.used) this.send(this.buffer.slice(0, this.used));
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
      this.writeSample(left?.[i] ?? 0);
      this.writeSample(right?.[i] ?? 0);
      if (this.used === this.buffer.length) {
        this.send(this.buffer);
        this.buffer = new Uint8Array(8192 * 6);
        this.used = 0;
      }
    }
    return true;
  }
  writeSample(value) {
    const pcm = Math.max(-8388608, Math.min(8388607, Math.round(value * 8388608)));
    this.buffer[this.used++] = pcm & 255;
    this.buffer[this.used++] = (pcm >> 8) & 255;
    this.buffer[this.used++] = (pcm >> 16) & 255;
  }
}
registerProcessor('automixing-stereo-recorder', StereoRecorder);
