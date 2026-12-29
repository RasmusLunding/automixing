function registerLowpassPole() {
  class LowpassPole extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [{ name: 'frequency', defaultValue: 1000, minValue: 0, maxValue: sampleRate / 2 }];
    }

    constructor() {
      super();
      this.lastInput = [];
      this.lastOutput = [];
      this.disposed = false;
      this.port.onmessage = () => {
        this.disposed = true;
        this.port.close();
      };
    }

    process([input], [output], { frequency }) {
      if (this.disposed) return false;
      if (!output.length) return true;
      for (let channel = this.lastInput.length; channel < output.length; channel++) {
        this.lastInput[channel] = 0;
        this.lastOutput[channel] = 0;
      }
      let feed = 0;
      for (let index = 0; index < output[0].length; index++) {
        if (index === 0 || frequency.length > 1) {
          // Bilinear transform of a one-pole lowpass, prewarped at the cutoff.
          const cutoff = Math.min(frequency.length === 1 ? frequency[0] : frequency[index], sampleRate * 0.4999);
          const warped = Math.tan(Math.PI * cutoff / sampleRate);
          feed = warped / (1 + warped);
        }
        for (let channel = 0; channel < output.length; channel++) {
          const sample = input[channel]?.[index] ?? 0;
          const filtered = feed * (sample + this.lastInput[channel]) + (1 - 2 * feed) * this.lastOutput[channel];
          this.lastInput[channel] = sample;
          this.lastOutput[channel] = filtered;
          output[channel][index] = filtered;
        }
      }
      return true;
    }
  }

  registerProcessor('testmixing-lowpass-pole', LowpassPole);
}

registerLowpassPole();
