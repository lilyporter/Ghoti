import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { liveRequest, useLive } from './live-api'
import { AttemptRow, AttemptsTable, formatSessionDate, ReviewHeading } from './SessionAttempts'
import TranscriptionEditor from './TranscriptionEditor'
import useSessionAudio from './useSessionAudio'
import AudioTrimTimeline from './AudioTrimTimeline'
import CompletedSessionReview, { hasNoTranscription } from './CompletedSessionReview'
import LiveCapture from './LiveCapture'
import './live-session.css'

function RecordingReview({ session, patient, attempt, playback, editing, onToggleTrim, hidden, focusAfterAnalysis }) {
  const saved = attempt.trim
  const [draft, setDraft] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [waveform, setWaveform] = useState(null)
  const [transcribing, setTranscribing] = useState(false)
  const trimButton = useRef(null)
  const retryButton = useRef(null)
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
      if (focusAfterAnalysis) playback.stop(sourcePrefix)
      const focused = document.activeElement
      if (focused === retryButton.current || focused?.closest('.dash-attempt-detail')?.id === trimId) {
        if (focusAfterAnalysis) focusAfterAnalysis()
        else trimButton.current?.focus({ preventScroll: true })
      }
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

  const attemptLabel = attempt.number > 1 ? `Attempt ${attempt.number}` : null
  const metadata = session.completed_at && attempt.capture_source === 'manual'
    ? [attemptLabel, 'Clip chosen manually'].filter(Boolean).join(' · ') : attemptLabel
  const retryAnalysis = attempt.analysis_error && <button className="dash-text-button" ref={retryButton} aria-disabled={busy}
    onClick={busy ? undefined : analyze}>{busy ? 'Retrying…' : 'Retry analysis'}</button>
  const noTranscription = session.completed_at && hasNoTranscription(attempt)
  let pendingLabel = noTranscription ? <div className="session-review-status">No transcription</div> : 'Analyzing…'
  if (attempt.analysis_error) {
    pendingLabel = session.completed_at ? <div className="session-review-status">
      <span>Analysis unavailable</span>{retryAnalysis}
    </div> : 'Analysis unavailable'
  }

  return <AttemptRow word={target.word} expected={target.target} result={noTranscription ? null : result} metadata={metadata} hidden={hidden}
    pendingLabel={pendingLabel} onPlay={playRecording} playing={isPlaying}
    onEdit={result ? () => { playback.clearError(); setTranscribing(true) } : undefined}
    details={details} detailsId={trimId} detailsVisible={editing} error={!editing && error} actions={<>
      <button className="dash-text-button live-trim-toggle" ref={trimButton} aria-expanded={editing} aria-controls={trimId}
        aria-label={editing ? `Hide trim for ${target.word}` : `Trim ${target.word} recording`}
        onClick={() => { setError(''); onToggleTrim(!editing) }}>{editing ? 'Hide trim' : 'Trim'}</button>
      {!session.completed_at && retryAnalysis}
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
  const workspace = useRef(null)
  const captureFocusRevision = useRef(null)
  const confirmation = useRef(null)
  const [deleteError, setDeleteError] = useState('')
  const { patient } = record
  const available = session?.client_id === patient.id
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
  const connected = Boolean(controller?.ready && !connection)
  useEffect(() => {
    if (captureFocusRevision.current === null || session?.revision === captureFocusRevision.current) return
    captureFocusRevision.current = null
    if (document.activeElement !== document.body) return
    const heading = workspace.current?.querySelector(done ? 'h1' : '[data-capture-heading]')
    if (heading) {
      heading.tabIndex = -1
      heading.focus()
    }
  }, [done, session?.revision])

  const command = (action, details) => {
    if (['capture', 'finish', 'next', 'retry', 'skip'].includes(action)) captureFocusRevision.current = session.revision
    act(`/sessions/${sessionId}/command`, { action, revision: session.revision, ...details })
  }
  const renderRecording = (attempt, hidden = false, focusAfterAnalysis) => <RecordingReview key={attempt.id} session={session} patient={patient} attempt={attempt}
    playback={playback} editing={trimAttempt === attempt.id} hidden={hidden} focusAfterAnalysis={focusAfterAnalysis}
    onToggleTrim={open => setTrimAttempt(current => open ? attempt.id : current === attempt.id ? null : current)} />
  const sessionTools = available && <div className="live-session-tools">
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
  </div>
  return <div className="live-workspace" ref={workspace}>
    <a className="workspace-back" href={returnHref}><span aria-hidden="true">←</span><span className="dash-action-label">{fromAll ? 'Back to all sessions' : `Back to ${patient.name.split(' ')[0]}’s sessions`}</span></a>
    {available && done ? <div className="session-review-heading">
      <div className="dash-profile">
        <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
        <div><h1>Session review</h1><p>{patient.name} · {session.title} · <time dateTime={session.completed_at}>{formatSessionDate(session.completed_at)}</time></p></div>
      </div>
      {sessionTools}
    </div> : <ReviewHeading patient={patient} label={available ? session.title : 'Live session'}
      reviewed={reviewRows.filter(row => row.reviewed).length} total={reviewRows.length} />}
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
    {available && !done && sessionTools}
    {available && !done && <LiveCapture key={session.revision} session={session} controller={controller}
      draft={controller?.session?.id === session.id ? controller.capture : null} connected={connected} busy={busy}
      pair={() => act('/pairing')} command={command} playback={playback} />}
    {available && done && <CompletedSessionReview session={session} rows={reviewRows} playback={playback} renderRecording={renderRecording} />}
    {available && !done && reviewRows.length > 0 && <AttemptsTable rows={reviewRows} error={playback.error}
      renderRow={attempt => renderRecording(attempt)} />}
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
