import { useEffect, useRef, type ReactNode } from 'react'
import { LuX } from 'react-icons/lu'

export default function Dialog({ title, close, busy, children }: {
  title: string; close: () => void; busy: boolean; children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const modal = ref.current!
    modal.showModal()
    modal.querySelector('input')?.focus()
    return () => modal.close()
  }, [])

  return <dialog className="modal" ref={ref} aria-label={title}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="modal-head">
      <h2>{title}</h2>
      <button className="icon-btn" aria-label="关闭" disabled={busy} onClick={close}><LuX /></button>
    </div>
    {children}
  </dialog>
}
