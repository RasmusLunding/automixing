function registerTestMixingPlayer() {
  class FilePlayer extends AudioWorkletProcessor {
    constructor() {
      super();
      this.rate = 1;
      this.preserve = true;
      this.loop = false;
      this.playing = false;
      this.position = 0;
      this.envelope = 0;
      this.hop = Math.round(sampleRate * 0.02);
      this.searchRadius = Math.round(sampleRate * 0.008);
      this.blend = Float32Array.from({ length: this.hop }, (_, index) =>
        (1 - Math.cos(Math.PI * index / this.hop)) / 2);
      this.port.onmessage = ({ data }) => this.command(data);
    }

    command(data) {
      switch (data.type) {
        case 'buffer':
          this.channels = data.channels;
          this.length = this.channels[0].length;
          break;
        case 'settings':
          if (Math.sign(data.rate) !== Math.sign(this.rate) || data.preserve !== this.preserve) {
            this.grainIndex = undefined;
          }
          this.rate = data.rate;
          this.preserve = data.preserve;
          this.loop = data.loop;
          break;
        case 'preserve':
          this.preserve = data.value;
          this.grainIndex = undefined;
          break;
        case 'start':
          this.run = data.run;
          this.position = this.rate < 0 ? this.length - 1 : 0;
          this.waitingForDirection = this.rate === 0;
          this.playing = true;
          this.envelope = 0;
          this.grainIndex = undefined;
          break;
        case 'stop':
          this.playing = false;
          this.envelope = 0;
          break;
      }
    }

    wrap(index) {
      return ((index % this.length) + this.length) % this.length;
    }

    sample(channel, position) {
      const first = Math.floor(position);
      const fraction = position - first;
      const data = this.channels[channel];
      const a = this.loop ? data[this.wrap(first)] : (data[first] ?? 0);
      const b = this.loop ? data[this.wrap(first + 1)] : (data[first + 1] ?? 0);
      return a + (b - a) * fraction;
    }

    varispeed(channel, rate) {
      const width = Math.abs(rate);
      if (width <= 1) return this.sample(channel, this.position);
      // Average across the skipped source samples to soften aliasing at high rates.
      const taps = Math.ceil(width);
      let value = 0;
      for (let tap = 0; tap < taps; tap++) {
        value += this.sample(channel, this.position + width * ((tap + 0.5) / taps - 0.5));
      }
      return value / taps;
    }

    matchingGrain(target, direction) {
      // Align neighbouring grains before crossfading so a periodic sound
      // does not cancel itself in the overlap.
      const overlap = this.grain + this.hop * direction;
      let best = target;
      let bestScore = -Infinity;
      const searchStep = Math.max(1, Math.round(sampleRate / 8000));
      const probeStep = Math.max(1, Math.floor(this.hop / 32));
      for (let shift = -this.searchRadius; shift <= this.searchRadius; shift += searchStep) {
        const candidate = target + shift;
        if (!this.loop && (candidate < 0 || candidate >= this.length)) continue;
        let dot = 0;
        let energyA = 0;
        let energyB = 0;
        for (let probe = 0; probe < this.hop; probe += probeStep) {
          const offset = probe * direction;
          // Use stereo information when locating the overlap.
          for (let channel = 0; channel < Math.min(2, this.channels.length); channel++) {
            const a = this.sample(channel, overlap + offset);
            const b = this.sample(channel, candidate + offset);
            dot += a * b;
            energyA += a * a;
            energyB += b * b;
          }
        }
        const score = dot / Math.sqrt(energyA * energyB + 1e-12)
          - 0.02 * Math.abs(shift) / this.searchRadius;
        if (score > bestScore) {
          bestScore = score;
          best = candidate;
        }
      }
      return best;
    }

    advanceGrain(direction) {
      if (this.grainIndex === undefined) {
        this.grain = this.position;
        this.previousGrain = this.grain - this.hop * direction;
        this.grainIndex = 0;
      } else if (this.grainIndex === this.hop) {
        this.previousGrain = this.grain;
        this.grain = this.matchingGrain(this.position, direction);
        this.grainIndex = 0;
      }
    }

    process(inputs, [output]) {
      if (!this.playing || !output.length) return true;
      const rate = this.rate;
      const direction = Math.sign(rate);
      if (direction && this.waitingForDirection) {
        this.position = direction < 0 ? this.length - 1 : 0;
        this.waitingForDirection = false;
      }
      const speed = Math.abs(rate);
      const stretch = this.preserve && speed !== 1;
      const direct = rate === 1 && Number.isInteger(this.position) && this.position >= 0 && this.position < this.length;
      if (!stretch) this.grainIndex = undefined;
      for (let index = 0; index < output[0].length; index++) {
        if (rate === 0) {
          // Pause holds the exact position and fades the last sample to zero.
          this.envelope = Math.max(0, this.envelope - 1 / 64);
          for (let channel = 0; channel < output.length; channel++) {
            output[channel][index] = (this.lastOutput?.[channel] ?? 0) * this.envelope;
          }
          continue;
        }
        if (!this.loop && (this.position < 0 || this.position >= this.length)) {
          this.playing = false;
          this.port.postMessage({ type: 'ended', run: this.run });
          break;
        }
        if (stretch) this.advanceGrain(direction);
        this.envelope = Math.min(1, this.envelope + 1 / 64);
        const remaining = rate < 0 ? this.position + 1 : this.length - this.position;
        const tail = this.loop ? 1 : Math.min(1, remaining / speed / 64);
        const level = Math.min(this.envelope, tail);
        this.lastOutput ??= new Float32Array(output.length);
        for (let channel = 0; channel < output.length; channel++) {
          let value;
          if (stretch) {
            const blend = this.blend[this.grainIndex];
            const offset = this.grainIndex * direction;
            const a = this.sample(channel, this.previousGrain + this.hop * direction + offset);
            const b = this.sample(channel, this.grain + offset);
            value = a + (b - a) * blend;
          } else if (direct) {
            value = this.channels[channel][this.position];
          } else {
            value = this.varispeed(channel, rate);
          }
          this.lastOutput[channel] = value;
          output[channel][index] = value * level;
        }
        if (stretch) this.grainIndex++;
        this.position += rate;
        if (this.loop && (!direct || this.position >= this.length)) this.position = this.wrap(this.position);
      }
      return true;
    }
  }

  registerProcessor('testmixing-file-player', FilePlayer);
}


registerTestMixingPlayer();
