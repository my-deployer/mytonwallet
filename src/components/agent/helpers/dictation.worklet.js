const OUTPUT_RATE = 16000;

class DictationProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(1280);
    this.offset = 0;
    this.sum = 0;
    this.duration = 0;
    this.port.onmessage = () => {
      if (this.duration) this.write(this.sum / this.duration);
      if (this.offset) this.port.postMessage(this.block.slice(0, this.offset).buffer);
      this.port.postMessage(undefined);
      this.stopped = true;
    };
  }

  process(inputs) {
    if (this.stopped) return false;
    const samples = inputs[0][0];
    if (!samples) return true;
    for (const sample of samples) {
      if (sampleRate === OUTPUT_RATE) {
        this.write(sample);
        continue;
      }
      // Average each 16 kHz interval. Integer weights carry fractional samples across render blocks at 44.1 kHz.
      let remaining = OUTPUT_RATE;
      while (remaining) {
        const weight = Math.min(remaining, sampleRate - this.duration);
        this.sum += sample * weight;
        this.duration += weight;
        remaining -= weight;
        if (this.duration === sampleRate) {
          this.write(this.sum / sampleRate);
          this.duration = 0;
          this.sum = 0;
        }
      }
    }
    return true;
  }

  write(sample) {
    this.block[this.offset++] = Math.max(-32768, Math.min(32767, sample * 32768));
    if (this.offset === this.block.length) {
      this.port.postMessage(this.block.buffer);
      this.offset = 0;
    }
  }
}

registerProcessor('dictation', DictationProcessor);
