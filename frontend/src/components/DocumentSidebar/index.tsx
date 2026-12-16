import { Accessibility, defaultPreset, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, useDraggable, useDroppable, type DragEndEvent, type DragMoveEvent } from '@dnd-kit/react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { LuCopy, LuEllipsisVertical, LuEyeOff, LuFilePlus, LuFolderInput, LuLink2, LuLockKeyhole, LuShield, LuTrash2, LuUpload } from 'react-icons/lu'
import { Link, type LinkProps } from 'react-router'
import { permissionOf, type DocumentNode, type DocumentPlacement, type Permission } from '../../api/wiki'
import './style.css'

interface DocumentSidebarProps {
  nodes: DocumentNode[]
  selectedId?: number
  editable: boolean
  disabled: boolean
  moving: boolean
  chapterLink: (node: DocumentNode) => LinkProps
  onInsertChild: (id: number) => void
  onImportChild: (id: number) => void
  onDuplicate: (node: DocumentNode) => void
  onConvertAssets: () => void
  onRequestDelete: (node: DocumentNode) => void
  onRequestSlugChange: (node: DocumentNode) => void
  onRequestPermission: (node: DocumentNode) => void
  onMove: (id: number, targetId: number, placement: DocumentPlacement) => void
}

type DropTarget = { targetId: number; placement: DocumentPlacement }
type BranchProps = Omit<DocumentSidebarProps, 'nodes' | 'onMove'> & {
  node: DocumentNode
  ancestors: readonly number[]
  inherited?: Permission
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

const permissions = {
  public: null,
  hidden: { Icon: LuEyeOff, hint: '已隐藏' },
  password: { Icon: LuLockKeyhole, hint: '需要密码访问' },
}

function DocumentTitle({ node }: { node: DocumentNode }) {
  const Icon = permissions[permissionOf(node)]?.Icon
  return <>{Icon && <Icon className="document-permission" aria-hidden="true" />}{node.title}</>
}

function DocumentBranch({ node, ancestors, inherited = 'public', ...navigation }: BranchProps) {
  const { selectedId, editable, disabled, dropTarget, onMoveKey, chapterLink,
    onInsertChild, onImportChild, onRequestDelete, onRequestSlugChange, onRequestPermission } = navigation
  const actionsId = useId()
  const canMove = editable && !disabled
  const actionsDisabled = disabled || navigation.moving
  const permission = permissionOf(node)
  const effective = inherited === 'hidden' || permission === 'public' ? inherited : permission
  const hint = (move: string) => [
    permission !== 'public' && '本文' + permissions[permission].hint,
    inherited !== 'public' && '上级文档' + permissions[inherited].hint,
    canMove && move,
  ].filter(Boolean).join('。') || undefined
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
        <Link ref={handleRef} {...chapterLink(node)} aria-current={node.id === selectedId ? 'page' : undefined}
          aria-description={hint('方向键上下排序、左右调整层级')}
          aria-keyshortcuts={canMove ? 'ArrowUp ArrowDown ArrowLeft ArrowRight' : undefined}
          draggable={canMove ? false : undefined}
          title={hint('拖动排序，放到文档中间可设为子文档')}
          onKeyDown={canMove ? event => onMoveKey(event, node.id) : undefined}>
          {editable ? <DocumentTitle node={node} /> : node.title}
        </Link>
        {editable && <>
          <button className="icon-btn" aria-label={node.title + '的操作'} popoverTarget={actionsId} disabled={actionsDisabled}>
            <LuEllipsisVertical size={16} aria-hidden="true" />
          </button>
          <div id={actionsId} className="reader-menu" popover="auto" onClickCapture={e => e.currentTarget.hidePopover()}>
            <button disabled={actionsDisabled} onClick={() => onInsertChild(node.id)}><LuFilePlus aria-hidden="true" />插入子文档</button>
            <button disabled={actionsDisabled} onClick={() => onImportChild(node.id)}><LuUpload aria-hidden="true" />导入子文档</button>
            <button disabled={actionsDisabled} onClick={() => navigation.onDuplicate(node)}><LuCopy aria-hidden="true" />创建副本</button>
            <hr />
            <button disabled={actionsDisabled} onClick={() => onRequestPermission(node)}><LuShield aria-hidden="true" />权限设置</button>
            <button disabled={actionsDisabled} onClick={() => onRequestSlugChange(node)}><LuLink2 aria-hidden="true" />自定义 Slug</button>
            {node.id === selectedId && <button disabled={actionsDisabled} onClick={navigation.onConvertAssets}
              title="将引用其他文档的图片、音视频和附件改为跟随本文权限">
              <LuFolderInput aria-hidden="true" />转为本文资源
            </button>}
            <hr />
            <button disabled={actionsDisabled} className="danger" onClick={() => onRequestDelete(node)}><LuTrash2 aria-hidden="true" />删除文档</button>
          </div>
        </>}
      </div>
    </div>
    {node.children.length > 0 && <ul className="document-children">
      {node.children.map(child => <DocumentBranch key={child.id} node={child} ancestors={[...ancestors, node.id]}
        inherited={effective} {...navigation} />)}
    </ul>}
  </li>
}

function DocumentDragPreview({ node, selectedId }: { node: DocumentNode; selectedId?: number }) {
  return <li>
    <div className="reader-chapter">
      <span className="document-preview-title" aria-current={node.id === selectedId ? 'page' : undefined}><DocumentTitle node={node} /></span>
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
