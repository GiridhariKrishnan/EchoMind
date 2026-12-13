/**
 * AudioWorklet processor for 16 kHz mono PCM16 capture with explicit linear resampling.
 * Runs off the main UI thread so microphone capture never stalls React rendering.
 */
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetSampleRate = (options && options.processorOptions && options.processorOptions.targetSampleRate) || 16000;
    this.buffer = [];
    this.chunkSamples = 1600; // 100ms at 16kHz
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) return true;

    const channel = input[0];
    const ratio = sampleRate / this.targetSampleRate;

    // Explicit linear resampling from AudioContext sampleRate -> 16 kHz
    const outLength = Math.max(1, Math.floor(channel.length / ratio));
    for (let i = 0; i < outLength; i++) {
      const srcIndex = i * ratio;
      const idx0 = Math.floor(srcIndex);
      const idx1 = Math.min(idx0 + 1, channel.length - 1);
      const frac = srcIndex - idx0;
      const sample = channel[idx0] * (1 - frac) + channel[idx1] * frac;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.buffer.push(clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767));
    }

    while (this.buffer.length >= this.chunkSamples) {
      const slice = this.buffer.splice(0, this.chunkSamples);
      const pcm16 = new Int16Array(slice);
      this.port.postMessage({ type: 'pcm16', buffer: pcm16.buffer }, [pcm16.buffer]);
    }

    return true;
  }
}

registerProcessor('pcm-capture-processor', PcmCaptureProcessor);
