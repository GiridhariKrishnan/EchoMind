/**
 * AudioWorklet processor for queued 24 kHz PCM playback with instant barge-in flush.
 */
class PcmPlaybackProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.currentChunk = null;
    this.currentOffset = 0;
    this.activePlaybackId = null;

    this.port.onmessage = (event) => {
      const msg = event.data || {};
      if (msg.type === 'enqueue' && msg.samples instanceof Float32Array) {
        this.activePlaybackId = msg.playbackId || this.activePlaybackId;
        this.queue.push(msg.samples);
      } else if (msg.type === 'flush') {
        const flushedId = this.activePlaybackId;
        this.queue = [];
        this.currentChunk = null;
        this.currentOffset = 0;
        this.activePlaybackId = null;
        this.port.postMessage({ type: 'flushed', playbackId: flushedId });
      }
    };
  }

  process(_inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;
    const channel = output[0];

    for (let i = 0; i < channel.length; i++) {
      if (!this.currentChunk || this.currentOffset >= this.currentChunk.length) {
        if (this.queue.length > 0) {
          this.currentChunk = this.queue.shift();
          this.currentOffset = 0;
        } else {
          if (this.activePlaybackId) {
            const completedId = this.activePlaybackId;
            this.activePlaybackId = null;
            this.port.postMessage({ type: 'drained', playbackId: completedId });
          }
          channel[i] = 0;
          continue;
        }
      }
      channel[i] = this.currentChunk[this.currentOffset++];
    }

    return true;
  }
}

registerProcessor('pcm-playback-processor', PcmPlaybackProcessor);
