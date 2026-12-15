import React, { useLayoutEffect, useRef, useState } from 'react'
import dashboardPlay from './assets/dashboard-play.svg'

export function formatSessionDate(value) {
  return new Date(value).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}

export function ReviewHeading({ patient, label, completedAt, reviewed, total }) {
  return <div className="dash-profile workspace-review-heading">
    <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
    <div><h1>{patient.name}</h1><p>{label}{completedAt && <> · <time dateTime={completedAt}>{formatSessionDate(completedAt)}</time></>}</p></div>
    {total > 0 && <span className="workspace-review-count" role="status">{reviewed} of {total} reviewed</span>}
  </div>
}

function describeDifference(row) {
  if (row.kind === 'substitution') return `Substituted [${row.recognized_phone}] for /${row.expected_phone}/`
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
        {row && row.kind !== 'match' ? <mark data-difference={row.kind} title={describeDifference(row)}>{phone}</mark> : phone}
      </React.Fragment>
    })}
    {target ? '/' : ']'}
  </span>
}

function AttemptDetail({ id, visible, hidden, children }) {
  const content = useRef(null)
  const [height, setHeight] = useState(0)
  useLayoutEffect(() => {
    const element = content.current
    const measure = () => setHeight(element.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  return <tr id={id} className="dash-attempt-detail" data-open={visible} aria-hidden={!visible} hidden={hidden}>
    <td colSpan="4"><div className="dash-attempt-collapse" style={{ height: visible ? height : 0 }} inert={!visible}>
      <div className="dash-attempt-detail-content" ref={content}>{children}</div>
    </div></td>
  </tr>
}

export function AttemptRow({ word, expected, result, pendingLabel, onPlay, playing, onEdit, actions, details, detailsId, detailsVisible, metadata, error, hidden = false }) {
  const correction = result?.clinician_transcription
  const analysis = correction?.analysis ?? result?.analysis
  const alignment = analysis?.alignment ?? []
  const differences = alignment.filter(row => row.kind !== 'match')
  return <>
    <tr hidden={hidden}>
      <td><strong>{word}</strong>{metadata && <small>{metadata}</small>}</td>
      <td><PhoneSequence target phones={analysis?.selected_expected_phones ?? analysis?.expected_phones ?? expected}
        alignment={alignment.filter(row => row.expected_phone != null)} /></td>
      <td>
        {result ? <PhoneSequence phones={correction?.phones ?? result.recognition.recognized_phones}
          alignment={alignment.filter(row => row.recognized_phone != null)} /> : pendingLabel}
        {differences.length > 0 && <span className="dash-result-details">{differences.map((row, index) =>
          <span key={index}>{describeDifference(row)}.{' '}</span>)}</span>}
        {error && <p className="dash-load-error" role="alert">{error}</p>}
      </td>
      <td><div className="dash-attempt-actions">
        <button className="dash-play" data-playing={Boolean(playing)} onClick={onPlay} aria-label={`${playing ? 'Pause' : 'Play'} ${word} recording`}>
          {playing ? <span className="dash-pause-icon" aria-hidden="true" /> : <img src={dashboardPlay} alt="" />}
        </button>
        {onEdit && <button className="dash-text-button" onClick={onEdit} aria-label={`Edit transcription for ${word}`}>Edit</button>}
        {actions}
      </div></td>
    </tr>
    {details && <AttemptDetail id={detailsId} visible={detailsVisible && !hidden} hidden={hidden}>{details}</AttemptDetail>}
  </>
}

export function AttemptsTable({ rows, renderRow, error, empty = 'No attempts in this session.' }) {
  const [pendingOnly, setPendingOnly] = useState(() => new URLSearchParams(window.location.search).get('review') === 'pending')
  const pending = rows.filter(row => !row.reviewed)
  const visible = pendingOnly ? pending : rows
  return <section id="attempts" className="dash-card dash-attempts" aria-labelledby="attempts-heading">
    <div className="dash-attempts-header">
      <h2 id="attempts-heading">Attempts</h2>
      {rows.length > 0 && <div className="dash-attempt-filters" role="group" aria-label="Filter attempts">
        <button type="button" aria-pressed={!pendingOnly} onClick={() => setPendingOnly(false)}>All attempts</button>
        <button type="button" aria-pressed={pendingOnly} onClick={() => setPendingOnly(true)}>To review ({pending.length})</button>
      </div>}
    </div>
    {error && <p className="dash-load-error" role="alert">{error}</p>}
    {rows.length ? <div className="dash-table-wrap"><table className="dash-results">
      <thead><tr><th scope="col">Word</th><th scope="col">Target</th><th scope="col">Transcription</th><th scope="col">Actions</th></tr></thead>
      <tbody>{visible.length ? visible.map(renderRow) : <tr><td colSpan="4">No pending attempts.</td></tr>}</tbody>
    </table></div> : <p className="caseload-empty">{empty}</p>}
  </section>
}
