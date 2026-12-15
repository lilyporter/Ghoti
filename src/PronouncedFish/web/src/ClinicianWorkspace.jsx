import React, { useEffect, useState } from 'react'
import SessionDashboard, { ProgressHistory } from './SessionDashboard'
import { formatSessionDate } from './SessionAttempts'
import PracticePlan from './PracticePlan'
import LiveSession from './LiveSession'
import SessionSetup from './SessionSetup'
import { useLive } from './live-api'
import brandIcon from './assets/workspace-brand.svg'
import searchIcon from './assets/caseload-search.svg'
import maya from './maya.json'
import caseload from './caseload.json'
import './dashboard.css'
import './clinician-workspace.css'

const clients = [maya, ...caseload.map(({ goals, practice, ...patient }) => ({ patient, goals, practice }))]
const clientPath = patient => `/slp/clients/${patient.id}`

function WorkspaceHeader({ sessionsPage }) {
  const { clinician } = maya
  return <header className="workspace-header">
    <a className="dash-brand workspace-brand" href="/slp"><img src={brandIcon} alt="" />PronouncedFish</a>
    <nav aria-label="Clinician workspace">
      <a href="/slp" aria-current={!sessionsPage ? 'location' : undefined}>Caseload</a>
      <a href="/slp/sessions" aria-current={sessionsPage ? 'location' : undefined}>All sessions</a>
    </nav>
    <div className="workspace-clinician"><span className="dash-avatar small" aria-hidden="true">{clinician.initials}</span>
      <span>{clinician.name}, {clinician.credential}</span>
    </div>
  </header>
}

function BackLink({ href, children }) {
  return <a className="workspace-back" href={href}><span aria-hidden="true">←</span><span className="dash-action-label">{children}</span></a>
}

function ClientHeader({ record, practicePage, caseloadHref }) {
  const { patient } = record
  const path = clientPath(patient)
  return <>
    <BackLink href={caseloadHref}>Back to caseload</BackLink>
    <div className="dash-profile">
      <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
      <div><h1>{patient.name}</h1><p>Age {patient.age} · {patient.language}</p></div>
    </div>
    <nav className="workspace-client-nav" aria-label={`${patient.name}’s record`}>
      <a href={`${path}${window.location.search}`} aria-current={practicePage ? undefined : 'page'}>Sessions</a>
      <a href={`${path}/practice${window.location.search}`} aria-current={practicePage ? 'page' : undefined}>Practice plan</a>
    </nav>
  </>
}

function SessionList({ record, query = '' }) {
  const global = !record
  const patient = record?.patient ?? maya.patient
  const hasRecordings = patient.id === maya.patient.id
  const [live] = useLive(record ? `/sessions?client_id=${record.patient.id}` : '/sessions', null, 3000)
  const [sessionData, setSessionData] = useState(null)
  const [error, setError] = useState(false)
  useEffect(() => {
    if (!hasRecordings) return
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
  }, [hasRecordings])
  const latest = sessionData?.current
  const currentAttempts = latest?.results ?? []
  const returnParams = new URLSearchParams(window.location.search)
  if (global) returnParams.set('from', 'all')
  const search = returnParams.size ? `?${returnParams}` : ''
  const sessions = [
    ...(live ?? []).flatMap(session => {
      const owner = clients.find(client => client.patient.id === session.client_id)?.patient
      return owner ? [{ ...session, owner, href: `${clientPath(owner)}/live/${session.id}${search}`, review: `${session.recordings} recorded` }] : []
    }),
    ...(currentAttempts.length ? [{ id: 'current', title: 'Sunny Reef', completed_at: latest.completed_at, attempts: currentAttempts }] : []),
    ...(sessionData?.history ?? []).map((session, index) => ({ ...session, title: `Session ${index + 1}` })).reverse(),
  ]
  const visible = sessions.filter(session => !global || (session.owner ?? patient).name.toLowerCase().includes(query.trim().toLowerCase()))
  return <>
    {visible.length ? <div className="dash-table-wrap"><table>
      <thead><tr><th scope="col">Session</th>{global && <th scope="col">Client</th>}<th scope="col">Review</th><th scope="col"><span className="dash-sr-only">Open</span></th></tr></thead>
      <tbody>{visible.map(({ id, title, completed_at, attempts, owner = patient, href = `${clientPath(patient)}/sessions/${encodeURIComponent(id)}${search}`, review }) => {
        return <tr key={id}>
          <th scope="row"><a className="caseload-title-link" href={href}>
            <strong className="dash-action-label">{title}</strong>
            {completed_at && <time dateTime={completed_at}>{formatSessionDate(completed_at)}</time>}
          </a></th>
          {global && <td>{owner.name}</td>}
          <td>{review ?? `${attempts.filter(attempt => !attempt.clinician_transcription).length} of ${attempts.length} to review`}</td>
          <td><a className="caseload-record-link" href={href}
            aria-label={`Review ${title} for ${owner.name}`}><span className="dash-action-label">Review</span><span aria-hidden="true">→</span></a></td>
        </tr>
      })}</tbody>
    </table></div> : <p className="caseload-empty" role={error ? 'alert' : 'status'}>
      {error ? 'Could not load sessions.' : !hasRecordings ? 'No recorded sessions.' : sessionData ? 'No sessions found.' : 'Loading sessions…'}
    </p>}
    {!global && <>
      {sessionData?.history.length > 0 && <details className="workspace-record-details">
        <summary>Sound-level trends</summary><ProgressHistory history={sessionData.history} />
      </details>}
      {record.notes?.length > 0 && <details className="workspace-record-details">
        <summary>Clinical notes</summary>
        <div className="dash-clinical-notes">{record.notes.map(note => <article key={note.id}>
          <div><strong>{note.title}</strong><span>{note.author} · <time dateTime={note.createdAt}>{note.date}</time></span></div>
          <p>{note.text}</p>
        </article>)}</div>
      </details>}
    </>}
  </>
}

function Caseload({ sessionsPage }) {
  const [controller] = useLive(sessionsPage ? '/controller' : null)
  const active = controller?.session
  const resumeSearch = new URLSearchParams(window.location.search)
  resumeSearch.set('from', 'all')
  const [query, setQuery] = useState(() => new URLSearchParams(window.location.search).get('q') ?? '')
  const people = clients.filter(({ patient }) => patient.name.toLowerCase().includes(query.trim().toLowerCase()))

  function search(value) {
    setQuery(value)
    const url = new URL(window.location.href)
    if (value) url.searchParams.set('q', value)
    else url.searchParams.delete('q')
    window.history.replaceState(null, '', url)
  }

  return <>
    <div className="workspace-list-heading">
      <h1 id="workspace-list-heading" className="workspace-title">{sessionsPage ? 'All sessions' : 'Caseload'}</h1>
      <div className="workspace-list-actions">
        <label className="caseload-search">
          <img src={searchIcon} alt="" />
          <input type="search" aria-label="Search clients" placeholder="Search clients" value={query}
            onChange={event => search(event.target.value)} />
        </label>
        {sessionsPage && (active
          ? <a className="live-button live-primary" href={`${clientPath({ id: active.client_id })}/live/${active.id}?${resumeSearch}`}>Resume session</a>
          : <a className="live-button live-primary" href={`/slp/sessions/new${window.location.search}`}>New session</a>)}
      </div>
    </div>
    <section className="dash-card caseload-list" aria-labelledby="workspace-list-heading">
      {sessionsPage ? <SessionList query={query} /> : people.length ? <div className="dash-table-wrap"><table>
        <thead><tr><th scope="col">Client</th><th scope="col">Active target</th><th scope="col"><span className="dash-sr-only">Open</span></th></tr></thead>
        <tbody>{people.map(({ patient, goals }) => {
          const href = `${clientPath(patient)}${window.location.search}`
          return <tr key={patient.id}>
            <th scope="row"><div className="caseload-client"><span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
              <a className="caseload-title-link" href={href}><strong className="dash-action-label">{patient.name}</strong><small>Age {patient.age}</small></a>
            </div></th>
            <td><strong>{goals[0]?.sound ?? '—'}</strong><small>{goals[0]?.title}</small></td>
            <td><a className="caseload-record-link" href={href}
              aria-label={`Open ${patient.name}’s record`}><span className="dash-action-label">Open record</span><span aria-hidden="true">→</span></a></td>
          </tr>
        })}</tbody>
      </table></div> : <p className="caseload-empty" role="status">No clients match “{query}”.</p>}
    </section>
  </>
}

export default function ClinicianWorkspace({ samples, sampleError }) {
  const path = window.location.pathname.replace(/\/$/, '')
  const sessionsPage = path === '/slp/sessions'
  const globalSetup = path === '/slp/sessions/new'
  const liveMatch = path.match(/^\/slp\/clients\/([^/]+)\/live(?:\/([a-f0-9-]{36}))?$/)
  const match = path.match(/^\/slp\/clients\/([^/]+)(?:\/practice|\/sessions\/([^/]+))?$/)
  const record = clients.find(({ patient }) => patient.id === (liveMatch ?? match)?.[1])
  const practicePage = Boolean(match && path.endsWith('/practice'))
  const sessionId = match?.[2]
  const hasRecordings = record?.patient.id === maya.patient.id
  const params = new URLSearchParams(window.location.search)
  const fromAll = params.get('from') === 'all'
  const query = params.get('q')
  const search = query ? `?${new URLSearchParams({ q: query })}` : ''

  const clientSetup = Boolean(record && liveMatch && !liveMatch[2])
  const returnHref = `${fromAll || globalSetup ? '/slp/sessions' : record ? clientPath(record.patient) : '/slp'}${search}`
  const sessionParams = new URLSearchParams(search)
  if (fromAll || globalSetup) sessionParams.set('from', 'all')
  const sessionSearch = sessionParams.size ? `?${sessionParams}` : ''
  const sessionHref = (clientId, liveId) => `/slp/clients/${clientId}/live/${liveId}${sessionSearch}`

  return <div className="dashboard workspace-shell">
    <WorkspaceHeader sessionsPage={sessionsPage || globalSetup || Boolean((sessionId || liveMatch) && fromAll)} />
    <main className="dash-content">
        {globalSetup || clientSetup ? <div className="live-workspace">
          <BackLink href={returnHref}>{fromAll || globalSetup ? 'Back to all sessions' : `Back to ${record.patient.name.split(' ')[0]}’s sessions`}</BackLink>
          <SessionSetup key={record?.patient.id ?? 'all'} record={record} records={clients} sessionHref={sessionHref} />
        </div>
        : record && liveMatch ? <LiveSession record={record} sessionId={liveMatch[2]}
          returnHref={returnHref} fromAll={fromAll} />
        : record && sessionId ? <>
          <BackLink href={`${fromAll ? '/slp/sessions' : clientPath(record.patient)}${search}`}>
            {fromAll ? 'Back to all sessions' : `Back to ${record.patient.name.split(' ')[0]}’s sessions`}
          </BackLink>
          {hasRecordings ? <SessionDashboard samples={samples} sampleError={sampleError} record={record} sessionId={sessionId} />
            : <><h1>{record.patient.name}</h1><p>Session unavailable.</p></>}
        </> : record ? <>
          <ClientHeader record={record} practicePage={practicePage} caseloadHref={`/slp${search}`} />
          {practicePage ? <PracticePlan key={record.patient.id} patient={record.patient} goals={record.goals} practice={record.practice} />
            : <>
              <a className="live-button live-primary" href={`${clientPath(record.patient)}/live${search}`}>New session</a>
              <section className="dash-card caseload-list live-session-list" aria-label="Recorded sessions"><SessionList record={record} /></section>
            </>}
        </> : path === '/slp' || sessionsPage ? <Caseload sessionsPage={sessionsPage} />
          : <section className="dash-card caseload-empty"><h1>Page unavailable</h1><BackLink href="/slp">Back to caseload</BackLink></section>}
    </main>
  </div>
}
