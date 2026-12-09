import React, { useEffect, useState } from 'react'
import SessionDashboard from './SessionDashboard'
import PracticePlan from './PracticePlan'
import caseloadIcon from './assets/caseload.svg'
import sessionIcon from './assets/session.svg'
import practiceIcon from './assets/practice.svg'
import notesIcon from './assets/notes.svg'
import brandIcon from './assets/workspace-brand.svg'
import peopleIcon from './assets/caseload-children.svg'
import sessionsIcon from './assets/caseload-sessions.svg'
import reviewIcon from './assets/caseload-review.svg'
import clockIcon from './assets/caseload-clock.svg'
import searchIcon from './assets/caseload-search.svg'
import arrowIcon from './assets/caseload-arrow.svg'
import maya from './maya.json'
import caseload from './caseload.json'
import './dashboard.css'
import './clinician-workspace.css'

const clients = [maya, ...caseload.map(({ goals, practice, ...patient }) => ({ patient, goals, practice }))]
const dateOptions = { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }
const clientPath = patient => `/slp/clients/${patient.id}`

function WorkspaceSidebar({ sessionsPage, record, practicePage, sessionId }) {
  const { clinician } = maya
  const [hash, setHash] = useState(() => window.location.hash)
  useEffect(() => {
    const update = () => setHash(window.location.hash)
    window.addEventListener('hashchange', update)
    return () => window.removeEventListener('hashchange', update)
  }, [])
  const path = record && clientPath(record.patient)
  const hasRecordings = record?.patient.id === maya.patient.id
  const section = practicePage ? 'practice' : hash === '#notes' ? 'notes' : hash === '#history' || (sessionId && sessionId !== 'current') ? 'history' : 'record'
  const current = key => section === key ? 'location' : undefined
  return <aside className="dash-sidebar">
    <a className="dash-brand workspace-brand" href="/slp"><img src={brandIcon} alt="" />PronouncedFish</a>
    <nav aria-label="Clinician workspace">
      <a className={`dash-nav-item${sessionsPage ? '' : ' dash-nav-active'}`} href="/slp"
        aria-current={sessionsPage ? undefined : record ? 'location' : 'page'}><span><img src={caseloadIcon} alt="" /></span>Caseload</a>
      <a className={`dash-nav-item${sessionsPage ? ' dash-nav-active' : ''}`} href="/slp/sessions"
        aria-current={sessionsPage ? 'page' : undefined}><span><img src={sessionIcon} alt="" /></span>Sessions</a>
    </nav>
    {record && <nav className="workspace-record-nav" aria-label={`${record.patient.name}’s record`}>
      <p>{record.patient.name}</p>
      <a className="dash-nav-item" href={practicePage || sessionId ? path : '#patient'} aria-current={current('record')}>
        <span><img src={sessionIcon} alt="" /></span>{hasRecordings ? 'Progress & sessions' : 'Client record'}
      </a>
      {hasRecordings && <a className="dash-nav-item workspace-history-link" href={practicePage ? `${path}#history` : '#history'}
        aria-current={current('history')}>Previous sessions</a>}
      <a className="dash-nav-item" href={`${path}/practice`} aria-current={current('practice')}>
        <span><img src={practiceIcon} alt="" /></span>Practice plan
      </a>
      {hasRecordings && <a className="dash-nav-item" href={practicePage ? `${path}#notes` : '#notes'} aria-current={current('notes')}>
        <span className="workspace-notes-icon"><img src={notesIcon} alt="" /></span>Clinical notes
      </a>}
    </nav>}
    <div className="dash-clinician"><span className="dash-avatar small" aria-hidden="true">{clinician.initials}</span>
      <span><strong>{clinician.name}, {clinician.credential}</strong><small>{clinician.role}</small></span>
    </div>
  </aside>
}

function Caseload({ sessionsPage }) {
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  const [sessionData, setSessionData] = useState(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const get = async path => {
      const response = await fetch(path, { signal: controller.signal })
      if (!response.ok) throw Error()
      return response.json()
    }
    Promise.all([get('/api/analysis'), get('/api/history')])
      .then(([current, history]) => setSessionData({ current, history }))
      .catch(reason => { if (reason.name !== 'AbortError') setError(true) })
    return () => controller.abort()
  }, [])
  const latest = sessionData?.current
  const date = latest?.completed_at ? new Date(latest.completed_at).toLocaleString([], dateOptions) : null
  const currentAttempts = latest?.results ?? []
  const sessions = [
    ...(currentAttempts.length ? [{ id: 'current', title: 'Sunny Reef', date, attempts: currentAttempts }] : []),
    ...(sessionData?.history ?? []).map(({ id, attempts }, index) => ({ id, title: `Session ${index + 1}`, attempts })),
  ]
  const pending = sessions.reduce((count, { attempts }) =>
    count + attempts.filter(attempt => !attempt.clinician_transcription).length, 0)
  const people = clients.filter(({ patient }) => patient.name.toLowerCase().includes(query.trim().toLowerCase()))
  const visibleSessions = maya.patient.name.toLowerCase().includes(query.trim().toLowerCase()) ? sessions : []
  const summary = [
    ['Active caseload', clients.length, peopleIcon],
    ['Recorded sessions', sessionData ? sessions.length : '—', sessionsIcon],
    ['Attempts to review', sessionData ? pending : '—', reviewIcon],
    ['Latest session', date ?? (latest?.results.length ? 'Sunny Reef' : '—'), clockIcon],
  ]

  function search(value) {
    setQuery(value)
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('q', value)
    else url.searchParams.delete('q')
    window.history.replaceState(null, '', url)
  }

  return <>
    <h1 className="workspace-title">{sessionsPage ? 'Sessions' : 'Caseload'}</h1>
    {!sessionsPage && <dl className="caseload-summary">
      {summary.map(([label, value, icon]) => <div className="dash-card" key={label}>
        <dt>{label}<img src={icon} alt="" /></dt><dd>{value}</dd>
      </div>)}
    </dl>}
    {error && <p className="dash-load-error" role="alert">Could not load sessions.</p>}
    <section className="dash-card caseload-list" aria-labelledby="workspace-list-heading">
      <div className="caseload-list-header">
        <h2 id="workspace-list-heading">{sessionsPage ? 'Recorded sessions' : 'Your clients'}</h2>
        <label className="caseload-search">
          <img src={searchIcon} alt="" />
          <input type="search" aria-label="Search clients" placeholder="Search clients" value={query}
            onChange={event => search(event.target.value)} />
        </label>
      </div>
      {sessionsPage ? (
        sessionData && visibleSessions.length > 0 ? <table><thead><tr><th>Session</th><th>Client</th><th>To review</th><th><span className="dash-sr-only">Open</span></th></tr></thead>
          <tbody>{visibleSessions.map(({ id, title, date: completedAt, attempts }) => <tr key={id}>
            <td><strong>{title}</strong>{completedAt && <small>{completedAt}</small>}</td>
            <td>{maya.patient.name}</td>
            <td>{attempts.filter(attempt => !attempt.clinician_transcription).length}</td>
            <td><a className="caseload-record-link" href={`${clientPath(maya.patient)}/sessions/${id}#attempts`}
              aria-label={`Review ${title} for ${maya.patient.name}`}>Review <img src={arrowIcon} alt="" /></a></td>
          </tr>)}</tbody></table>
          : <p className="caseload-empty" role="status">{error ? 'Session list unavailable.' : sessionData ? 'No sessions found.' : 'Loading sessions…'}</p>
      ) : people.length ? <table><thead><tr><th>Client</th><th>Active target</th><th>Recent activity</th><th><span className="dash-sr-only">Open</span></th></tr></thead>
        <tbody>{people.map(({ patient, goals }) => <tr key={patient.id}>
          <td><div className="caseload-client"><span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
            <div><strong>{patient.name}</strong><small>Age {patient.age}</small></div></div></td>
          <td><strong>{goals[0]?.sound ?? '—'}</strong><small>{goals[0]?.title}</small></td>
          <td>{patient.id === maya.patient.id && currentAttempts.length ? date ?? 'Sunny Reef' : '—'}</td>
          <td><a className="caseload-record-link" href={clientPath(patient)} aria-label={`Open ${patient.name}’s record`}>
            Open record <img src={arrowIcon} alt="" /></a></td>
        </tr>)}</tbody></table> : <p className="caseload-empty" role="status">No clients match “{query}”.</p>}
    </section>
  </>
}

export default function ClinicianWorkspace({ samples, sampleError }) {
  const path = window.location.pathname.replace(/\/$/, '')
  const sessionsPage = path === '/slp/sessions'
  const match = path.match(/^\/slp\/clients\/([^/]+)(?:\/practice|\/sessions\/([^/]+))?$/)
  const record = clients.find(({ patient }) => patient.id === match?.[1])
  const practicePage = Boolean(match && path.endsWith('/practice'))
  const sessionId = match?.[2]
  const hasRecordings = record?.patient.id === maya.patient.id
  const pageLabel = record ? practicePage ? 'Practice plan' : 'Client record' : sessionsPage ? 'Sessions' : 'Caseload'

  return <div className="dashboard workspace-shell">
    <WorkspaceSidebar sessionsPage={sessionsPage} record={record} practicePage={practicePage} sessionId={sessionId} />
    <div className="dash-main-area">
      <header className="dash-workspace-header">
        <span>{pageLabel}</span>{record && <span>{record.patient.language}</span>}
      </header>
      <main className="dash-content">
        {record ? <>
          <nav className="workspace-breadcrumb" aria-label="Breadcrumb">
            <a href="/slp">Caseload</a><span aria-hidden="true">›</span>
            {practicePage || sessionId ? <>
              <a href={clientPath(record.patient)}>{record.patient.name}</a><span aria-hidden="true">›</span>
              <span aria-current="page">{practicePage ? 'Practice plan' : 'Session review'}</span>
            </> : <span aria-current="page">{record.patient.name}</span>}
          </nav>
          {practicePage ? <PracticePlan key={record.patient.id} patient={record.patient} goals={record.goals} practice={record.practice} />
            : hasRecordings ? <SessionDashboard samples={samples} sampleError={sampleError} record={record}
              sessionId={sessionId} />
              : sessionId ? <section className="dash-card caseload-empty"><h1>{record.patient.name}</h1>
                <p>Session unavailable.</p><a href={clientPath(record.patient)}>Back to client record</a></section> : <>
                <div className="dash-profile" id="patient">
                  <span className="dash-avatar" aria-hidden="true">{record.patient.initials}</span>
                  <div><h1>{record.patient.name}</h1><p>Age {record.patient.age} · {record.patient.language}</p></div>
                  <a className="dash-notes-link" href={`${clientPath(record.patient)}/practice`}>Practice plan</a>
                </div>
                <section className="dash-card caseload-empty client-empty" aria-labelledby="client-sessions-title">
                  <h2 id="client-sessions-title">Sessions</h2><p>No recorded sessions for {record.patient.name}.</p>
                </section>
              </>}
        </> : path === '/slp' || sessionsPage ? <Caseload sessionsPage={sessionsPage} />
          : <section className="dash-card caseload-empty"><h1>Page unavailable</h1><p><a href="/slp">Back to caseload</a></p></section>}
      </main>
    </div>
  </div>
}
