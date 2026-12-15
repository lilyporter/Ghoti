import { useEffect, useState } from 'react'
import WordArt from './WordArt'

export default function LiveCapture({ session, draft, controller, connected, busy, pair, command, playback }) {
  const [choice, setChoice] = useState(null)
  const [previewed, setPreviewed] = useState(null)
  const word = session.prompts[session.index].word
  const previewPath = '/api/live/sessions/' + session.id + '/capture/'
  const capture = draft?.revision === session.revision ? draft : null
  const candidates = capture?.candidates ?? []
  const single = candidates.length === 1
  const selected = single ? candidates[0] : candidates.includes(choice) ? choice : null
  const saving = capture?.saving
  const listening = capture?.speaking || capture?.settling
  const previewing = capture?.previewing
  const legacy = session.phase !== 'ready'
  const lastPicture = session.index + 1 === session.prompts.length
  const existing = session.attempts.some(attempt => attempt.index === session.index)
  const status = saving ? 'Saving clip…' : previewing ? 'Listening paused for playback' :
    capture?.speaking ? 'Speech detected' : capture?.settling ? 'Getting clip ready…' :
    connected ? 'Listening' : 'Microphone unavailable'

  useEffect(() => () => playback.stop(previewPath), [previewPath])

  function submit(action, details) {
    playback.stop(previewPath)
    command(action, details)
  }

  function togglePreview(candidate, label, playing) {
    if (playing) {
      playback.stop(previewPath)
      return
    }
    const source = previewPath + candidate + '/audio?revision=' + session.revision + '&play=' + Date.now()
    setPreviewed({ candidate, source })
    playback.toggle(source, label)
  }

  return <section className="dash-card live-panel">
    <div className="live-attempt-heading">
      <h2>Picture {session.index + 1} of {session.prompts.length}</h2>
      <p role="status">{connected ? 'iPad ready' : controller?.paired ? 'Waiting for microphone' : 'Waiting for iPad'}</p>
    </div>
    {!connected && !saving && !legacy && <div className="live-actions">
      <button className="live-button" disabled={busy || !controller} onClick={pair}>
        {controller?.code ? 'New code' : controller?.paired ? 'Pair iPad again' : 'Pair iPad'}
      </button>
      {controller?.code && <strong aria-label="iPad pairing code">{controller.code}</strong>}
    </div>}
    <div className="live-prompt">
      <WordArt word={word} />
      <div><h3>{word}</h3><p role="status">{status}</p></div>
    </div>
    {!!candidates.length && !legacy && <fieldset className="live-capture-clips" disabled={busy || !connected || saving}>
      <legend>{single ? 'Suggested clip' : 'Choose the child’s clip'}</legend>
      {candidates.map((candidate, index) => {
        const playing = previewed?.candidate === candidate && playback.playing === previewed.source
        const label = single ? 'clip' : 'clip ' + (index + 1)
        return <div key={candidate} className="live-capture-option">
          {!single && <label><input type="radio" name={'live-clip-' + session.revision} checked={selected === candidate}
            onChange={() => setChoice(candidate)} />Clip {index + 1}</label>}
          <button className="live-button" disabled={!playing && (previewing || listening)}
            onClick={() => togglePreview(candidate, label, playing)}>
            {playing ? 'Pause ' : 'Play '}{label}
          </button>
        </div>
      })}
    </fieldset>}
    {capture?.error && <p className="dash-load-error" role="alert">{capture.error}</p>}
    {playback.error === 'Could not play clip.' || playback.error?.startsWith('Could not play clip ') ?
      <p className="dash-load-error" role="alert">{playback.error}</p> : null}
    <div className="live-actions">
      {legacy ? <button className="live-button" disabled={busy} onClick={() => submit('discard')}>Reset recording</button> :
        saving ? <button className="live-button" disabled={busy} onClick={() => submit('cancel')}>Cancel save</button> : <>
          <button className="live-button live-primary" disabled={busy || (!existing && (!connected || selected === null || (single && listening)))}
            onClick={() => existing && selected === null ? submit('next') : submit('capture', { candidate: selected, suggested: single })}>
            {lastPicture ? 'Finish and review' : 'Next picture'}
          </button>
          {!candidates.length && !existing && <button className="live-button" disabled={busy || !connected || !capture?.recent || listening || previewing}
            onClick={() => submit('recent')}>Use last few seconds</button>}
          {!!candidates.length && <button className="live-button" disabled={busy || !connected}
            onClick={() => submit('retry')}>Try again</button>}
          {!existing && <button className="live-button" disabled={busy} onClick={() => submit('skip')}>Skip picture</button>}
          <button className="live-button" disabled={busy} onClick={() => submit('finish')}>End session</button>
        </>}
    </div>
  </section>
}
