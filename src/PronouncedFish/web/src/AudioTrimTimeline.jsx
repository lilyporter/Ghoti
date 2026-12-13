import { useEffect, useMemo, useRef } from 'react'

export default function AudioTrimTimeline({ peaks, duration, crop, playhead, playing, readPosition, sourcePrefix, onCrop, onSeek }) {
  const track = useRef(null)
  const marker = useRef(null)
  const grab = useRef(null)
  const percentage = value => 100 * value / duration
  const time = value => `${value.toFixed(2)} s`
  const minimum = Math.min(duration, 0.025)

  function slider(label, value, min, max, update, handle = false) {
    function move(event) {
      const bounds = track.current.getBoundingClientRect()
      const seconds = (event.clientX - bounds.left) * duration / bounds.width
      if (grab.current === null) grab.current = handle ? value - seconds : 0
      update(Math.max(min, Math.min(max, seconds + grab.current)))
    }

    return {
      role: 'slider',
      tabIndex: 0,
      'aria-label': label,
      'aria-valuemin': min,
      'aria-valuemax': max,
      'aria-valuenow': value,
      'aria-valuetext': time(value),
      onPointerDown(event) {
        if (event.button !== 0) return
        grab.current = null
        event.currentTarget.setPointerCapture(event.pointerId)
        move(event)
      },
      onPointerMove(event) {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) move(event)
      },
      onKeyDown(event) {
        const steps = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }
        const step = event.shiftKey ? 0.25 : 0.02
        let next
        if (event.key in steps) next = value + steps[event.key] * step
        else if (event.key === 'Home') next = min
        else if (event.key === 'End') next = max
        else return
        event.preventDefault()
        update(Math.max(min, Math.min(max, next)))
      },
    }
  }

  const start = percentage(crop.start)
  const end = percentage(crop.end)
  const position = playhead ?? 0
  const paths = useMemo(() => {
    const peakLevel = Math.max(0.001, ...peaks)
    const selected = []
    const excluded = []
    peaks.forEach((peak, index) => {
      const x = 100 * (index + 0.5) / peaks.length
      const height = Math.max(0.35, 13 * peak / peakLevel)
      const destination = x >= start && x <= end ? selected : excluded
      destination.push(`M ${x.toFixed(3)} ${(16 - height).toFixed(3)} V ${(16 + height).toFixed(3)}`)
    })
    return [selected.join(' '), excluded.join(' ')]
  }, [peaks, start, end])

  useEffect(() => {
    if (!playing || !marker.current) return
    const line = marker.current
    let frame
    function update() {
      const reading = readPosition()
      if (!reading?.source.startsWith(sourcePrefix)) return
      const fraction = Math.min(1, reading.seconds / duration)
      line.style.transform = `translateX(${track.current.clientWidth * fraction}px)`
      frame = requestAnimationFrame(update)
    }
    update()
    return () => {
      cancelAnimationFrame(frame)
      line.style.transform = ''
    }
  }, [duration, playing, readPosition, sourcePrefix])

  return <div className="live-timeline">
    <div className="live-waveform-label">
      <span>Trim range</span><span className="live-playhead-time">{time(position)} / {time(duration)}</span>
    </div>
    <div className="live-timeline-track" ref={track}>
      <div className="live-waveform-scrub" {...slider('Playback position', position, 0, duration, onSeek)}>
        <svg className="live-waveform" viewBox="0 0 100 32" preserveAspectRatio="none" aria-hidden="true">
          <rect className="live-waveform-selection" x={start} y="0" width={end - start} height="32" />
          <path className="live-waveform-bar" d={paths[1]} vectorEffect="non-scaling-stroke" />
          <path className="live-waveform-bar is-selected" d={paths[0]} vectorEffect="non-scaling-stroke" />
        </svg>
        {playhead !== null && <span className="live-waveform-playhead" ref={marker} style={{ left: playing ? 0 : `${percentage(position)}%` }} />}
      </div>
      <div className="live-trim-handle live-trim-start" style={{ left: `${start}%` }}
        {...slider('Trim start', crop.start, 0, Math.max(0, crop.end - minimum), start => onCrop({ ...crop, start }), true)} />
      <div className="live-trim-handle live-trim-end" style={{ left: `${end}%` }}
        {...slider('Trim end', crop.end, Math.min(duration, crop.start + minimum), duration, end => onCrop({ ...crop, end }), true)} />
    </div>
    <div className="live-trim-times"><span>Start {time(crop.start)}</span><span>End {time(crop.end)}</span></div>
  </div>
}
