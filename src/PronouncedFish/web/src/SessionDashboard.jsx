import React, { useEffect, useRef, useState } from 'react'
import './dashboard.css'
import Mascot from './Mascot'
import TranscriptionEditor from './TranscriptionEditor'
import maya from './maya.json'
import overviewIcon from './assets/overview.svg'
import caseloadIcon from './assets/caseload.svg'
import sessionIcon from './assets/session.svg'
import practiceIcon from './assets/practice.svg'
import notesIcon from './assets/notes.svg'
import dashboardNote from './assets/dashboard-note.svg'
import dashboardPlay from './assets/dashboard-play.svg'

function ProgressHistory({ history }) {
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
      <div><h2>Sound-level trends</h2><p>Model target matches · Previous sessions</p></div>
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

export default function SessionDashboard({ samples, sampleError }) {
  const { patient } = maya
  const [session, setSession] = useState(null)
  const [history, setHistory] = useState([])
  const [historyError, setHistoryError] = useState(false)
  const [selectedHistory, setSelectedHistory] = useState(null)
  const [pendingOnly, setPendingOnly] = useState(false)
  const [error, setError] = useState('')
  const [playError, setPlayError] = useState('')
  const [editing, setEditing] = useState(null)
  const [saveCount, setSaveCount] = useState(0)
  const playingRef = useRef(null)

  useEffect(() => {
    const controller = new AbortController()
    fetch('/api/history', { signal: controller.signal })
      .then(response => {
        if (!response.ok) throw Error()
        return response.json()
      })
      .then(setHistory)
      .catch(error => { if (error.name !== 'AbortError') setHistoryError(true) })
    return () => controller.abort()
  }, [saveCount])

  useEffect(() => {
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
      playingRef.current?.pause()
    }
  }, [saveCount])

  const byId = new Map((session?.results || []).map(result => [result.sample_id, result]))
  const rows = samples.map(sample => ({ sample, result: byId.get(sample.id) })).filter(row => row.result)
  const historyIndex = history.findIndex(item => item.id === selectedHistory)
  const attemptRows = historyIndex < 0 ? rows : history[historyIndex].attempts.map(result => ({
    result,
    sample: { id: result.sample_id, target_word: result.target_word, audio_url: '/api/history/' + encodeURIComponent(result.sample_id) + '/audio' },
  }))
  const sessionKey = historyIndex < 0 ? session?.session_key : history[historyIndex].session_key
  const pendingAttempts = attemptRows.filter(({ result }) => !result.clinician_transcription)
  const visibleAttempts = pendingOnly ? pendingAttempts : attemptRows
  const reviewed = rows.filter(({ result }) => result.clinician_transcription).length
  const comparisons = rows.map(({ result }) => attemptAnalysis(result))
  const exact = comparisons.filter(analysis => analysis.matches_target).length
  const withChanges = comparisons.filter(analysis => analysis.status === 'ok' && !analysis.matches_target).length
  const unassessable = rows.length - exact - withChanges

  function selectSession(id) {
    setSelectedHistory(id)
    setPendingOnly(false)
    setPlayError('')
    playingRef.current?.pause()
  }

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

  return <div className="dashboard">
    <aside className="dash-sidebar">
      <div className="dash-brand"><Mascot small /> PronouncedFish</div>
      <nav aria-label="Patient record">
        <a className="dash-nav-item" href="#patient"><span><img src={overviewIcon} alt=""/></span>Overview</a>
        <a className="dash-nav-item" href="#history"><span><img src={caseloadIcon} alt=""/></span>Previous sessions</a>
        <a className="dash-nav-item dash-nav-active" href="#session"><span><img src={sessionIcon} alt=""/></span>Session analysis</a>
        <a className="dash-nav-item" href="#practice"><span><img src={practiceIcon} alt=""/></span>Practice plan</a>
        <a className="dash-nav-item" href="#notes"><span className="dash-nav-note"><img src={notesIcon} alt=""/></span>Clinical notes</a>
      </nav>
      <div className="dash-clinician"><span className="dash-avatar small">JL</span><span><strong>Jordan Lee, SLP</strong><small>Clinician</small></span></div>
    </aside>

    <div className="dash-main-area">
      <header className="dash-workspace-header"><span>Session analysis</span><span>{patient.language}</span></header>
      <main className="dash-content">
        <div id="patient" className="dash-profile">
          <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
          <div><h1>{patient.name}</h1><p>Age {patient.age} · {patient.language}</p></div>
          <a className="dash-notes-link" href="#notes"><span><img src={dashboardNote} alt=""/></span>Session notes</a>
        </div>
        <nav className="dash-tabs" aria-label="Maya Chen’s record">
          <a href="#session">Progress &amp; sessions</a>
          <a href="#practice">Practice plan</a>
          <a href="#notes">Notes</a>
        </nav>
        {(error || sampleError) && <p className="dash-load-error" role="alert">{error || sampleError}</p>}
        {!error && !sampleError && !rows.length && <p className="dash-loading">
          {session && samples.length ? 'Complete an iPad session to see its results.' : 'Loading session…'}
        </p>}

        <div id="session" className="dash-overview dash-session-overview">
          <ProgressHistory history={history} />
          {rows.length > 0 && <section className="dash-card dash-latest" aria-labelledby="session-heading">
            <div className="dash-card-heading">
              <h2 id="session-heading">{session.completed_at ? 'Latest session' : 'Example session'}</h2>
              {reviewed < rows.length && <a className="dash-pill dash-change-pill" href="#attempts" onClick={() => {
                selectSession(null)
                setPendingOnly(true)
              }}>{rows.length - reviewed} to review</a>}
            </div>
            <h3>Sunny Reef</h3>
            {session.completed_at && <time dateTime={session.completed_at}>{new Date(session.completed_at).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</time>}
            <dl className="dash-session-totals">
              <div><dt>Prompts</dt><dd>{new Set(rows.map(({ sample }) => sample.target_word)).size}</dd></div>
              <div><dt>Attempts</dt><dd>{rows.length}</dd></div>
              <div><dt>Reviewed</dt><dd>{reviewed}</dd></div>
            </dl>
            <div className="dash-session-score" role="status">
              <strong>{exact} / {rows.length}</strong>
              <span>{reviewed ? 'Word matches' : 'Model word matches'}{unassessable > 0 && <small>{unassessable} unassessed</small>}</span>
            </div>
          </section>}
        </div>

        {attemptRows.length > 0 && <>
          <section id="attempts" className="dash-card dash-attempts" aria-labelledby="attempts-heading">
            <div className="dash-attempts-header">
              <div><h2 id="attempts-heading">{historyIndex < 0 ? "Session attempts" : `Session ${historyIndex + 1} attempts`}</h2>{historyIndex < 0 && <span>Sunny Reef</span>}</div>
              <div className="dash-attempt-filters" role="group" aria-label="Filter attempts">
                {historyIndex >= 0 && <button className="dash-text-button" onClick={() => selectSession(null)}>Current session</button>}
                <button type="button" aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>All attempts ({attemptRows.length})</button>
                <button type="button" aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>Pending ({pendingAttempts.length})</button>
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
                      setEditing({ sample, result, key: sessionKey })
                    }}>Edit</button>
                  </div></td>
                </tr>
              })}
            </tbody></table></div>
          </section>
        </>}

        <div id="history" className="dash-overview dash-history-overview">
          <section className="dash-card dash-attempts">
            <div className="dash-attempts-header"><h2>Previous sessions</h2><span className="dash-pill">{history.length} sessions</span></div>
            {historyError && <p className="dash-load-error" role="alert">Could not load recording history.</p>}
            {history.length > 0 && <div className="dash-table-wrap"><table><thead><tr><th>Session</th><th>Attempts</th><th>Model matches</th><th>Analysis</th></tr></thead><tbody>
              {history.map(({ id, attempts }, index) => <tr key={id}>
                <td><strong>Session {index + 1}</strong></td>
                <td>{attempts.length}</td>
                <td>{attempts.filter(({ analysis }) => analysis.matches_target).length}/{attempts.length}</td>
                <td><a className="dash-text-button" href="#attempts" onClick={() => selectSession(id)} aria-label={`Review session ${index + 1}`}>Review</a></td>
              </tr>)}
            </tbody></table></div>}
          </section>
          <section id="practice" className="dash-card dash-home-practice">
            <h2>Practice goals</h2>
            {maya.goals.map(goal => <div className="dash-goal" key={goal.id}><div><span className="dash-pill">{goal.sound}</span><strong>{goal.title}</strong></div><small>Goal {goal.target}%</small></div>)}
            <h3>Practice words</h3>
            <div className="dash-practice-words">{maya.practice.words.map(word => <span key={word}>{word}</span>)}</div>
          </section>
        </div>
        <section id="notes" className="dash-card dash-clinical-notes"><h2>Clinical notes</h2>{maya.notes.map(note => <article key={note.id}><div><strong>{note.title}</strong><span>{note.author} · <time dateTime={note.createdAt}>{note.date}</time></span></div><p>{note.text}</p></article>)}</section>
      </main>
    </div>
    {editing && <TranscriptionEditor sample={editing.sample} result={editing.result}
      play={() => play(editing.sample)} playError={playError} onSave={saveTranscription}
      onClose={() => { setPlayError(''); setEditing(null) }} />}
  </div>
}
