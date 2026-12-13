import { useCallback, useEffect, useRef, useState } from 'react'

export default function useSessionAudio() {
  const current = useRef(null)
  const [playing, setPlaying] = useState(null)
  const [position, setPosition] = useState(null)
  const [error, setError] = useState('')
  const readPosition = useCallback(() => {
    const clip = current.current
    return clip && { source: clip.source, seconds: clip.offset + clip.element.currentTime }
  }, [])

  useEffect(() => () => {
    const clip = current.current
    current.current = null
    clip?.element.pause()
  }, [])

  function clipFor(source, offset) {
    let clip = current.current
    if (clip?.source !== source) {
      clip?.element.pause()
      clip = { source, offset, element: new Audio(source) }
      current.current = clip
      const setState = value => { if (current.current === clip) setPlaying(value) }
      const updatePosition = () => {
        if (current.current === clip) setPosition({ source, seconds: offset + clip.element.currentTime })
      }
      clip.element.onplaying = () => setState(source)
      clip.element.onpause = clip.element.onended = clip.element.onwaiting = () => setState(null)
      clip.element.ontimeupdate = updatePosition
      updatePosition()
      setPlaying(null)
    }
    return clip
  }

  function play(clip, word) {
    if (clip.element.ended) clip.element.currentTime = 0
    clip.element.play().catch(reason => {
      if (current.current === clip && reason.name !== 'AbortError') {
        setPlaying(null)
        setError(`Could not play ${word}.`)
      }
    })
  }

  function toggle(source, word, offset = 0) {
    setError('')
    const clip = clipFor(source, offset)
    if (clip.element.paused) play(clip, word)
    else clip.element.pause()
  }

  function seek(source, seconds, word, resume) {
    setError('')
    const clip = clipFor(source, 0)
    clip.element.currentTime = seconds
    setPosition({ source, seconds })
    if (resume && clip.element.paused) play(clip, word)
  }

  function stop(sourcePrefix) {
    const clip = current.current
    if (!clip?.source.startsWith(sourcePrefix)) return
    current.current = null
    clip.element.pause()
    setPlaying(null)
    setPosition(null)
  }

  return { toggle, seek, stop, playing, position, readPosition, error, clearError: () => setError('') }
}
