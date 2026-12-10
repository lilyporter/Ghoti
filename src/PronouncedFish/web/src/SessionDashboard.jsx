import React, { useEffect, useRef, useState } from 'react'
import './dashboard.css'
import TranscriptionEditor from './TranscriptionEditor'
import dashboardPlay from './assets/dashboard-play.svg'

export function formatSessionDate(value) {
  return new Date(value).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function ProgressHistory({ history }) {
  const [positionFilter, setPositionFilter] = useState('all')
  const series = ['Initial', 'Final'].filter(position => positionFilter === 'all' || position === positionFilter).map(position => ({
    position,
    color: position === 'Initial' ? '#1672e8' : '#33866b',
    points: history.map(({ attempts }, index) => {
      const tokens = attempts.flatMap(({ analysis }) => {
        if (analysis.status !== 'ok') return []
        const targetIndex = position === 'Initial' ? 0 : analysis.expected_phones.length - 1
        return analysis.alignment.filter(token => token.expected_index === targetIndex && token.expected_phone === 's')
      })
      const matched = tokens.filter(token => token.kind === 'match').length
      return {
        x: 44 + index * 640 / Math.max(1, history.length - 1),
        y: tokens.length ? 170 - 160 * matched / tokens.length : null,
        matched,
        total: tokens.length,
      }
    }),
  }))
  return <section className="dash-card dash-history">
    <div className="dash-card-heading dash-trend-heading">
      <div><h2>Model target matches</h2><p>Previous sessions</p></div>
      <div className="dash-trend-filters">
        <span className="dash-trend-sound">/s/</span>
        <select aria-label="Sound position" value={positionFilter} onChange={event => setPositionFilter(event.target.value)} disabled={!history.length}>
          <option value="all">All positions</option><option>Initial</option><option>Final</option>
        </select>
      </div>
    </div>
    {history.length ? <svg className="dash-history-chart" viewBox="0 0 706 206" role="img" aria-labelledby="trend-title">
      <title id="trend-title">{series.map(({ position, points }) => position + ' /s/: ' + points.map(({ matched, total }) => matched + ' of ' + total).join(', ')).join('. ')}</title>
      {[0, 25, 50, 75, 100].map(value => <g key={value}><text x="0" y={174 - value * 1.6}>{value}%</text><line x1="40" x2="706" y1={170 - value * 1.6} y2={170 - value * 1.6}/></g>)}
      {series.map(({ position, color, points }) => <g key={position}>
        {points.map(({ x, y, matched, total }, index) => y !== null && <g key={history[index].id}>
          {index > 0 && points[index - 1].y !== null && <path d={`M${points[index - 1].x},${points[index - 1].y} L${x},${y}`} fill="none" stroke={color} strokeWidth="2" strokeDasharray={position === 'Final' ? '6 4' : undefined}/>}
          <circle cx={x} cy={y} r="4" fill={color}><title>{position} /s/ · {matched}/{total} matched</title></circle>
        </g>)}
      </g>)}
      {history.map(({ id }, index) => <text key={id} x={series[0].points[index].x} y="196" textAnchor="middle">Session {index + 1}</text>)}
    </svg> : <p className="dash-loading">No recording history available.</p>}
    {history.length > 0 && <div className="dash-legend">{series.map(({ position }) =>
      <span key={position}><i className={position === 'Initial' ? 'blue-line' : 'green-line'}/> /s/ · {position}</span>)}</div>}
  </section>
}

function describeDifference(row) {
  if (row.kind === 'substitution') return `[${row.recognized_phone}] for /${row.expected_phone}/`
  if (row.kind === 'omission') return `Missing /${row.expected_phone}/`
  return `Extra [${row.recognized_phone}]`
}

function PhoneSequence({ phones, alignment, target = false }) {
  if (!phones.length) return '—'
  return <span className="dash-phone">
    {target ? '/' : '['}
    {phones.map((phone, index) => {
      const row = alignment[index]
      return <React.Fragment key={index}>
        {index > 0 && ' '}
        {row && row.kind !== 'match' ? <mark title={describeDifference(row)}>{phone}</mark> : phone}
      </React.Fragment>
    })}
    {target ? '/' : ']'}
  </span>
}

function attemptAnalysis(result) {
  return result.clinician_transcription?.analysis ?? result.analysis
}

export default function SessionDashboard({ samples, sampleError, record, sessionId }) {
  const { patient } = record
  const pastSessionId = sessionId === 'current' ? undefined : sessionId
  const [session, setSession] = useState(null)
  const [history, setHistory] = useState([])
  const [historyLoaded, setHistoryLoaded] = useState(false)
  const [historyError, setHistoryError] = useState(false)
  const [pendingOnly, setPendingOnly] = useState(() => new URLSearchParams(window.location.search).get('review') === 'pending')
  const [error, setError] = useState('')
  const [playError, setPlayError] = useState('')
  const [editing, setEditing] = useState(null)
  const [saveCount, setSaveCount] = useState(0)
  const playingRef = useRef(null)

  useEffect(() => {
    if (!pastSessionId) return
    const controller = new AbortController()
    fetch('/api/history', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw Error()
        return response.json()
      })
      .then(data => {
        setHistory(data)
        setHistoryLoaded(true)
        setHistoryError(false)
      })
      .catch(error => { if (error.name !== 'AbortError') setHistoryError(true) })
    return () => controller.abort()
  }, [pastSessionId, saveCount])

  useEffect(() => {
    if (pastSessionId) return
    let stopped = false
    let timer
    const controller = new AbortController()

    async function loadSession() {
      try {
        const response = await fetch('/api/analysis', { signal: controller.signal })
        if (!response.ok) throw Error('Could not load the session.')
        const data = await response.json()
        if (!stopped) {
          setSession(data)
          setError('')
        }
      } catch (error) {
        if (!stopped) setError(error.message)
      } finally {
        if (!stopped) timer = setTimeout(loadSession, 2000)
      }
    }

    loadSession()
    return () => {
      stopped = true
      controller.abort()
      clearTimeout(timer)
    }
  }, [pastSessionId, saveCount])

  useEffect(() => () => { playingRef.current?.pause() }, [])

  const byId = new Map((session?.results || []).map(result => [result.sample_id, result]))
  const rows = samples.map(sample => ({ sample, result: byId.get(sample.id) })).filter(row => row.result)
  const historyIndex = history.findIndex(item => item.id === pastSessionId)
  const attemptRows = historyIndex < 0 ? rows : history[historyIndex].attempts.map(result => ({
    result,
    sample: { id: result.sample_id, target_word: result.target_word, audio_url: '/api/history/' + encodeURIComponent(result.sample_id) + '/audio' },
  }))
  const sessionKey = historyIndex < 0 ? session?.session_key : history[historyIndex].session_key
  const pendingAttempts = attemptRows.filter(({ result }) => !result.clinician_transcription)
  const visibleAttempts = pendingOnly ? pendingAttempts : attemptRows
  const reviewed = attemptRows.length - pendingAttempts.length
  const label = historyIndex < 0 ? 'Sunny Reef' : `Session ${historyIndex + 1}`
  const completedAt = historyIndex < 0 ? session?.completed_at : history[historyIndex].completed_at

  function play(sample) {
    playingRef.current?.pause()
    setPlayError('')
    const audio = new Audio(sample.audio_url)
    playingRef.current = audio
    audio.play().catch(() => setPlayError(`Could not play ${sample.target_word}.`))
  }

  async function saveTranscription(phones) {
    const { sample, key } = editing
    const response = await fetch(`/api/attempts/${encodeURIComponent(sample.id)}/transcription`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_key: key, phones }),
    }).catch(() => null)
    if (!response?.ok) {
      if (response?.status === 409) throw Error('A newer session is available. Reopen the attempt to edit it.')
      if (response?.status === 422) throw Error('Use up to 100 IPA phones, each no longer than 24 characters.')
      throw Error(phones === null ? 'Could not restore the model output.' : 'Could not save the transcription.')
    }
    const correction = await response.json()
    const update = result => result.sample_id === sample.id ? { ...result, clinician_transcription: correction } : result
    setSession(current => current?.session_key === key ? { ...current, results: current.results.map(update) } : current)
    setHistory(current => current.map(item => item.session_key === key ? { ...item, attempts: item.attempts.map(update) } : item))
    setSaveCount(count => count + 1)
  }

  if (pastSessionId && historyIndex < 0) return <section className="dash-card caseload-empty">
    <h1>{patient.name}</h1>
    <p role="status">{historyLoaded || historyError ? 'Session unavailable.' : 'Loading session…'}</p>
  </section>

  return <>
    <div className="dash-profile workspace-review-heading">
      <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
      <div><h1>{patient.name}</h1><p>{label}{completedAt && <> · <time dateTime={completedAt}>{formatSessionDate(completedAt)}</time></>}</p></div>
      {attemptRows.length > 0 && <span className="workspace-review-count" role="status">{reviewed} of {attemptRows.length} reviewed</span>}
    </div>
    {!pastSessionId && (error || sampleError) && <p className="dash-load-error" role="alert">{error || sampleError}</p>}
    {!pastSessionId && !error && !sampleError && !rows.length && <p className="dash-loading">
      {session && samples.length ? 'Complete an iPad session to see its results.' : 'Loading session…'}
    </p>}
    {pastSessionId && !attemptRows.length && <p className="dash-loading">No attempts in this session.</p>}
    {attemptRows.length > 0 &&
      <section id="attempts" className="dash-card dash-attempts" aria-labelledby="attempts-heading">
        <div className="dash-attempts-header">
          <h2 id="attempts-heading">Attempts</h2>
          <div className="dash-attempt-filters" role="group" aria-label="Filter attempts">
            <button type="button" aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>All attempts</button>
            <button type="button" aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>To review ({pendingAttempts.length})</button>
          </div>
        </div>
        {playError && !editing && <p className="dash-load-error" role="alert">{playError}</p>}
        <div className="dash-table-wrap"><table className="dash-results"><thead><tr><th>Word</th><th>Target</th><th>Transcription</th><th>Actions</th></tr></thead><tbody>
          {!visibleAttempts.length && <tr><td colSpan="4">No pending attempts.</td></tr>}
          {visibleAttempts.map(({ sample, result }) => {
            const correction = result.clinician_transcription
            const analysis = attemptAnalysis(result)
            const alignment = analysis.alignment
            const differences = alignment.filter(row => row.kind !== 'match')
            const source = correction ? 'Clinician' : 'Model'
            return <tr key={sample.id}>
              <td><strong>{sample.target_word}</strong></td>
              <td><PhoneSequence target phones={analysis.selected_expected_phones ?? analysis.expected_phones}
                alignment={alignment.filter(row => row.expected_phone != null)} /></td>
              <td>
                <PhoneSequence phones={correction?.phones ?? result.recognition.recognized_phones}
                  alignment={alignment.filter(row => row.recognized_phone != null)} />
                <small className="dash-result-meta">{source}</small>
                {differences.length > 0 && <span className="dash-result-details">{differences.map(describeDifference).join('. ')}.</span>}
              </td>
              <td><div className="dash-attempt-actions">
                <button className="dash-play" onClick={() => play(sample)} aria-label={`Play ${sample.target_word} recording`}><img src={dashboardPlay} alt=""/></button>
                <button className="dash-text-button" aria-label={`Edit transcription for ${sample.target_word}`} onClick={() => {
                  setPlayError('')
                  setEditing({ sample, result, key: sessionKey, label: completedAt ? `${label} · ${formatSessionDate(completedAt)}` : label })
                }}>Edit</button>
              </div></td>
            </tr>
          })}
        </tbody></table></div>
      </section>
    }
    {editing && <TranscriptionEditor sample={editing.sample} result={editing.result} patientName={patient.name}
      sessionLabel={editing.label}
      play={() => play(editing.sample)} playError={playError} onSave={saveTranscription}
      onClose={() => { setPlayError(''); setEditing(null) }} />}
  </>
}
