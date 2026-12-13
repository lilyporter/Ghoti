import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

const rows = [
  { q: ['ʔ', 'e͡ɪ'], w: ['w', 'ʍ'], e: ['e', 'ɛ'], r: ['ɹ', 'ɝ'], t: ['t', 'θ'],
    y: ['j', 'a͡ɪ'], u: ['u', 'ʊ'], i: ['i', 'ɪ'], o: ['o', 'ɔ'], p: ['p', 'o͡ʊ'] },
  { a: ['ɑ', 'æ'], s: ['s', 'ʃ'], d: ['d', 'ð'], f: ['f', 'ɾ'], g: ['ɡ'], h: ['h', 'ɚ'],
    j: ['d͡ʒ'], k: ['k'], l: ['l'] },
  { z: ['z', 'ʒ'], x: ['ə', 'ʌ'], c: ['t͡ʃ'], v: ['v', 'a͡ʊ'], b: ['b'], n: ['n', 'ŋ'], m: ['m', 'ɔ͡ɪ'] },
]
const keymap = Object.assign({}, ...rows)
const segment = String.raw`(?=\p{L})\P{Lm}(?:(?![\u035c\u0361])[\p{M}\p{Lm}])*`
const ipaPhone = new RegExp(`${segment}(?:[\u035c\u0361]${segment})*`, 'gu')
const ipaToken = /^\p{L}[\p{L}\p{M}]{0,23}$/u

function unwrap(text) {
  return text.trim().replace(/^(?:\[(.*)\]|\/(.*)\/)$/s, '$1$2')
}

function formatTranscription(phones) {
  const compact = phones.join('')
  const segments = compact.match(ipaPhone) ?? []
  return segments.length === phones.length && segments.every((phone, index) => phone === phones[index])
    ? compact : phones.join(' ')
}

export default function TranscriptionEditor({ sample, result, patientName, sessionLabel, play, playing, playError, onSave, onClose }) {
  const dialog = useRef(null)
  const entry = useRef(null)
  const [shiftHeld, setShiftHeld] = useState(false)
  const [shiftOnce, setShiftOnce] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [restorePending, setRestorePending] = useState(false)
  const model = result.recognition.recognized_phones
  const original = result.clinician_transcription?.phones ?? model
  const shifted = shiftHeld || shiftOnce

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    entry.current.focus()
    return () => element.close()
  }, [])

  function transcriptionChanged() {
    setError('')
    setRestorePending(false)
  }

  function replaceSelection(text) {
    const input = entry.current
    input.focus()
    // Use the browser's edit history for virtual and mapped keys.
    if (!document.execCommand(text ? 'insertText' : 'delete', false, text)) {
      input.setRangeText(text, input.selectionStart, input.selectionEnd, 'end')
    }
    transcriptionChanged()
  }

  function previewRestore() {
    entry.current.select()
    replaceSelection(formatTranscription(model))
    setShiftOnce(false)
    setRestorePending(true)
  }

  function erase(backward) {
    const input = entry.current
    const { value, selectionStart: start, selectionEnd: end } = input
    if (start === end) {
      if (backward ? start === 0 : end === value.length) return
      const unit = Array.from(value.matchAll(ipaPhone)).find(phone =>
        backward ? phone.index + phone[0].length === start : phone.index === end,
      )
      const adjacent = backward ? Array.from(value.slice(0, start)).at(-1) : Array.from(value.slice(end))[0]
      const length = unit?.[0].length ?? adjacent.length
      input.setSelectionRange(backward ? start - length : start, backward ? end : end + length)
    }
    replaceSelection('')
  }

  function typeKey(letter, useShift) {
    const [base, alternative] = keymap[letter]
    replaceSelection(useShift && alternative ? alternative : base)
    setShiftOnce(false)
  }

  function handleInputKey(event) {
    if (event.nativeEvent.isComposing || event.ctrlKey || event.altKey || event.metaKey) return
    if (event.key === 'Enter') {
      event.preventDefault()
      entry.current.form.requestSubmit()
      return
    }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      erase(event.key === 'Backspace')
      return
    }
    const letter = event.key.toLowerCase()
    if (Object.hasOwn(keymap, letter)) {
      event.preventDefault()
      typeKey(letter, event.shiftKey || shiftOnce)
    }
  }

  async function save(event) {
    event.preventDefault()
    let phones = null
    if (!restorePending) {
      const chunks = unwrap(entry.current.value).match(/\S+/g) ?? []
      phones = chunks.flatMap(chunk => original.includes(chunk) || model.includes(chunk) ? [chunk] : chunk.match(ipaPhone) ?? [])
      if (phones.join('') !== chunks.join('') || phones.some(phone => !ipaToken.test(phone))) {
        setError('Check the IPA symbols in the transcription.')
        entry.current.focus()
        return
      }
    }
    setSaving(true)
    setError('')
    try {
      await onSave(phones)
      onClose()
    } catch (error) {
      setError(error.message)
      setSaving(false)
    }
  }

  return createPortal(<dialog className="ipa-editor" ref={dialog} aria-labelledby="ipa-editor-title"
    onKeyDown={event => { if (event.key === 'Shift') setShiftHeld(true) }}
    onKeyUp={event => { if (event.key === 'Shift') setShiftHeld(false) }}
    onBlur={() => setShiftHeld(false)}
    onCancel={event => { event.preventDefault(); if (!saving) onClose() }}>
    <form onSubmit={save}>
      <header className="ipa-editor-header">
        <div><h2 id="ipa-editor-title">Edit transcription <span>· {sample.target_word}</span></h2>
          <p className="workspace-editor-context">{patientName} · {sessionLabel}</p></div>
        <button type="button" className="ipa-play" data-playing={Boolean(playing)} onClick={play}>
          {playing ? <span className="dash-pause-icon" aria-hidden="true" />
            : <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 9 6-9 6Z"/></svg>}
          {playing ? 'Pause recording' : 'Play recording'}
        </button>
      </header>
      <dl className="ipa-reference">
        <div><dt>Target</dt><dd>/{result.analysis.expected_phones.join('')}/</dd></div>
        <div><dt>Model output</dt><dd>{model.length ? `[${model.join('')}]` : '—'}</dd></div>
      </dl>
      {playError && <p className="ipa-error" role="alert">{playError}</p>}
      <div className="ipa-entry-row">
        <label className="ipa-entry" htmlFor="ipa-transcription">Clinician transcription</label>
        {result.clinician_transcription && <button type="button" className="dash-text-button"
          onClick={previewRestore} disabled={saving}>Restore model output</button>}
      </div>
      <input id="ipa-transcription" className="ipa-transcription" ref={entry} defaultValue={formatTranscription(original)}
        onKeyDown={handleInputKey} onChange={transcriptionChanged} disabled={saving}
        onPaste={event => {
          event.preventDefault()
          replaceSelection(unwrap(event.clipboardData.getData('text')))
        }}
        spellCheck={false} autoComplete="off" autoCapitalize="off" inputMode="none"
        aria-describedby="ipa-hint" />
      {error && <p className="ipa-error" role="alert">{error}</p>}
      <div className="ipa-keyboard-top">
        <h3>IPA keyboard</h3>
        <p id="ipa-hint">Hold <strong>Shift</strong> or click <strong>⇧ Shift</strong> to type the small symbols.</p>
      </div>
      <fieldset className="ipa-keyboard" aria-label="IPA keyboard" disabled={saving}>
        <div className="ipa-keyboard-body" onMouseDown={event => event.preventDefault()}>
          {rows.map((row, index) => <div className="ipa-key-row" key={index}>
            {index === 2 && <button type="button" className="ipa-key ipa-modifier ipa-shift"
              aria-label="Shift for more IPA symbols" aria-pressed={shifted}
              onClick={() => setShiftOnce(!shiftOnce)}>⇧ Shift</button>}
            {Object.entries(row).map(([letter, [base, alternative]]) => {
              const phone = shifted && alternative ? alternative : base
              return <button type="button" className="ipa-key" key={letter}
                aria-label={`${letter.toUpperCase()}, ${phone}`}
                aria-description={alternative && !shifted ? `Shift types ${alternative}` : undefined}
                onClick={() => typeKey(letter, shifted)}>
                <kbd>{letter.toUpperCase()}</kbd><span>{phone}</span>
                {alternative && !shifted && <span className="ipa-key-alternate" aria-hidden="true">{alternative}</span>}
              </button>
            })}
            {index === 0 && <button type="button" className="ipa-key ipa-modifier ipa-backspace"
              aria-label="Backspace" onClick={() => erase(true)}>⌫</button>}
          </div>)}
          <div className="ipa-key-row ipa-space-row">
            <button type="button" className="ipa-key ipa-modifier ipa-space"
              onClick={() => replaceSelection(' ')}>Space</button>
          </div>
        </div>
      </fieldset>
      <footer className="ipa-editor-footer">
        <button type="button" className="ipa-cancel" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="ipa-save" disabled={saving}>
          {saving ? 'Saving…' : restorePending ? 'Save and restore' : 'Save transcription'}
        </button>
      </footer>
    </form>
  </dialog>, document.body)
}
