import { useEffect, useId, useRef } from 'react'
import { LuArrowUp, LuCheck, LuCloud, LuCloudOff } from 'react-icons/lu'
import type { SaveState } from '../pages/useDocument'

const savedTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function getSaveLabel(status: SaveState | undefined): string {
  switch (status?.state) {
    case 'pending': return '待保存'
    case 'saving': return status.mode === 'auto' ? '自动保存中…' : '正在保存…'
    case 'saved': return `已保存 ${savedTimeFormat.format(status.savedAt)}`
    case 'error': return status.needsRefresh ? '请核对版本' : '保存失败'
    default: return ''
  }
}

type SaveStatusProps = {
  status?: SaveState
  error?: string
  feedback: string
}

export default function SaveStatus({ status, error, feedback }: SaveStatusProps) {
  const popoverId = useId()
  const popover = useRef<HTMLSpanElement>(null)
  const lastError = useRef<string>(undefined)
  const timer = useRef<number>(undefined)
  const state = error ? 'error' : status?.state
  const detail = error || feedback
  const label = getSaveLabel(status)

  function dismissLater() {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => popover.current?.hidePopover(), 5000)
  }

  useEffect(() => {
    // A retry passes through pending/saving before it can report the same failure.
    if (!state || state === 'saved') lastError.current = undefined
    const panel = popover.current
    if (!panel) return
    if (panel.popover !== 'hint') panel.popover = 'auto'
    if (!error || error !== lastError.current) panel.showPopover()
    if (error) lastError.current = error
    return () => window.clearTimeout(timer.current)
  }, [state, error, detail])

  return (
    <span className="reader-save-status" title={detail ? undefined : label || undefined}>
      <span className="reader-save-status-announcement" role="status">
        {status?.state === 'error' ? label : detail || label}
      </span>
      {error ? (
        <button
          type="button"
          aria-label="查看错误详情"
          aria-describedby={popoverId}
          popoverTarget={popoverId}
          popoverTargetAction="show"
          onMouseDown={event => event.preventDefault()}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') popover.current?.showPopover()
          }}
        >
          <span className="reader-save-icon" data-state="error" aria-hidden="true"><LuCloudOff /></span>
        </button>
      ) : state && (
        <span className="reader-save-icon" data-state={state} aria-hidden="true">
          <LuCloud />
          {(state === 'saving' || state === 'saved') && (
            <span className="reader-save-icon-mark">
              {state === 'saving'
                ? <LuArrowUp className="reader-save-arrow" strokeWidth={4.25} />
                : <LuCheck strokeWidth={4.25} />}
            </span>
          )}
        </span>
      )}
      {detail && (
        <span
          key={detail}
          ref={popover}
          id={popoverId}
          className="reader-menu reader-save-popover"
          popover="hint"
          onToggle={event => {
            if (event.newState === 'open') dismissLater()
            else window.clearTimeout(timer.current)
          }}
          onPointerEnter={event => {
            if (event.pointerType === 'mouse') window.clearTimeout(timer.current)
          }}
          onPointerLeave={event => {
            if (event.pointerType === 'mouse') dismissLater()
          }}
        >
          {detail}
        </span>
      )}
    </span>
  )
}
