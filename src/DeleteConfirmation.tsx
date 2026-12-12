import { useEffect, useId, useRef } from 'react'

export function DeleteConfirmation({ message, error, busy, onCancel, onConfirm }: {
  message: string
  error?: string
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])

  return <dialog ref={dialog} className="delete-confirmation" aria-labelledby={`${id}-heading`}
    aria-describedby={`${id}-message`} onKeyDown={(event) => {
      if (event.key === 'Escape') event.stopPropagation()
    }} onCancel={(event) => {
      event.preventDefault()
      if (!busy) onCancel()
    }}>
    <div className="delete-confirmation-content">
      <h2 id={`${id}-heading`}>Подтвердите удаление</h2>
      <p id={`${id}-message`}>{message}</p>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" className="button button-outline" disabled={busy} onClick={onCancel}>Отмена</button>
        <button type="button" className="button button-danger" disabled={busy} onClick={onConfirm}>
          {busy ? 'Удаление…' : 'Подтвердить удаление'}
        </button>
      </div>
    </div>
  </dialog>
}
