import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { liveRequest, useLive } from './live-api'
import { AttemptRow, AttemptsTable, formatSessionDate, ReviewHeading } from './SessionAttempts'
import TranscriptionEditor from './TranscriptionEditor'
import useSessionAudio from './useSessionAudio'
import AudioTrimTimeline from './AudioTrimTimeline'
import WordArt from './WordArt'
import './live-session.css'

function RecordingReview({ session, patient, attempt, playback, editing, onToggleTrim }) {
  const saved = attempt.trim
  const [draft, setDraft] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [waveform, setWaveform] = useState(null)
  const [transcribing, setTranscribing] = useState(false)
  const trimButton = useRef(null)
  const trimId = `trim-${attempt.id}`
  const target = session.prompts[attempt.index]
  const crop = draft ?? saved
  const attemptPath = `/sessions/${session.id}/attempts/${attempt.id}`
  const url = `/api/live${attemptPath}/audio`
  const selection = value => `${url}?${new URLSearchParams({ ...value, playback: true })}`
  const sourcePrefix = `${url}?`
  const full = { start: 0, end: attempt.duration }
  const isTrimmed = crop.start > 0 || crop.end < attempt.duration
  const isPlaying = Boolean(playback.playing?.startsWith(sourcePrefix))
  const playhead = playback.position?.source.startsWith(sourcePrefix)
    ? Math.min(playback.position.seconds, attempt.duration) : null
  const result = attempt.result && { ...attempt.result, clinician_transcription: attempt.clinician_transcription }

  useEffect(() => {
    if (!editing || waveform) return
    const controller = new AbortController()
    liveRequest(`${attemptPath}/waveform`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setWaveform(data.peaks) })
      .catch(() => {})
    return () => controller.abort()
  }, [attemptPath, editing, waveform])

  function play(range) {
    setError('')
    playback.toggle(selection(range), target.word, range.start)
  }

  const playRecording = () => isPlaying ? playback.toggle(playback.playing, target.word) : play(editing ? crop : saved)

  function updateCrop(next) {
    if (next.start === crop.start && next.end === crop.end) return
    playback.stop(sourcePrefix)
    setDraft(next)
  }

  async function analyze() {
    setBusy(true)
    setError('')
    try {
      await liveRequest(`/sessions/${session.id}/attempts/${attempt.id}/analyze`, { method: 'PUT', body: crop })
      setDraft(null)
      if (document.activeElement?.closest('.dash-attempt-detail')?.id === trimId) trimButton.current?.focus({ preventScroll: true })
      onToggleTrim(false)
    } catch (reason) {
      setError(reason.message)
    } finally {
      setBusy(false)
    }
  }

  const details = <>
    <div className="live-trim">
      <AudioTrimTimeline peaks={waveform ?? attempt.peaks} duration={attempt.duration} crop={crop} playhead={playhead} playing={editing && isPlaying}
        readPosition={playback.readPosition} sourcePrefix={sourcePrefix}
        onCrop={updateCrop} onSeek={seconds => playback.seek(selection(full), seconds, target.word, isPlaying)} />
      <div className="live-actions">
        <button className="live-button live-trim-play" onClick={() => play(crop)}>
          {playback.playing === selection(crop) ? 'Pause selection' : 'Play selection'}
        </button>
        <button className="live-button live-trim-play" disabled={!isTrimmed} onClick={() => play(full)}>
          {isTrimmed && playback.playing === selection(full) ? 'Pause original' : 'Play original'}
        </button>
        <button className="live-button" disabled={!isTrimmed} onClick={() => updateCrop(full)}>Reset trim</button>
        <button className="live-button live-primary" disabled={busy} onClick={analyze}>{busy ? 'Analyzing…' : 'Analyze selection'}</button>
      </div>
    </div>
    {error && <p className="dash-load-error" role="alert">{error}</p>}
  </>

  return <AttemptRow word={target.word} expected={target.target} result={result} metadata={attempt.number > 1 ? `Attempt ${attempt.number}` : null}
    pendingLabel={attempt.analysis_error ? 'Analysis unavailable' : 'Analyzing…'} onPlay={playRecording} playing={isPlaying}
    onEdit={result ? () => { playback.clearError(); setTranscribing(true) } : undefined}
    details={details} detailsId={trimId} detailsVisible={editing} error={!editing && error} actions={<>
      <button className="dash-text-button live-trim-toggle" ref={trimButton} aria-expanded={editing} aria-controls={trimId}
        aria-label={editing ? `Hide trim for ${target.word}` : `Trim ${target.word} recording`}
        onClick={() => { setError(''); onToggleTrim(!editing) }}>{editing ? 'Hide trim' : 'Trim'}</button>
      {attempt.analysis_error && <button className="dash-text-button" disabled={busy} onClick={analyze}>Retry analysis</button>}
      {transcribing && <TranscriptionEditor sample={{ target_word: target.word }} result={result} patientName={patient.name}
        sessionLabel={session.completed_at ? `${session.title} · ${formatSessionDate(session.completed_at)}` : session.title}
        play={playRecording} playing={isPlaying} playError={playback.error} onClose={() => setTranscribing(false)}
        onSave={phones => liveRequest(`/sessions/${session.id}/attempts/${attempt.id}/transcription`, { method: 'PUT', body: { phones } })} />}
    </>} />
}

export default function LiveSession({ record, sessionId, recordHref, returnHref, records, fromAll }) {
  const playback = useSessionAudio()
  const [controller, connection] = useLive('/controller')
  const [session, loadError] = useLive(sessionId ? `/sessions/${sessionId}` : null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [title, setTitle] = useState('Sunny Reef')
  const [rename, setRename] = useState(null)
  const [trimAttempt, setTrimAttempt] = useState(null)
  const confirmation = useRef(null)
  const [deleteError, setDeleteError] = useState('')
  const { patient } = record
  const available = session?.client_id === patient.id
  const attemptCount = session?.attempts.filter(item => item.index === session.index).length ?? 0
  const done = Boolean(session?.completed_at)
  const counts = new Map()
  const reviewRows = available ? session.attempts.map(attempt => {
    const number = (counts.get(attempt.index) ?? 0) + 1
    counts.set(attempt.index, number)
    return { ...attempt, reviewed: Boolean(attempt.clinician_transcription), number }
  }) : []

  async function act(path, body) {
    setBusy(true)
    setError('')
    try {
      const next = await liveRequest(path, { method: 'POST', body })
      if (path === '/sessions') window.location.assign(`${recordHref}/live/${next.id}${window.location.search}`)
    } catch (reason) {
      setError(reason.message)
    } finally {
      setBusy(false)
    }
  }

  async function saveName(event) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      await liveRequest(`/sessions/${sessionId}`, { method: 'PATCH', body: { title: rename.trim() } })
      setRename(null)
    } catch (reason) {
      setError(reason.message)
    } finally {
      setBusy(false)
    }
  }

  async function deleteSession() {
    setBusy(true)
    setDeleteError('')
    try {
      await liveRequest(`/sessions/${sessionId}`, { method: 'DELETE' })
      window.location.assign(returnHref)
    } catch (reason) {
      setDeleteError(reason.message)
      setBusy(false)
    }
  }

  const active = controller?.session
  const activeName = records.find(item => item.patient.id === active?.client_id)?.patient.name
  const pairCode = controller?.code
  const connected = Boolean(controller?.ready && !connection)
  const command = action => act(`/sessions/${sessionId}/command`, { action, revision: session.revision })
  return <div className="live-workspace">
    <a className="workspace-back" href={returnHref}><span aria-hidden="true">←</span><span className="dash-action-label">{fromAll ? 'Back to all sessions' : `Back to ${patient.name.split(' ')[0]}’s sessions`}</span></a>
    <ReviewHeading patient={patient} label={available ? session.title : 'Live session'}
      completedAt={available ? session.completed_at : null} reviewed={reviewRows.filter(row => row.reviewed).length} total={reviewRows.length} />
    {(error || connection || loadError) && <p className="dash-load-error" role="alert">{error || connection?.message || loadError?.message}</p>}
    {!sessionId && <section className="dash-card live-panel">
      <h2>{active ? 'Session in progress' : 'New session'}</h2>
      {active ? <>
        <p>{activeName ?? 'Active client'} · {active.title ?? 'Sunny Reef'}</p>
        <div className="live-actions"><a className="live-button" href={`/slp/clients/${active.client_id}/live/${active.id}`}>Open active session</a></div>
      </> : <form className="live-name-form" onSubmit={event => { event.preventDefault(); act('/sessions', { client_id: patient.id, title: title.trim() }) }}>
        <label>Session name<input value={title} maxLength={80} required onChange={event => setTitle(event.target.value)} /></label>
        <button className="live-button live-primary" disabled={busy || !controller || !title.trim()}>Start session</button>
      </form>}
    </section>}
    {sessionId && !session && !loadError && <p role="status">Loading session…</p>}
    {sessionId && session && !available && <p role="alert">Session unavailable for this client.</p>}
    {available && <div className="live-session-tools">
      {rename === null ? <div className="live-actions">
        <button className="live-button" disabled={busy} onClick={() => setRename(session.title)}>Rename session</button>
        {done && <button className="live-button live-delete" disabled={busy} onClick={() => {
          setDeleteError('')
          confirmation.current.showModal()
        }}>Delete session</button>}
      </div> : <form className="live-name-form" onSubmit={saveName}>
        <label>Session name<input value={rename} maxLength={80} required onChange={event => setRename(event.target.value)} /></label>
        <button className="live-button live-primary" disabled={busy || !rename.trim()}>Save name</button>
        <button className="live-button" type="button" disabled={busy} onClick={() => setRename(null)}>Cancel</button>
      </form>}
    </div>}
    {available && !done && <section className="dash-card live-panel">
      <div className="live-attempt-heading">
        <h2>Picture {session.index + 1} of {session.prompts.length}</h2>
        <p role="status">{connected ? 'iPad ready' : controller?.paired ? 'Waiting for microphone' : 'Waiting for iPad'}</p>
      </div>
      {!connected && session.phase === 'ready' && <div className="live-actions">
        <button className="live-button" disabled={busy || !controller} onClick={() => act('/pairing')}>
          {pairCode ? 'New code' : controller?.paired ? 'Pair iPad again' : 'Pair iPad'}
        </button>
        {pairCode && <strong aria-label="iPad pairing code">{pairCode}</strong>}
      </div>}
      <div className="live-prompt">
        <WordArt word={session.prompts[session.index].word} />
        <div><h3>{session.prompts[session.index].word}</h3><p role="status">
          {session.phase === 'starting' ? 'Starting recording…' : session.phase === 'recording' ? 'Recording' : session.phase === 'uploading' ? 'Saving recording…' : `${attemptCount} recorded`}
        </p></div>
      </div>
      <div className="live-actions">
        {session.phase === 'ready' ? <>
          <button className="live-button live-primary" disabled={busy || !connected} onClick={() => command('record')}>{attemptCount ? 'Record again' : 'Record'}</button>
          <button className="live-button" disabled={busy || !attemptCount} onClick={() => command('next')}>{session.index + 1 === session.prompts.length ? 'Finish and review' : 'Next picture'}</button>
          {attemptCount === 0 && <button className="live-button" disabled={busy} onClick={() => command('skip')}>Skip picture</button>}
          <button className="live-button" disabled={busy} onClick={() => command('finish')}>End session</button>
        </> : <>
          {session.phase === 'recording' && <button className="live-button live-primary" disabled={busy} onClick={() => command('stop')}>Stop</button>}
          <button className="live-button" disabled={busy} onClick={() => command('discard')}>Discard recording</button>
        </>}
      </div>
    </section>}
    {available && (done || reviewRows.length > 0) && <AttemptsTable rows={reviewRows} error={playback.error}
      renderRow={attempt => <RecordingReview key={attempt.id} session={session} patient={patient} attempt={attempt}
        playback={playback} editing={trimAttempt === attempt.id}
        onToggleTrim={open => setTrimAttempt(current => open ? attempt.id : current === attempt.id ? null : current)} />} />}
    {available && done && createPortal(
      <dialog className="live-confirmation" ref={confirmation} aria-labelledby="delete-session-title"
        aria-describedby="delete-session-description" onCancel={event => { if (busy) event.preventDefault() }}>
        <h2 id="delete-session-title">Delete session?</h2>
        <p id="delete-session-description"><strong>{session.title}</strong> and its recordings will be permanently deleted.</p>
        {deleteError && <p className="live-confirmation-error" role="alert">{deleteError}</p>}
        <div className="live-actions">
          <button className="live-button" disabled={busy} onClick={() => confirmation.current.close()}>Cancel</button>
          <button className="live-button live-delete-confirm" disabled={busy} onClick={deleteSession}>
            {busy ? 'Deleting…' : 'Delete session'}
          </button>
        </div>
      </dialog>, document.body)}
  </div>
}
