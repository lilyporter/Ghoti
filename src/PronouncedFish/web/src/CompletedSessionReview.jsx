import { useRef, useState } from 'react'
import './session-review.css'

export function hasNoTranscription(attempt) {
  return Boolean(attempt.result && !attempt.clinician_transcription
    && (attempt.result.recognition.status === 'unassessable' || !attempt.result.recognition.recognized_phones.length))
}

function isReviewItem(attempt) {
  return attempt.capture_source === 'manual' || Boolean(attempt.analysis_error) || hasNoTranscription(attempt)
}

export default function CompletedSessionReview({ session, rows, playback, renderRecording }) {
  const reviewFilter = useRef(null)
  const attemptsByPicture = new Map()
  for (const attempt of rows) {
    const attempts = attemptsByPicture.get(attempt.index) ?? []
    attempts.push(attempt)
    attemptsByPicture.set(attempt.index, attempts)
  }
  const skipped = new Set(session.skipped_indices)
  const pictures = session.prompts.map((prompt, index) => ({
    ...prompt, index, attempts: attemptsByPicture.get(index) ?? [], skipped: skipped.has(index) && !attemptsByPicture.has(index),
  }))
  const reviewCount = pictures.filter(picture => picture.skipped || picture.attempts.some(isReviewItem)).length

  const [reviewOnly, setReviewOnly] = useState(() => reviewCount > 0
    && new URLSearchParams(window.location.search).get('review') === 'pending')

  function focusReviewFilter() {
    reviewFilter.current?.focus({ preventScroll: true })
  }

  function showReviewItems() {
    const source = playback.readPosition()?.source
    if (source && rows.some(attempt => !isReviewItem(attempt)
      && source.startsWith(`/api/live/sessions/${session.id}/attempts/${attempt.id}/audio?`))) playback.stop(source)
    setReviewOnly(true)
  }

  return <section id="attempts" className="dash-card dash-attempts session-review" aria-labelledby="attempts-heading">
    <div className="dash-attempts-header">
      <div className="session-review-summary">
        <h2 id="attempts-heading">Pictures</h2>
        <p>{attemptsByPicture.size} of {pictures.length} pictures recorded</p>
      </div>
      <div className="dash-attempt-filters" role="group" aria-label="Filter pictures">
        <button type="button" aria-pressed={!reviewOnly} onClick={() => setReviewOnly(false)}>All pictures</button>
        <button type="button" aria-pressed={reviewOnly} ref={reviewFilter} onClick={showReviewItems}>Review items ({reviewCount})</button>
      </div>
    </div>
    {playback.error && <p className="dash-load-error" role="alert">{playback.error}</p>}
    <div className="dash-table-wrap"><table className="dash-results">
      <thead><tr><th scope="col">Word</th><th scope="col">Target</th><th scope="col">Transcription</th><th scope="col">Actions</th></tr></thead>
      <tbody>
        {pictures.map(picture => picture.attempts.length
          ? picture.attempts.map(attempt => renderRecording(attempt, reviewOnly && !isReviewItem(attempt),
            reviewOnly && attempt.capture_source !== 'manual' ? focusReviewFilter : undefined))
          : <tr key={`picture-${picture.index}`} hidden={reviewOnly && !picture.skipped}>
            <td><strong>{picture.word}</strong></td>
            <td><span className="dash-phone">/{picture.target.join(' ')}/</span></td>
            <td className="session-review-unrecorded">{picture.skipped ? 'Skipped' : 'No recording'}</td>
            <td />
          </tr>)}
        {reviewOnly && reviewCount === 0 && <tr><td colSpan="4">No review items.</td></tr>}
      </tbody>
    </table></div>
  </section>
}
