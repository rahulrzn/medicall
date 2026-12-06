class LocalSpeechRecorder extends AudioWorkletProcessor {
  constructor({ processorOptions: { outputRate, maxSamples } }) {
    super();
    this.outputRate = outputRate;
    this.samples = new Int16Array(maxSamples);
    this.count = 0;
    this.windowRemaining = sampleRate;
    this.windowSum = 0;
    this.started = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'finish') this.complete();
    };
  }

  complete() {
    if (!this.samples) return;
    const captured = this.samples.subarray(0, this.count);
    this.samples = null;
    this.port.postMessage(captured, [captured.buffer]);
  }

  process(inputs) {
    if (!this.samples) return false;
    const mono = inputs[0]?.[0];
    if (!mono?.length) return true;
    if (!this.started) {
      this.started = true;
      this.port.postMessage('recording');
    }

    for (const input of mono) {
      let inputWidth = this.outputRate;
      const sample = Number.isFinite(input) ? input : 0;
      while (inputWidth >= this.windowRemaining) {
        this.windowSum += sample * this.windowRemaining;
        inputWidth -= this.windowRemaining;
        const average = Math.max(-1, Math.min(1, this.windowSum / sampleRate));
        this.samples[this.count++] = Math.round(average * (average < 0 ? 32768 : 32767));
        if (this.count === this.samples.length) {
          this.complete();
          return false;
        }
        this.windowRemaining = sampleRate;
        this.windowSum = 0;
      }
      this.windowRemaining -= inputWidth;
      this.windowSum += sample * inputWidth;
    }
    return true;
  }
}

registerProcessor('local-speech-recorder', LocalSpeechRecorder);
