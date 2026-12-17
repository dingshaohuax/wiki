import { EditorDialog } from '@dingshaohuax/md-editor'
import { useRef, useState } from 'react'
import type { BookSection, DocumentNode } from '../api/wiki'

export type SectionAction = { type: 'section' } & (
  | { action: 'create' }
  | { action: 'rename' | 'dissolve'; section: BookSection }
  | { action: 'assign'; node: DocumentNode }
)

const titles = { create: '新建分组', rename: '重命名分组', dissolve: '解散分组', assign: '移动到分组' }
const labels = { create: '新建', rename: '保存', dissolve: '解散分组', assign: '移动' }

export default function SectionDialog({ dialog, sections, busy, error, onConfirm, onCancel }: {
  dialog: SectionAction; sections: BookSection[]; busy: boolean; error: string
  onConfirm: (value: string) => void; onCancel: () => void
}) {
  const { action } = dialog
  const initial = action === 'assign' ? String(dialog.node.sectionId ?? '') : action === 'rename' ? dialog.section.title : ''
  const [value, setValue] = useState(initial)
  const input = useRef<HTMLInputElement>(null)
  const select = useRef<HTMLSelectElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const naming = action === 'create' || action === 'rename'
  // 同名分组按目录顺序区分，也允许分组本身名为「不分组」。
  const names = new Set(sections.map(s => s.title))
  const numbered = names.size !== sections.length || names.has('不分组')
  return <EditorDialog form className="chapter-dialog" title={titles[action]} confirmLabel={labels[action]}
    initialFocusRef={naming ? input : action === 'assign' ? select : cancel} cancelRef={cancel}
    busy={busy} confirmDisabled={naming ? !value.trim() : action === 'assign' && value === initial}
    onConfirm={() => onConfirm(value.trim())} onDismiss={onCancel}>
    {action === 'dissolve' ? <div>
      <p>确定解散「{dialog.section.title}」吗？</p>
      <p className="chapter-hint">只移除分组标题，所有文档和子文档都保留在原位置。</p>
    </div> : action === 'assign' ? <>
      <p>将「{dialog.node.title}」{dialog.node.children.length ? '及其子文档' : ''}移至</p>
      <select ref={select} aria-label="目标分组" disabled={busy} value={value} onChange={e => setValue(e.target.value)}>
        <option value="">不分组</option>
        {sections.map((section, index) => <option key={section.id} value={section.id}>
          {numbered && `${index + 1}. `}{section.title}
        </option>)}
      </select>
    </> : <input ref={input} type="text" aria-label="分组名称" placeholder="分组名称，例如「基础语法」"
      autoComplete="off" required maxLength={120} disabled={busy} value={value} aria-invalid={!!error}
      onFocus={e => e.target.select()} onChange={e => setValue(e.target.value)} />}
    {error && <p role="alert">{error}</p>}
  </EditorDialog>
}
