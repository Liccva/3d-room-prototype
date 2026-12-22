export function isDeleteShortcut(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'defaultPrevented' | 'target'>) {
  return event.key === 'Delete' && !event.repeat && !event.defaultPrevented
    && !(event.target instanceof Element && event.target.closest('input, textarea, select, video, .point-details, [contenteditable="true"]'))
}
