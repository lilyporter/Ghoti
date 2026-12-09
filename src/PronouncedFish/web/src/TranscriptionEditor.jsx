import React, { useEffect, useRef, useState } from 'react'

const shortcuts = {
  p: 'p', b: 'b', t: 't', d: 'd', k: 'k', g: 'ɡ',
  f: 'f', v: 'v', s: 's', z: 'z', h: 'h', j: 'd͡ʒ', m: 'm', n: 'n',
  l: 'l', r: 'ɹ', y: 'j', w: 'w', q: 'ʔ', e: 'e', o: 'o',
  th: 'θ', dh: 'ð', sh: 'ʃ', zh: 'ʒ', ch: 't͡ʃ', ng: 'ŋ', wh: 'ʍ', tt: 'ɾ',
  ee: 'i', ih: 'ɪ', eh: 'ɛ', ae: 'æ', ah: 'ʌ', uh: 'ə', aa: 'ɑ', aw: 'ɔ',
  uu: 'ʊ', oo: 'u', er: 'ɝ', ur: 'ɚ', ey: 'e͡ɪ', ay: 'a͡ɪ', oy: 'ɔ͡ɪ',
  ow: 'a͡ʊ', oh: 'o͡ʊ',
}
const qwertyRows = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'].map(row =>
  Array.from(row, letter => ({
    letter,
    options: Object.entries(shortcuts).filter(([shortcut]) => shortcut.startsWith(letter)),
  })),
)
const ipaPhone = /^\p{L}[\p{L}\p{M}]{0,23}$/u

export default function TranscriptionEditor({ sample, result, play, playError, onSave, onClose }) {
  const dialog = useRef(null)
  const entry = useRef(null)
  const [phones, setPhones] = useState(result.clinician_transcription?.phones ?? result.recognition.recognized_phones)
  const [selection, setSelection] = useState(null)
  const [input, setInput] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const model = result.recognition.recognized_phones

  useEffect(() => {
    const element = dialog.current
    element.showModal()
    entry.current.focus()
    return () => element.close()
  }, [])

  function choose(index, replace) {
    setSelection({ index, replace })
    entry.current.focus()
  }

  function insert(tokens) {
    const index = selection?.index ?? phones.length
    const end = index + (selection?.replace ? 1 : 0)
    setPhones([...phones.slice(0, index), ...tokens, ...phones.slice(end)])
    setSelection(null)
    setError('')
    setInput('')
    entry.current.focus()
  }

  function remove() {
    setPhones(phones.filter((_, index) => index !== selection.index))
    setSelection(null)
    entry.current.focus()
  }

  function commitInput(event) {
    if (event.nativeEvent.isComposing || ![' ', 'Enter'].includes(event.key)) return
    event.preventDefault()
    if (!input) return
    const phone = Object.hasOwn(shortcuts, input.toLowerCase()) ? shortcuts[input.toLowerCase()] : null
    if (phone) insert([phone])
    else setError('Choose a shortcut from the IPA keyboard.')
  }

  function paste(event) {
    event.preventDefault()
    const tokens = event.clipboardData.getData('text').trim().replace(/^(?:\[(.*)\]|\/(.*)\/)$/s, '$1$2').trim().split(/\s+/)
    if (tokens.every(phone => ipaPhone.test(phone))) insert(tokens)
    else setError('Paste space-separated IPA phones.')
  }

  async function save(event) {
    event.preventDefault()
    if (input) {
      setError('Press Space or Enter to add the shortcut before saving.')
      entry.current.focus()
      return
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

  return <dialog className="ipa-editor" ref={dialog} aria-labelledby="ipa-editor-title" onCancel={event => {
    event.preventDefault()
    if (!saving) onClose()
  }}>
    <form onSubmit={save}>
      <header className="ipa-editor-header">
        <div>
          <h2 id="ipa-editor-title">Edit transcription · {sample.target_word}</h2>
          <p>Target <span>/{result.analysis.expected_phones.join(' ')}/</span> · Model <span>{model.length ? `[${model.join(' ')}]` : '—'}</span></p>
        </div>
        <button type="button" className="dash-text-button" onClick={play}>Play recording</button>
      </header>
      {playError && <p className="ipa-error" role="alert">{playError}</p>}
      <fieldset disabled={saving}>
        <legend>Clinician transcription</legend>
        <div className="ipa-phones">
          {phones.map((phone, index) => <button type="button" key={index} className="ipa-phone"
            aria-label={`Phone ${index + 1}, ${phone}`} aria-pressed={selection?.index === index}
            onClick={() => choose(index, true)}>{phone}</button>)}
        </div>
        <div className="ipa-actions">
          {selection?.replace && <>
            <button type="button" className="dash-text-button" onClick={() => choose(selection.index, false)}>Insert before</button>
            <button type="button" className="dash-text-button" onClick={remove}>Delete phone</button>
          </>}
          {selection && <button type="button" className="dash-text-button" onClick={() => {
            setSelection(null)
            entry.current.focus()
          }}>Append instead</button>}
        </div>
        <label className="ipa-entry">
          {selection ? `${selection.replace ? 'Replace' : 'Insert before'} [${phones[selection.index]}]` : 'Add a phone'}
          <input ref={entry} value={input} onChange={event => setInput(event.target.value)} onKeyDown={commitInput}
            onPaste={paste} spellCheck={false} autoComplete="off" autoCapitalize="off" aria-describedby="ipa-hint" />
        </label>
        <p className="ipa-hint" id="ipa-hint">Type a shortcut and press Space or Enter, click a symbol, or paste space-separated IPA.</p>
        <div className="ipa-keyboard" role="group" aria-label="QWERTY IPA shortcuts">
          {qwertyRows.map(row => <div className="ipa-key-row" key={row[0].letter}>
            {row.map(({ letter, options }) => <div className="ipa-key" key={letter}
              data-active={input.toLowerCase().startsWith(letter)} data-dense={options.length > 3}>
              <kbd className="ipa-key-letter">{letter.toUpperCase()}</kbd>
              {options.map(([shortcut, phone]) => <button type="button" key={shortcut} onClick={() => insert([phone])}>
                <span>{phone}</span><kbd>{shortcut}</kbd>
              </button>)}
            </div>)}
          </div>)}
        </div>
      </fieldset>
      {error && <p className="ipa-error" role="alert">{error}</p>}
      <footer className="ipa-editor-footer">
        <button type="button" className="dash-text-button" onClick={onClose} disabled={saving}>Cancel</button>
        <button type="submit" className="ipa-save" disabled={saving}>{saving ? 'Saving…' : 'Save transcription'}</button>
      </footer>
    </form>
  </dialog>
}
