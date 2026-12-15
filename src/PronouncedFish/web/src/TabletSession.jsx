import { useEffect, useRef, useState } from 'react'
import { liveRequest, useLive } from './live-api'
import WordArt from './WordArt'
import childBrand from './assets/child-brand.svg'
import recorderUrl from './live-microphone.js?url'

const tokenKey = 'pronouncedfish:paired-tablet'

async function encodeWav(frames, rate) {
  if (!frames.length) throw Error('No audio was captured.')
  const sampleRate = 16000
  const resampler = new OfflineAudioContext(1, Math.round(frames.length * sampleRate / rate), sampleRate)
  const source = resampler.createBufferSource()
  source.buffer = resampler.createBuffer(1, frames.length, rate)
  source.buffer.copyToChannel(frames, 0)
  source.connect(resampler.destination)
  source.start()
  const audio = (await resampler.startRendering()).getChannelData(0)
  const buffer = new ArrayBuffer(44 + audio.length * 2)
  const view = new DataView(buffer)
  const ascii = (offset, value) => Array.from(value).forEach((letter, index) => view.setUint8(offset + index, letter.charCodeAt(0)))
  ascii(0, 'RIFF'); ascii(8, 'WAVEfmt '); ascii(36, 'data')
  view.setUint32(4, buffer.byteLength - 8, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(40, audio.length * 2, true)
  audio.forEach((sample, index) => view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, sample)) * 32767, true))
  return new Blob([buffer], { type: 'audio/wav' })
}

export default function TabletSession() {
  const [token, setToken] = useState(() => localStorage.getItem(tokenKey))
  const [code, setCode] = useState('')
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [visible, setVisible] = useState(() => !document.hidden)
  const [report, setReport] = useState(null)
  const microphone = useRef(null)
  const capture = useRef(null)
  const counters = useRef({ candidate: 0, sequence: 0 })
  const [session, connection] = useLive(token ? '/tablet?ready=' + (enabled && visible) : null, token, 500, 3000)
  const pictureKey = enabled && visible && session?.phase === 'ready' ? session.id + ':' + session.revision : null
  const canListen = Boolean(pictureKey && !connection)
  const jobId = canListen ? session.job?.id : null
  const previewing = canListen && session.previewing

  useEffect(() => {
    const updateVisibility = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', updateVisibility)
    return () => document.removeEventListener('visibilitychange', updateVisibility)
  }, [])

  useEffect(() => {
    if (connection?.status === 401) {
      localStorage.removeItem(tokenKey)
      setToken(null)
      setEnabled(false)
      setMessage('Pair this iPad again.')
    }
  }, [connection])

  useEffect(() => {
    if (enabled) return () => {
      const mic = microphone.current
      if (!mic) return
      mic.context.onstatechange = null
      mic.track.onended = null
      mic.node.port.onmessage = null
      mic.stream.getTracks().forEach(track => track.stop())
      mic.context.close()
      microphone.current = null
    }
  }, [enabled])

  useEffect(() => {
    const mic = microphone.current
    if (!mic || !pictureKey) return
    const picture = {
      key: pictureKey, sid: session.id, revision: session.revision,
      clips: new Map(), recent: false, speaking: false, settling: false,
      recentJob: null, recovered: null, recoveryJob: null,
    }
    capture.current = picture
    setReport({
      key: pictureKey, revision: picture.revision, candidates: [], recent: false,
      speaking: false, settling: false, sequence: ++counters.current.sequence,
    })
    setMessage('')
    mic.node.port.postMessage({ type: 'picture', key: pictureKey })
    return () => {
      mic.track.enabled = false
      mic.node.port.postMessage({ type: 'picture', key: null })
      capture.current = null
    }
  }, [pictureKey, session?.id, session?.revision])

  useEffect(() => {
    const mic = microphone.current
    if (!mic || !pictureKey) return
    const listening = canListen && !previewing
    mic.node.port.postMessage({ type: 'monitor', key: pictureKey, enabled: listening })
    mic.track.enabled = listening
  }, [canListen, pictureKey, previewing])

  useEffect(() => {
    if (report?.key !== pictureKey || !canListen) return
    const controller = new AbortController()
    const sid = session.id
    let retry
    const send = () => liveRequest('/tablet/capture/' + sid, {
      method: 'PUT', body: report, token, signal: controller.signal,
    }).catch(error => {
      if (!controller.signal.aborted && (!error.status || error.status >= 500)) retry = setTimeout(send, 400)
    })
    send()
    return () => {
      controller.abort()
      clearTimeout(retry)
    }
  }, [canListen, pictureKey, report, session?.id, token])

  useEffect(() => {
    const picture = capture.current
    if (!jobId || picture?.key !== pictureKey || !pictureKey) return
    const job = session.job
    const controller = new AbortController()
    const options = { token, signal: controller.signal }
    const path = '/tablet/capture/' + picture.sid + '/' + job.id
    let retry
    async function send(clip) {
      try {
        if (!clip?.samples.length) throw Error('No audio was captured.')
        const wav = await encodeWav(clip.samples, microphone.current.context.sampleRate)
        const duration = (wav.size - 44) / 32000
        const query = new URLSearchParams({ start: clip.start, end: Math.min(clip.end, duration) })
        async function upload() {
          try {
            if (job.source === 'suggested' && (picture.speaking || picture.settling
              || picture.clips.size !== 1 || !picture.clips.has(job.candidate))) {
              await liveRequest(path, { ...options, method: 'DELETE' })
              return
            }
            await liveRequest(path + '?' + query, { ...options, method: 'PUT', body: wav })
          } catch (error) {
            if (!controller.signal.aborted && (!error.status || error.status >= 500)) retry = setTimeout(upload, 600)
            else if (error.status === 422) await liveRequest(path, { ...options, method: 'DELETE' }).catch(() => {})
          }
        }
        if (!controller.signal.aborted) await upload()
      } catch {
        if (!controller.signal.aborted) await liveRequest(path, { ...options, method: 'DELETE' }).catch(() => {})
      }
    }
    if (job.action === 'recent') {
      picture.recentJob = jobId
      microphone.current.node.port.postMessage({ type: 'recent', key: pictureKey, job: jobId })
    } else {
      send(picture.clips.get(job.candidate))
    }
    return () => {
      controller.abort()
      clearTimeout(retry)
      if (picture.recentJob === jobId) picture.recentJob = null
    }
  }, [jobId, pictureKey, token])

  async function join(event) {
    event.preventDefault()
    setBusy(true)
    setMessage('')
    try {
      const pair = await liveRequest('/join', { method: 'POST', body: { code } })
      localStorage.setItem(tokenKey, pair.token)
      setToken(pair.token)
    } catch (error) {
      setMessage(error.message)
    } finally {
      setBusy(false)
    }
  }

  async function enableMicrophone() {
    setBusy(true)
    setMessage('')
    let context, stream
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error('Open the secure iPad link to use the microphone.')
      context = new AudioContext()
      const resumed = context.resume()
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } })
      const [track] = stream.getAudioTracks()
      track.enabled = false
      await resumed
      await context.audioWorklet.addModule(recorderUrl)
      const source = context.createMediaStreamSource(stream)
      const node = new AudioWorkletNode(context, 'prompt-recorder')
      source.connect(node).connect(context.destination)
      node.port.onmessage = ({ data }) => {
        const picture = capture.current
        if (!picture || data.key !== picture.key) return
        if (data.type === 'recent') {
          if (data.job !== picture.recentJob || !data.samples.length) return
          picture.clips.delete(picture.recovered)
          picture.recovered = ++counters.current.candidate
          picture.recoveryJob = data.job
          picture.clips.set(picture.recovered, data)
        } else if (data.type === 'paused') {
          picture.speaking = false
          picture.settling = false
        } else if (data.type === 'speech') {
          picture.speaking = data.speaking
          picture.settling = data.settling
        } else if (data.type === 'buffered') {
          picture.recent = true
        } else if (data.type === 'candidate') {
          picture.settling = data.settling
          picture.clips.set(++counters.current.candidate, data)
        }
        if (picture.clips.size > 4) {
          picture.clips.delete([...picture.clips.keys()].find(candidate => candidate !== picture.recovered))
        }
        setReport({
          key: picture.key, revision: picture.revision, candidates: [...picture.clips.keys()],
          recent: picture.recent, speaking: picture.speaking, settling: picture.settling,
          recovered: picture.recovered, recovery_job: picture.recoveryJob,
          sequence: ++counters.current.sequence,
        })
      }
      context.onstatechange = () => {
        if (context.state !== 'running') setEnabled(false)
      }
      track.onended = () => setEnabled(false)
      microphone.current = { context, stream, node, track }
      setEnabled(true)
    } catch (error) {
      stream?.getTracks().forEach(track => track.stop())
      context?.close()
      setMessage(error.name === 'NotAllowedError' ? 'Allow microphone access to record.' : error.message)
    } finally {
      setBusy(false)
    }
  }

  const hasPicture = Boolean(token && session)
  const saving = canListen && session.job?.action === 'save'
  const recording = canListen && !saving && report?.key === pictureKey && report.speaking
  const status = saving ? 'Saving recording…' : recording ? 'Recording' : previewing ? 'Listening paused' :
    canListen ? 'Listening' : 'Waiting for the SLP'
  return <main className="practice-screen live-tablet">
    <header className="live-tablet-header">
      <div className="live-tablet-brand"><img src={childBrand} alt="" />PronouncedFish</div>
      {hasPicture && <span className="picture-progress">Picture {session.index + 1} of {session.count}</span>}
    </header>
    <div className="live-tablet-stage">
      {hasPicture && <>
        <h1>What do you see?</h1>
        <div className="picture-card"><WordArt word={session.word} /></div>
      </>}
      <div className="live-tablet-controls">
        {!token ? <form className="live-pair-form" onSubmit={join}>
          <label>Pairing code<input value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
            inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" required /></label>
          <button className="restart-button" disabled={busy}>Join</button>
        </form> : !enabled ? <button className="restart-button live-tablet-mic" disabled={busy} onClick={enableMicrophone}>Enable microphone</button>
          : <p className={`live-tablet-status${recording ? ' is-recording' : ''}`} role="status">
            {recording ? <span className="live-tablet-record-dot" aria-hidden="true" /> :
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
                <rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11v1a7 7 0 0 0 14 0v-1m-7 8v3m-3 0h6" />
              </svg>}
            {status}
          </p>}
        {(message || (connection && connection.status !== 401)) && <p className="error" role="alert">{message || 'Connecting to the laptop…'}</p>}
      </div>
    </div>
  </main>
}
