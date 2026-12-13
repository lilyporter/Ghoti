class PromptRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.port.onmessage = ({ data }) => {
      if (data === 'start') {
        this.frames = new Float32Array(sampleRate * 25)
        this.length = 0
        this.port.postMessage('started')
      } else if (data === 'stop') {
        this.finish()
      } else if (data === 'discard') {
        this.frames = null
      }
    }
  }

  finish() {
    if (!this.frames) return
    const samples = this.frames.slice(0, this.length)
    this.frames = null
    this.port.postMessage(samples, [samples.buffer])
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (this.frames && channel) {
      const count = Math.min(channel.length, this.frames.length - this.length)
      this.frames.set(channel.subarray(0, count), this.length)
      this.length += count
      if (this.length === this.frames.length) this.finish()
    }
    return true
  }
}

registerProcessor('prompt-recorder', PromptRecorder)
