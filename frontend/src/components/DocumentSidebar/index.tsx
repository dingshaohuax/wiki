import { Accessibility, defaultPreset, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, useDraggable, useDroppable, type DragEndEvent, type DragMoveEvent } from '@dnd-kit/react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { LuEllipsisVertical, LuEye, LuEyeOff, LuFilePlus, LuLink2, LuTrash2, LuUpload } from 'react-icons/lu'
import type { DocumentNode, DocumentPlacement } from '../../api/wiki'
import './style.css'

interface DocumentSidebarProps {
  nodes: DocumentNode[]
  selectedId?: number
  editable: boolean
  disabled: boolean
  moving: boolean
  onSelect: (id: number) => void
  href: (node: DocumentNode) => string
  onInsertChild: (id: number) => void
  onImportChild: (id: number) => void
  onRequestDelete: (node: DocumentNode) => void
  onRequestSlugChange: (node: DocumentNode) => void
  onRequestVisibilityChange: (node: DocumentNode) => void
  onMove: (id: number, targetId: number, placement: DocumentPlacement) => void
}

type DropTarget = { targetId: number; placement: DocumentPlacement }
type BranchProps = Omit<DocumentSidebarProps, 'nodes' | 'onMove'> & {
  node: DocumentNode
  ancestors: readonly number[]
  ancestorHidden?: boolean
  dropTarget: DropTarget | null
  onMoveKey: (event: KeyboardEvent<HTMLAnchorElement>, id: number) => void
}

// 保留原生链接语义和方向键说明，跳过默认的拖动按钮角色与空格键提示。
const plugins = defaultPreset.plugins.filter(plugin => plugin !== Accessibility)
const sensors = [PointerSensor.configure({
  activationConstraints: event => event.pointerType === 'touch'
    ? [new PointerActivationConstraints.Delay({ value: 180, tolerance: 8 })]
    : [new PointerActivationConstraints.Distance({ value: 5 })],
})]

function getDropTarget({ source, target }: DragMoveEvent['operation'], point: { x: number; y: number }): DropTarget | null {
  const row = target?.element
  const entry = row?.firstElementChild
  if (!source || typeof target?.id !== 'number' || !row || !entry || !target.accepts(source)) return null
  // 拖拽预览可能仍与目录行相交，仅按实际指针位置判断。
  if (!row.contains(row.ownerDocument.elementFromPoint(point.x, point.y))) return null
  const { top, bottom, height } = entry.getBoundingClientRect()
  const edge = Math.min(10, height / 3)
  const placement = point.y - top < edge ? 'before' : bottom - point.y < edge ? 'after' : 'inside'
  return { targetId: target.id, placement }
}

function DocumentBranch({ node, ancestors, ancestorHidden, ...navigation }: BranchProps) {
  const { selectedId, editable, disabled, dropTarget, onMoveKey, href, onSelect,
    onInsertChild, onImportChild, onRequestDelete, onRequestSlugChange, onRequestVisibilityChange } = navigation
  const actionsId = useId()
  const canMove = editable && !disabled
  const hidden = ancestorHidden || !node.visible
  const { ref: branchRef, handleRef, isDragSource } = useDraggable({ id: node.id, data: { node }, disabled: !canMove })
  const { ref: rowRef } = useDroppable({
    id: node.id,
    disabled: !canMove,
    accept: source => typeof source.id === 'number' && source.id !== node.id && !ancestors.includes(source.id),
  })
  const placement = dropTarget?.targetId === node.id ? dropTarget.placement : undefined
  return <li ref={branchRef} className="document-branch" data-dragging={isDragSource || undefined}
    data-nested-drop-after={node.children.length > 0 && placement === 'after' || undefined}>
    <div ref={rowRef} className="document-row" data-document-id={node.id} data-drop-placement={placement}>
      <div className="reader-chapter">
        <a ref={handleRef} href={href(node)} aria-current={node.id === selectedId ? 'page' : undefined}
          aria-description={canMove ? '方向键上下排序、左右调整层级' : undefined}
          aria-keyshortcuts={canMove ? 'ArrowUp ArrowDown ArrowLeft ArrowRight' : undefined}
          draggable={canMove ? false : undefined}
          title={canMove ? '拖动排序，放到文档中间可设为子文档' : undefined}
          onKeyDown={canMove ? event => onMoveKey(event, node.id) : undefined}
          onClick={event => {
            if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
            event.preventDefault()
            onSelect(node.id)
          }}>
          {node.title}
          {editable && hidden && <small>{node.visible ? '随上级隐藏' : '已隐藏'}</small>}
        </a>
        {editable && <>
          <button className="icon-btn" aria-label={node.title + '的操作'} popoverTarget={actionsId} disabled={disabled || navigation.moving}>
            <LuEllipsisVertical size={16} aria-hidden="true" />
          </button>
          <div id={actionsId} className="reader-menu" popover="auto" onClickCapture={e => e.currentTarget.hidePopover()}>
            <button disabled={disabled || navigation.moving} onClick={() => onInsertChild(node.id)}><LuFilePlus aria-hidden="true" />插入子文档</button>
            <button disabled={disabled || navigation.moving} onClick={() => onImportChild(node.id)}><LuUpload aria-hidden="true" />导入子文档</button>
            <button disabled={disabled || navigation.moving} onClick={() => onRequestVisibilityChange(node)}>
              {node.visible ? <LuEyeOff aria-hidden="true" /> : <LuEye aria-hidden="true" />}
              {!node.visible ? '取消隐藏' : ancestorHidden ? '单独隐藏' : '隐藏文档'}
            </button>
            <button disabled={disabled || navigation.moving} className="danger" onClick={() => onRequestDelete(node)}><LuTrash2 aria-hidden="true" />删除文档</button>
            <button disabled={disabled || navigation.moving} onClick={() => onRequestSlugChange(node)}><LuLink2 aria-hidden="true" />自定义 Slug</button>
          </div>
        </>}
      </div>
    </div>
    {node.children.length > 0 && <ul className="document-children">
      {node.children.map(child => <DocumentBranch key={child.id} node={child} ancestors={[...ancestors, node.id]}
        ancestorHidden={hidden} {...navigation} />)}
    </ul>}
  </li>
}

function DocumentDragPreview({ node, selectedId }: { node: DocumentNode; selectedId?: number }) {
  return <li>
    <div className="reader-chapter">
      <span className="document-preview-title" aria-current={node.id === selectedId ? 'page' : undefined}>{node.title}</span>
    </div>
    {node.children.length > 0 && <ul className="document-children">
      {node.children.map(child => <DocumentDragPreview key={child.id} node={child} selectedId={selectedId} />)}
    </ul>}
  </li>
}

export default function DocumentSidebar({ nodes, onMove, ...navigation }: DocumentSidebarProps) {
  const sidebar = useRef<HTMLElement>(null)
  const dragging = useRef(false)
  const keyboardFocus = useRef<{ id: number; link: HTMLAnchorElement } | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const canMove = navigation.editable && !navigation.disabled

  useLayoutEffect(() => {
    const focus = keyboardFocus.current
    if (!canMove || !focus || document.activeElement === focus.link) return
    keyboardFocus.current = null
    if (focus.link.isConnected || document.activeElement !== document.body) return
    const link = sidebar.current?.querySelector<HTMLAnchorElement>(`[data-document-id="${focus.id}"] a`)
    if (link) {
      link.focus({ preventScroll: true })
      keyboardFocus.current = { id: focus.id, link }
    }
  }, [canMove, nodes])

  function previewDrop(operation: DragMoveEvent['operation'], point = operation.position.current) {
    const target = getDropTarget(operation, point)
    setDropTarget(current => current?.targetId === target?.targetId && current?.placement === target?.placement ? current : target)
  }

  function endDrag({ canceled, nativeEvent, operation }: DragEndEvent) {
    dragging.current = false
    setDropTarget(null)
    if (canceled || !canMove || typeof operation.source?.id !== 'number') return
    const point = nativeEvent instanceof MouseEvent
      ? { x: nativeEvent.clientX, y: nativeEvent.clientY }
      : operation.position.current
    const target = getDropTarget(operation, point)
    if (target) onMove(operation.source.id, target.targetId, target.placement)
  }

  function moveWithKey(event: KeyboardEvent<HTMLAnchorElement>, id: number) {
    if (dragging.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const branch = event.currentTarget.closest('li')
    let target: Element | null | undefined
    let placement: DocumentPlacement
    switch (event.key) {
      case 'ArrowUp':
        target = branch?.previousElementSibling
        placement = 'before'
        break
      case 'ArrowDown':
        target = branch?.nextElementSibling
        placement = 'after'
        break
      case 'ArrowRight':
        target = branch?.previousElementSibling
        placement = 'inside'
        break
      case 'ArrowLeft':
        target = branch?.parentElement?.closest('li')
        placement = 'after'
        break
      default: return
    }
    event.preventDefault()
    const targetId = target?.querySelector<HTMLElement>(':scope > [data-document-id]')?.dataset.documentId
    if (!targetId) return
    keyboardFocus.current = { id, link: event.currentTarget }
    onMove(id, Number(targetId), placement)
  }

  return <DragDropProvider plugins={plugins} sensors={sensors}
    onDragStart={() => { dragging.current = true }}
    onDragMove={({ operation, to }) => previewDrop(operation, to)}
    onDragOver={({ operation }) => previewDrop(operation)}
    onDragEnd={endDrag}>
    <nav className="document-tree" ref={sidebar} aria-label="手册目录">
      <ul>
        {nodes.map(node => <DocumentBranch key={node.id} node={node} ancestors={[]} {...navigation}
          dropTarget={dropTarget} onMoveKey={moveWithKey} />)}
      </ul>
    </nav>
    <DragOverlay className="document-drag-preview" dropAnimation={null}>
      {source => <ul aria-hidden="true"><DocumentDragPreview node={source.data.node} selectedId={navigation.selectedId} /></ul>}
    </DragOverlay>
  </DragDropProvider>
}
