class PromptRecorder extends AudioWorkletProcessor {
  constructor() {
    super()
    this.ring = new Float32Array(Math.ceil(sampleRate * 11))
    this.frameSize = Math.round(sampleRate / 100)
    this.port.onmessage = ({ data }) => {
      if (data.type === 'picture') this.reset(data.key)
      if (data.type === 'monitor' && data.key === this.key) {
        if (!data.enabled) {
          this.frameLength = 0
          this.energy = 0
          this.onset = 0
          this.speechStart = null
          this.lastVoice = 0
          this.cooldown = false
          this.clips = []
          this.resumeAt = this.position
          this.port.postMessage({ type: 'paused', key: this.key })
        }
        this.monitoring = data.enabled
      }
      if (data.type === 'recent' && this.key === data.key) this.recent(data.job)
    }
    this.reset(null)
  }

  reset(key) {
    this.key = key
    this.monitoring = false
    this.ring.fill(0)
    this.position = 0
    this.resumeAt = 0
    this.energy = 0
    this.frameLength = 0
    this.noise = 0.001
    this.onset = 0
    this.speechStart = null
    this.lastVoice = 0
    this.cooldown = false
    this.clips = []
    this.recentAvailable = false
  }

  copy(start, end) {
    const result = new Float32Array(end - start)
    const offset = start % this.ring.length
    const first = Math.min(result.length, this.ring.length - offset)
    result.set(this.ring.subarray(offset, offset + first))
    result.set(this.ring.subarray(0, result.length - first), first)
    return result
  }

  recent(job) {
    const samples = this.copy(Math.max(0, this.position - sampleRate * 3), this.position)
    this.port.postMessage({
      type: 'recent', key: this.key, job, samples, start: 0, end: samples.length / sampleRate,
    }, [samples.buffer])
  }

  processFrame() {
    const rms = Math.sqrt(this.energy / this.frameLength)
    this.energy = 0
    this.frameLength = 0
    // Detect a speech-like segment; clip selection on the laptop determines who spoke.
    const voiced = rms > Math.max(0.003, this.noise * (this.speechStart === null ? 3.5 : 2))
    if (voiced) {
      this.onset += this.frameSize
      this.lastVoice = this.position
      if (this.speechStart === null && !this.cooldown && this.onset >= this.frameSize * 5) {
        this.speechStart = this.position - this.onset
        this.port.postMessage({ type: 'speech', key: this.key, speaking: true, settling: this.clips.length > 0 })
      }
    } else {
      this.onset = 0
      if (this.speechStart === null) this.noise += (rms - this.noise) * 0.02
      if (this.position - this.lastVoice >= sampleRate * 0.22) this.cooldown = false
    }

    if (this.speechStart !== null) {
      const limit = this.position - this.speechStart >= sampleRate * 8
      if (limit || this.position - this.lastVoice >= sampleRate * 0.22) {
        // Preserve brief low-energy sounds at the speech edges for analysis.
        const start = Math.max(this.resumeAt, this.speechStart - Math.round(sampleRate * 0.06))
        const end = Math.min(this.position, this.lastVoice + Math.round(sampleRate * 0.08))
        this.clips.push({ start, end })
        this.speechStart = null
        this.cooldown = limit
        this.port.postMessage({ type: 'speech', key: this.key, speaking: false, settling: true })
      }
    }

    if (!this.recentAvailable && this.position >= sampleRate / 2) {
      this.recentAvailable = true
      this.port.postMessage({ type: 'buffered', key: this.key })
    }

    while (this.clips.length && this.clips[0].end + sampleRate <= this.position) {
      const { start, end } = this.clips.shift()
      const begin = Math.max(this.resumeAt, start - sampleRate, this.position - this.ring.length)
      const samples = this.copy(begin, end + sampleRate)
      this.port.postMessage({
        type: 'candidate', key: this.key, samples, settling: this.clips.length > 0,
        start: (start - begin) / sampleRate, end: (end - begin) / sampleRate,
      }, [samples.buffer])
    }
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!this.key || !this.monitoring || !channel) return true
    for (const sample of channel) {
      this.ring[this.position % this.ring.length] = sample
      this.position += 1
      this.energy += sample * sample
      this.frameLength += 1
      if (this.frameLength === this.frameSize) this.processFrame()
    }
    return true
  }
}

registerProcessor('prompt-recorder', PromptRecorder)
