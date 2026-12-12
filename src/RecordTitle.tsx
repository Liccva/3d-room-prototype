import { useState } from 'react'
import type { FormEvent } from 'react'
import { Check, CircleAlert, LoaderCircle, Pencil, Trash2, X } from 'lucide-react'
import { request } from './api'
import { DeleteConfirmation } from './DeleteConfirmation'

interface RecordTitleProps<T> {
  name: string
  fieldLabel: string
  editLabel: string
  endpoint: string
  onSaved: (item: T) => void
  deletion: { label: string; message: string; onDeleted: () => void }
}

export function RecordTitle<T>({ name, fieldLabel, editLabel, endpoint, onSaved, deletion }: RecordTitleProps<T>) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(name)
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  function close() {
    setEditing(false)
    setConfirming(false)
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || confirming || deleting || !value.trim()) return
    const updated = value.trim()
    if (updated === name) {
      close()
      return
    }
    setSaving(true)
    setError('')
    try {
      const item = await request<T>(endpoint, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: updated }),
      })
      onSaved(item)
      close()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить название.')
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    if (deleting || saving) return
    setDeleting(true)
    setError('')
    try {
      await request<void>(endpoint, { method: 'DELETE' })
      deletion.onDeleted()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось удалить запись.')
    } finally {
      setDeleting(false)
    }
  }

  if (!editing) {
    return <div className="record-title">
      <h1>{name}</h1>
      <div className="record-title-actions">
        <button type="button" className="button button-outline icon-button" title={editLabel} aria-label={editLabel}
          onClick={() => { setValue(name); setEditing(true) }}><Pencil size={18} /></button>
        <button type="button" className="button button-quiet icon-button flow-delete" aria-label={deletion.label}
          title={deletion.label} onClick={() => { setConfirming(true); setError('') }}><Trash2 size={17} /></button>
      </div>
      {confirming && <DeleteConfirmation message={deletion.message} error={error} busy={deleting}
        onCancel={() => { setConfirming(false); setError('') }} onConfirm={() => void remove()} />}
    </div>
  }
  return <form className="record-title record-title-editing" onSubmit={(event) => void submit(event)}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && !saving && !deleting) {
        event.preventDefault()
        close()
      }
    }}>
    <input className="record-name-input" aria-label={fieldLabel} autoFocus maxLength={120} required value={value}
      disabled={saving || confirming || deleting} onFocus={(event) => event.target.select()} onChange={(event) => {
        setValue(event.target.value)
        setError('')
      }} />
    <div className="record-title-actions">
      <button type="submit" className="button button-primary icon-button" aria-label="Сохранить название"
        title="Сохранить название" disabled={saving || confirming || deleting || !value.trim()}>
        {saving ? <LoaderCircle size={18} className="spinner" /> : <Check size={18} />}
      </button>
      <button type="button" className="button button-outline icon-button" aria-label="Отменить переименование"
        title="Отменить переименование" disabled={saving || deleting} onClick={close}><X size={18} /></button>
    </div>
    {error && <div className="record-title-error" role="alert"><CircleAlert size={16} /> {error}</div>}
  </form>
}
