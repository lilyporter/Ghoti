import React, { useState } from 'react'
import './practice-plan.css'
import calendarIcon from './assets/practice-plan-calendar.svg'
import languageIcon from './assets/practice-plan-language.svg'
import pencilIcon from './assets/practice-plan-pencil.svg'
import saveIcon from './assets/practice-plan-save.svg'
import selectedIcon from './assets/practice-plan-selected.svg'
import sunArt from './assets/practice-plan-sun.svg'

const pacingOptions = {
  together: 'Advance together',
  pause: 'Pause between words',
}
const repetitionOptions = ['1', '2', '3']

function readPlan(storageKey, goals) {
  let stored
  try {
    stored = JSON.parse(localStorage.getItem(storageKey))
  } catch {
    stored = null
  }
  return {
    goalId: goals.find(goal => goal.id === stored?.goalId)?.id ?? goals[0]?.id ?? '',
    pacing: Object.hasOwn(pacingOptions, stored?.pacing) ? stored.pacing : 'together',
    repetitions: repetitionOptions.includes(stored?.repetitions) ? stored.repetitions : '2',
    notes: typeof stored?.notes === 'string' ? stored.notes : '',
  }
}

export default function PracticePlan({ patient, goals, practice }) {
  const storageKey = `pronouncedfish:practice-plan:${patient.id}`
  const [saved, setSaved] = useState(() => readPlan(storageKey, goals))
  const [draft, setDraft] = useState(saved)
  const [status, setStatus] = useState('')
  const [error, setError] = useState(false)
  const changed = Object.keys(saved).some(field => saved[field] !== draft[field])
  const sounds = [...new Set(goals.map(goal => goal.sound))]
  const currentGoal = goals.find(goal => goal.id === draft.goalId)
  const targetGoals = goals.filter(goal => goal.sound === currentGoal?.sound)

  function update(field, value) {
    setDraft(current => ({ ...current, [field]: value }))
    setStatus('')
    setError(false)
  }

  function save(event) {
    event.preventDefault()
    try {
      localStorage.setItem(storageKey, JSON.stringify(draft))
      setSaved(draft)
      setStatus('Practice plan saved')
      setError(false)
    } catch {
      setError(true)
    }
  }

  function discard() {
    setDraft(saved)
    setStatus('')
    setError(false)
  }

  return <section className="practice-plan" aria-labelledby="practice-plan-title">
    <div className="practice-plan-identity">
      <span className="dash-avatar" aria-hidden="true">{patient.initials}</span>
      <div><strong>{patient.name}</strong><p>Age {patient.age} · {patient.language}</p></div>
      {changed && <span className="practice-plan-dirty" role="status"><img src={pencilIcon} alt=""/>Unsaved changes</span>}
    </div>
    <h1 id="practice-plan-title">Adjust practice plan</h1>
    <form onSubmit={save}>
      <div className="practice-plan-grid">
        <div className="practice-plan-settings">
          <section className="dash-card practice-plan-card" aria-labelledby="practice-target-title">
            <h2 id="practice-target-title">Target &amp; practice</h2>
            <fieldset className="practice-plan-targets">
              <legend>Target sound</legend>
              <div className="practice-plan-options">
                {sounds.map(sound => <label key={sound}>
                  <input type="radio" name="practice-sound" value={sound} checked={currentGoal?.sound === sound}
                    onChange={() => update('goalId', goals.find(goal => goal.sound === sound).id)}/>
                  <span>{currentGoal?.sound === sound && <img src={selectedIcon} alt=""/>}{sound}</span>
                </label>)}
              </div>
            </fieldset>
            <div className="practice-plan-fields">
              <label>Practice goal<select value={draft.goalId} onChange={event => update('goalId', event.target.value)} disabled={!targetGoals.length}>
                {targetGoals.map(goal => <option value={goal.id} key={goal.id}>{goal.title}</option>)}
              </select></label>
              <div className="practice-plan-field">
                <span>Session display</span>
                <span className="practice-plan-fixed"><img src={selectedIcon} alt=""/>Picture only</span>
              </div>
              <label>Pacing<select value={draft.pacing} onChange={event => update('pacing', event.target.value)}>
                {Object.entries(pacingOptions).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
              </select></label>
              <label>Repetition<select value={draft.repetitions} onChange={event => update('repetitions', event.target.value)}>
                {repetitionOptions.map(value => <option key={value} value={value}>{value} {value === '1' ? 'try' : 'tries'} per word</option>)}
              </select></label>
            </div>
          </section>
          <section className="dash-card practice-plan-card" aria-labelledby="practice-notes-title">
            <h2 id="practice-notes-title">Clinical notes</h2>
            <p className="practice-plan-language"><img src={languageIcon} alt=""/>{patient.language}</p>
            <textarea aria-labelledby="practice-notes-title" value={draft.notes} rows="3" onChange={event => update('notes', event.target.value)} />
          </section>
        </div>
        <aside className="dash-card practice-plan-card practice-plan-preview" aria-labelledby="practice-preview-title">
          <h2 id="practice-preview-title">Practice activity</h2>
          <div className="practice-plan-activity">
            <img src={sunArt} alt=""/>
            <div><strong>Sunny Reef</strong><p>{practice.words.length} practice words</p></div>
          </div>
          <h3>Word set preview</h3>
          <ul className="practice-plan-words">{practice.words.map(word => <li key={word}>{word}</li>)}</ul>
        </aside>
      </div>
      <footer className="dash-card practice-plan-footer">
        <div className="practice-plan-feedback">
          {error ? <p role="alert">Could not save the practice plan.</p> :
            <p role="status">{status && <><img src={calendarIcon} alt=""/>{status}</>}</p>}
        </div>
        <div className="practice-plan-actions">
          <button type="button" onClick={discard} disabled={!changed}>Discard changes</button>
          <button type="submit" disabled={!changed}><img src={saveIcon} alt=""/>Save plan</button>
        </div>
      </footer>
    </form>
  </section>
}
