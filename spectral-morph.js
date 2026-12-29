function registerSpectralMorph() {
  const size = 1024;
  const half = size / 2;
  const overlap = 4;
  const hop = size / overlap;
  const normalization = size * overlap / 2;
  const mask = size - 1;
  const window = Float32Array.from({ length: size }, (_, i) =>
    Math.sin(Math.PI * (i + 0.5) / size));
  const sin = Float64Array.from({ length: half }, (_, i) => Math.sin(2 * Math.PI * i / size));
  const cos = Float64Array.from({ length: half }, (_, i) => Math.cos(2 * Math.PI * i / size));
  const reverse = new Uint16Array(size);
  for (let i = 1; i < size; i++) reverse[i] = (reverse[i >> 1] >> 1) | ((i & 1) * half);

  function transform(real, imag, inverse = false) {
    for (let i = 1; i < size; i++) {
      const j = reverse[i];
      if (j <= i) continue;
      const r = real[i], m = imag[i];
      real[i] = real[j]; imag[i] = imag[j];
      real[j] = r; imag[j] = m;
    }
    for (let length = 2; length <= size; length *= 2) {
      const span = length / 2, stride = size / length;
      for (let start = 0; start < size; start += length) {
        for (let j = 0; j < span; j++) {
          const a = start + j, b = a + span, phase = j * stride;
          const s = inverse ? sin[phase] : -sin[phase], c = cos[phase];
          const r = real[b] * c - imag[b] * s;
          const m = real[b] * s + imag[b] * c;
          real[b] = real[a] - r; imag[b] = imag[a] - m;
          real[a] += r; imag[a] += m;
        }
      }
    }
  }

  function stereoRing() {
    return [new Float32Array(size), new Float32Array(size)];
  }

  class Morph extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [
        { name: 'blend', defaultValue: 0.5, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'level', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'enabled', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'breakpoint', defaultValue: 0.5, minValue: 0.1, maxValue: 0.9, automationRate: 'k-rate' },
        { name: 'amount', defaultValue: 1, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'reverse', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
        { name: 'smoothing', defaultValue: 1, minValue: 0, maxValue: 2, automationRate: 'k-rate' },
        { name: 'bandLimit', defaultValue: 1, minValue: 0, maxValue: 1.5, automationRate: 'k-rate' }
      ];
    }

    constructor() {
      super();
      this.carrier = stereoRing();
      this.modulator = stereoRing();
      this.outputRing = stereoRing();
      this.rings = [...this.carrier, ...this.modulator, ...this.outputRing];
      this.real = new Float64Array(size);
      this.imag = new Float64Array(size);
      this.carrierPower = new Float64Array(half + 1);
      this.modulatorPower = new Float64Array(half + 1);
      this.prefix = new Float64Array(half + 2);
      this.cursor = 0;
      this.samples = 0;
    }

    reset() {
      for (const ring of this.rings) ring.fill(0);
      this.samples = 0;
      this.cursor = 0;
      this.renderedLevel = undefined;
      this.renderedDryMix = undefined;
    }

    analyse(ring) {
      for (let i = 0; i < size; i++) this.real[i] = ring[(this.cursor + i) & mask] * window[i];
      this.imag.fill(0);
      transform(this.real, this.imag);
    }

    powerInto(target) {
      for (let k = 0; k <= half; k++) target[k] += this.real[k] ** 2 + this.imag[k] ** 2;
    }

    envelope(power, smoothing) {
      const prefix = this.prefix;
      let total = 0;
      for (let k = 0; k <= half; k++) prefix[k + 1] = total += power[k];
      const floor = Math.max(total * 1e-8, 1e-12);
      for (let k = 0; k <= half; k++) {
        const radius = Math.round(smoothing * Math.max(2, k / 8));
        const first = Math.max(0, k - radius), last = Math.min(half, k + radius);
        power[k] = (prefix[last + 1] - prefix[first]) / (last - first + 1) + floor;
      }
      return total;
    }

    synthesize(blend, smoothing, bandLimit, carrierRings, modulatorRings) {
      let modulatorEnergy = 0;
      if (blend && bandLimit) {
        this.modulatorPower.fill(0);
        for (const ring of modulatorRings) {
          this.analyse(ring);
          this.powerInto(this.modulatorPower);
        }
        modulatorEnergy = this.envelope(this.modulatorPower, smoothing);
      }
      if (modulatorEnergy < 1e-6) blend = 0;
      const minimumGain = 0.06 ** bandLimit;
      const maximumGain = 4 ** bandLimit;

      for (let channel = 0; channel < 2; channel++) {
        this.analyse(carrierRings[channel]);
        if (blend) {
          this.carrierPower.fill(0);
          this.powerInto(this.carrierPower);
          const carrierEnergy = this.envelope(this.carrierPower, smoothing);
          const level = carrierEnergy / modulatorEnergy;
          for (let k = 0; k <= half; k++) {
            // Interpolate spectral envelopes in dB. Bound boosts in quiet carrier bands.
            const ratio = this.modulatorPower[k] / this.carrierPower[k] * level;
            const gain = Math.max(minimumGain, Math.min(maximumGain, Math.sqrt(ratio))) ** blend;
            this.real[k] *= gain;
            this.imag[k] *= gain;
            if (k > 0 && k < half) {
              this.real[size - k] *= gain;
              this.imag[size - k] *= gain;
            }
          }
        }
        transform(this.real, this.imag, true);
        const ring = this.outputRing[channel];
        for (let i = 0; i < size; i++) {
          // The overlapping squared sine windows sum to overlap / 2.
          ring[(this.cursor + i) & mask] += this.real[i] * window[i] / normalization;
        }
      }
    }

    process([carrier, modulator], [output], parameters) {
      if (!parameters.enabled[0]) {
        if (this.samples) this.reset();
        return true;
      }
      const reverse = parameters.reverse[0] >= 0.5;
      if (reverse !== this.reverse) {
        this.reverse = reverse;
        this.reset();
      }
      const position = reverse ? 1 - parameters.blend[0] : parameters.blend[0];
      const breakpoint = reverse ? 1 - parameters.breakpoint[0] : parameters.breakpoint[0];
      const level = parameters.level[0];
      const amount = parameters.amount[0];
      const smoothing = parameters.smoothing[0];
      const bandLimit = parameters.bandLimit[0];
      const timbreBlend = amount * Math.min(1, position / breakpoint);
      const fadeToDry = Math.max(0, (position - breakpoint) / (1 - breakpoint));
      const dryMix = amount * fadeToDry + (1 - amount) * position;
      const carrierRings = reverse ? this.modulator : this.carrier;
      const modulatorRings = reverse ? this.carrier : this.modulator;
      // Smooth the k-rate changes from triangle movement across the render block.
      let renderedLevel = this.renderedLevel ?? level;
      let renderedDryMix = this.renderedDryMix ?? dryMix;
      const levelStep = (level - renderedLevel) / output[0].length;
      const dryStep = (dryMix - renderedDryMix) / output[0].length;
      for (let i = 0; i < output[0].length; i++) {
        renderedLevel += levelStep;
        renderedDryMix += dryStep;
        const index = this.cursor;
        for (let ch = 0; ch < 2; ch++) {
          // Read the dry input before overwriting either ring to match the STFT delay.
          const delayedDry = modulatorRings[ch][index];
          this.carrier[ch][index] = (carrier[ch] || carrier[0])?.[i] ?? 0;
          this.modulator[ch][index] = (modulator[ch] || modulator[0])?.[i] ?? 0;
          output[ch][i] = renderedLevel * ((1 - renderedDryMix) * this.outputRing[ch][index] + renderedDryMix * delayedDry);
          this.outputRing[ch][index] = 0;
        }
        this.cursor = (index + 1) & mask;
        if (++this.samples % hop === 0 && level > 0.00001) {
          this.synthesize(timbreBlend, smoothing, bandLimit, carrierRings, modulatorRings);
        }
      }
      this.renderedLevel = level;
      this.renderedDryMix = dryMix;
      return true;
    }
  }
  registerProcessor('testmixing-spectral-morph', Morph);
}

registerSpectralMorph();
