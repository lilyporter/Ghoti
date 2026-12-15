import { useState } from 'react'
import { liveRequest, useLive } from './live-api'
import './session-setup.css'

const pairingAddress = import.meta.env.VITE_PRONOUNCEDFISH_TABLET_URL

export default function SessionSetup({ record, records, sessionHref }) {
  const [controller, connection] = useLive('/controller')
  const [clientId, setClientId] = useState(record?.patient.id ?? '')
  const [title, setTitle] = useState('Sunny Reef')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const active = controller?.session
  const activeClient = records.find(({ patient }) => patient.id === active?.client_id)?.patient
  const ready = Boolean(controller?.ready && !connection)
  const paired = controller?.paired
  const code = controller?.code

  async function pair() {
    setError('')
    setBusy('pair')
    try {
      await liveRequest('/pairing', { method: 'POST' })
    } catch (reason) {
      setError(reason.message)
    } finally {
      setBusy('')
    }
  }

  async function start(event) {
    event.preventDefault()
    if (busy || !ready || active || !clientId || !title.trim()) return
    setError('')
    setBusy('start')
    try {
      const session = await liveRequest('/sessions', { method: 'POST', body: { client_id: clientId, title: title.trim(), require_ready: true } })
      window.location.assign(sessionHref(session.client_id, session.id))
    } catch (reason) {
      setError(reason.message)
      setBusy('')
    }
  }

  if (active) return <>
    <h1 className="workspace-title">Session in progress</h1>
    <section className="dash-card session-setup-resume" aria-label="Active session">
      <div>
        <h2>{active.title ?? 'Sunny Reef'}</h2>
        {activeClient && <p>{activeClient.name}</p>}
      </div>
      <a className="live-button live-primary" href={sessionHref(active.client_id, active.id)}>Resume session</a>
    </section>
  </>

  return <>
    <h1 className="workspace-title">New session</h1>
    <form className="dash-card session-setup" onSubmit={start}>
      <div className="session-setup-fields">
        <section aria-labelledby="session-setup-details">
          <h2 id="session-setup-details">Session details</h2>
          {record ? <div className="session-setup-field"><span>Client</span>
            <div className="session-setup-client">
              <span className="dash-avatar small" aria-hidden="true">{record.patient.initials}</span>
              <strong>{record.patient.name}</strong>
            </div>
          </div> : <label className="session-setup-field">Client
            <select value={clientId} onChange={event => setClientId(event.target.value)} required>
              <option value="">Choose a client</option>
              {records.map(({ patient }) => <option key={patient.id} value={patient.id}>{patient.name}</option>)}
            </select>
          </label>}
          <label className="session-setup-field">Session name
            <input value={title} onChange={event => setTitle(event.target.value)} maxLength={80} required />
          </label>
        </section>
        <section aria-labelledby="session-setup-ipad">
          <h2 id="session-setup-ipad">iPad</h2>
          <p role="status" className="session-setup-status" data-ready={ready}>
            {ready ? 'Microphone ready' : connection ? 'Connection unavailable' : !controller ? 'Checking connection…'
              : paired ? 'Waiting for microphone' : code ? 'Waiting for pairing' : 'Not paired'}
          </p>
          {code && !connection && <div className="session-setup-code">
            <span>Pairing code</span>
            <strong>{code}</strong>
          </div>}
          {controller && !ready && !connection && <>
            <p className="session-setup-instruction">
              {paired ? 'On the iPad, select Enable microphone.' : code ? 'Open the pairing page on the iPad and enter this code.'
                : 'Open the PronouncedFish pairing page on the iPad, then get a code.'}
            </p>
            {!paired && pairingAddress && <p className="session-setup-address">{pairingAddress}</p>}
            <button type="button" className="live-button" onClick={pair} disabled={Boolean(busy)}>
              {busy === 'pair' ? 'Getting a code…' : paired ? 'Pair another iPad' : code ? 'Get a new code' : 'Get pairing code'}
            </button>
          </>}
        </section>
      </div>
      {(error || connection) && <p className="dash-load-error session-setup-error" role="alert">{error || connection.message}</p>}
      <footer className="session-setup-footer">
        <button className="live-button live-primary" disabled={Boolean(busy) || !ready || !clientId || !title.trim()}>
          {busy === 'start' ? 'Starting session…' : 'Start session'}
        </button>
      </footer>
    </form>
  </>
}
