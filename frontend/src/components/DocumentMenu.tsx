import { useId, type KeyboardEvent, type ReactNode } from 'react'
import { LuEllipsis, LuEllipsisVertical } from 'react-icons/lu'

function navigate(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  const trigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null
  const menu = trigger ? trigger.popoverTargetElement : event.currentTarget
  if (!menu) return
  event.preventDefault()
  if (!menu.matches(':popover-open')) trigger?.click()
  const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const current = items.findIndex(item => item === event.target)
  const next = event.key === 'ArrowDown' ? items[current + 1] ?? items[0] : items[current - 1] ?? items.at(-1)
  next?.focus()
}

export default function DocumentMenu({ label, standalone, disabled, onOpen, children }: {
  label: string; standalone?: boolean; disabled?: boolean; onOpen?: () => void; children: ReactNode
}) {
  const id = useId()
  const Icon = standalone ? LuEllipsis : LuEllipsisVertical
  return <>
    <button type="button" className={standalone ? undefined : 'icon-btn'} title={label} aria-label={label}
      popoverTarget={id} disabled={disabled} onKeyDown={navigate}>
      <Icon size={16} aria-hidden="true" />
    </button>
    <div id={id} className="reader-menu document-menu" popover="auto" role="group" aria-label={label}
      onBeforeToggle={e => {
        if (e.newState === 'open') onOpen?.()
        else e.currentTarget.scrollTop = 0
      }}
      onKeyDown={navigate}
      onClickCapture={e => { if ((e.target as Element).closest('button:enabled')) e.currentTarget.hidePopover() }}>
      {children}
    </div>
  </>
}
