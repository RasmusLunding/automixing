function registerRenderMonitor() {
  class RenderMonitor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.active = false;
      this.revision = 0;
      this.gaps = 0;
      this.peak = 0;
      const clock = globalThis.performance;
      this.now = clock?.now ? () => clock.now() : Date.now;
      this.port.onmessage = ({ data: { active, revision } }) => {
        if (revision !== this.revision) {
          this.revision = revision;
          this.gaps = 0;
          this.peak = 0;
        }
        this.active = active;
        this.previousTime = undefined;
        this.nextReport = currentFrame + sampleRate / 4;
        if (!active) this.report();
      };
    }

    report() {
      this.port.postMessage({ revision: this.revision, gaps: this.gaps, peak: this.peak });
    }

    process() {
      if (!this.active) return true;
      const now = this.now();
      if (this.previousTime !== undefined) {
        const gap = now - this.previousTime;
        if (gap >= 30) this.gaps++;
        if (gap > this.peak) this.peak = gap;
      }
      this.previousTime = now;
      if (currentFrame >= this.nextReport) {
        this.report();
        this.nextReport = currentFrame + sampleRate / 4;
      }
      return true;
    }
  }

  registerProcessor('testmixing-render-monitor', RenderMonitor);
}

registerRenderMonitor();
