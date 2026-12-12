import { useState } from 'react'
import type { FormEvent } from 'react'
import { CircleAlert } from 'lucide-react'
import { request } from './api'
import { nodeNotation } from './types'
import type { FlowNode, NodeType } from './types'

export function EntityEditor({ entity, endpoint, onSave, onCancel }: {
  entity?: FlowNode
  endpoint: string
  onSave: (node: FlowNode) => void
  onCancel: () => void
}) {
  const [title, setTitle] = useState(entity?.title ?? '')
  const [kind, setKind] = useState<NodeType>(entity?.node_type === 'room' ? 'external' : entity?.node_type ?? 'external')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !title.trim()) return
    setBusy(true)
    setError('')
    try {
      const saved = await request<FlowNode>(entity ? `${endpoint}/${entity.id}` : endpoint, {
        method: entity ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: title.trim(), node_type: kind }),
      })
      onSave(saved)
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Не удалось сохранить сущность.')
    } finally {
      setBusy(false)
    }
  }

  return <form className="flow-detail flow-form" onSubmit={(event) => void save(event)}>
    <h3>{entity ? 'Редактировать сущность' : 'Новая сущность'}</h3>
    <fieldset disabled={busy}>
      <label>Название сущности<input required autoFocus maxLength={120} value={title}
        onChange={(event) => { setTitle(event.target.value); setError('') }} /></label>
      <div className="flow-field">
        <label htmlFor="entity-kind">Тип сущности</label>
        <select id="entity-kind" value={kind} onChange={(event) => setKind(event.target.value as NodeType)}>
          {Object.entries(nodeNotation).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
        </select>
      </div>
    </fieldset>
    {error && <div className="error-message" role="alert"><CircleAlert size={16} /> {error}</div>}
    <div className="form-actions">
      <button type="button" className="button button-outline" disabled={busy} onClick={onCancel}>Отмена</button>
      <button type="submit" className="button button-primary" disabled={busy || !title.trim()}>
        {busy ? 'Сохранение…' : 'Сохранить сущность'}
      </button>
    </div>
  </form>
}
