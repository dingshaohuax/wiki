import { Accessibility, defaultPreset, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom'
import { DragDropProvider, DragOverlay, useDraggable, useDroppable, type DragEndEvent, type DragMoveEvent } from '@dnd-kit/react'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import {
  LuCopy, LuEllipsisVertical, LuEyeOff, LuFilePlus, LuFolder, LuFolderInput, LuGroup, LuLink2, LuLockKeyhole,
  LuPencilLine, LuShield, LuTrash2, LuUngroup, LuUpload,
} from 'react-icons/lu'
import { permissionOf, type BookSection, type DocumentNode, type DocumentPlacement, type Permission } from '../../api/wiki'
import { itemKey, type Move, type OutlineItem } from '../../pages/documentTree'
import { SidebarTree, type BranchBindings, type BranchEditor, type SidebarProps, type TreeState } from './index'

type EditorProps = SidebarProps<DocumentNode> & TreeState & {
  disabled: boolean
  moving: boolean
  onInsertChild: (id: number) => void
  onImportChild: (id: number) => void
  onInsertInSection: (id: number) => void
  onImportInSection: (id: number) => void
  onRenameSection: (section: BookSection) => void
  onDissolveSection: (section: BookSection) => void
  onAssignSection: (node: DocumentNode) => void
  onRequestPlacement: (node: DocumentNode) => void
  onDuplicate: (node: DocumentNode) => void
  onOpenMenu: (id: number) => void
  onConvertAssets?: () => void
  onRequestDelete: (node: DocumentNode) => void
  onRequestSlugChange: (node: DocumentNode) => void
  onRequestPermission: (node: DocumentNode) => void
  onMove: (move: Move) => void
}

type DropTarget = Pick<Move, 'targetId' | 'targetType' | 'placement'>
type Navigation = EditorProps & {
  hasSections: boolean
  dropTarget: DropTarget | null
  onMoveKey: (event: KeyboardEvent<HTMLElement>, node: OutlineItem) => void
}
type BranchProps = {
  node: OutlineItem
  root: OutlineItem
  navigation: Navigation
  ancestors: DocumentNode[]
  render: (bindings: BranchBindings) => React.ReactNode
}

function itemType(node: OutlineItem) {
  return 'documents' in node ? 'section' : 'document'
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
  if (!source || !target || !row || !entry || !target.accepts(source)) return null
  // 拖拽预览可能仍与目录行相交，仅按实际指针位置判断。
  if (!row.contains(row.ownerDocument.elementFromPoint(point.x, point.y))) return null
  const { top, bottom, height } = entry.getBoundingClientRect()
  if (typeof source.id === 'string') {
    // 整组拖到任意子文档上时，落在最外层分组或文档之后。
    const root: OutlineItem = target.data.root
    const before = target.id === itemKey(root) && point.y < top + height / 2
    return { targetId: root.id, targetType: itemType(root), placement: before ? 'before' : 'after' }
  }
  const edge = Math.min(10, height / 3)
  const placement = point.y - top < edge ? 'before' : bottom - point.y < edge ? 'after' : 'inside'
  const node: OutlineItem = target.data.node
  return { targetId: node.id, targetType: itemType(node), placement }
}

const permissions = {
  public: null,
  hidden: { Icon: LuEyeOff, hint: '已隐藏' },
  password: { Icon: LuLockKeyhole, hint: '需要密码访问' },
}

function PermissionIcon({ node }: { node: DocumentNode }) {
  const Icon = permissions[permissionOf(node)]?.Icon
  return Icon && <Icon className="document-permission" aria-hidden="true" />
}

function BranchMenu({ node, navigation }: Pick<BranchProps, 'node' | 'navigation'>) {
  const actionsId = useId()
  const disabled = navigation.disabled || navigation.moving
  return <>
    <button className="icon-btn" aria-label={node.title + '的操作'} popoverTarget={actionsId} disabled={disabled}>
      <LuEllipsisVertical size={16} aria-hidden="true" />
    </button>
    <div id={actionsId} className="reader-menu" popover="auto" onClickCapture={e => e.currentTarget.hidePopover()}
      onBeforeToggle={e => { if (e.newState === 'open' && !('documents' in node)) navigation.onOpenMenu(node.id) }}>
      {'documents' in node ? <>
        <button disabled={disabled} onClick={() => navigation.onInsertInSection(node.id)}><LuFilePlus aria-hidden="true" />新建文档</button>
        <button disabled={disabled} onClick={() => navigation.onImportInSection(node.id)}><LuUpload aria-hidden="true" />导入文档</button>
        <hr />
        <button disabled={disabled} onClick={() => navigation.onRenameSection(node)}><LuPencilLine aria-hidden="true" />重命名</button>
        <button disabled={disabled} onClick={() => navigation.onDissolveSection(node)}><LuUngroup aria-hidden="true" />解散分组</button>
      </> : <>
        <button disabled={disabled} onClick={() => navigation.onInsertChild(node.id)}><LuFilePlus aria-hidden="true" />插入子文档</button>
        <button disabled={disabled} onClick={() => navigation.onImportChild(node.id)}><LuUpload aria-hidden="true" />导入子文档</button>
        <button disabled={disabled} onClick={() => navigation.onDuplicate(node)}><LuCopy aria-hidden="true" />创建副本</button>
        {!node.parentId && navigation.hasSections && <button disabled={disabled} onClick={() => navigation.onAssignSection(node)}>
          <LuGroup aria-hidden="true" />移动到分组
        </button>}
        <button disabled={disabled || !!node.children.length}
          title={node.children.length ? '请先移走子文档，再移动本文' : '移出手册或加入其他手册'}
          onClick={() => navigation.onRequestPlacement(node)}><LuFolder aria-hidden="true" />移动文档</button>
        <hr />
        <button disabled={disabled} onClick={() => navigation.onRequestPermission(node)}><LuShield aria-hidden="true" />权限设置</button>
        <button disabled={disabled} onClick={() => navigation.onRequestSlugChange(node)}><LuLink2 aria-hidden="true" />自定义 Slug</button>
        {node.id === navigation.selectedId && navigation.onConvertAssets && <button disabled={disabled} onClick={navigation.onConvertAssets}
          title="将引用其他文档的图片、音视频和附件改为跟随本文权限">
          <LuFolderInput aria-hidden="true" />转存引用资源
        </button>}
        <hr />
        <button disabled={disabled} className="danger" onClick={() => navigation.onRequestDelete(node)}><LuTrash2 aria-hidden="true" />删除文档</button>
      </>}
    </div>
  </>
}

function EditableBranch({ node, root, ancestors, render, navigation }: BranchProps) {
  const { disabled, dropTarget, onMoveKey } = navigation
  const section = 'documents' in node
  const id = itemKey(node)
  const canMove = !disabled
  const permission = section ? 'public' : permissionOf(node)
  const inherited = ancestors.reduce<Permission>((previous, parent) => {
    const access = permissionOf(parent)
    return previous === 'hidden' || access === 'public' ? previous : access
  }, 'public')
  const hint = (move: string) => [
    permission !== 'public' && '本文' + permissions[permission].hint,
    inherited !== 'public' && '上级文档' + permissions[inherited].hint,
    canMove && move,
  ].filter(Boolean).join('。') || undefined
  const { ref: branchRef, handleRef, isDragSource } = useDraggable({ id, data: { node }, disabled: !canMove })
  const { ref: rowRef } = useDroppable({
    id, data: { node, root },
    disabled: !canMove,
    accept: source => typeof source.id === 'string' ? source.id !== itemKey(root)
      : source.id !== id && !ancestors.some(parent => parent.id === source.id),
  })
  const placement = dropTarget?.targetId === node.id && dropTarget.targetType === itemType(node) ? dropTarget.placement : undefined
  return render({
    branchRef, rowRef, handleRef, dragging: isDragSource, placement,
    handle: {
      tabIndex: section && canMove ? 0 : undefined,
      draggable: !section && canMove ? false : undefined,
      'aria-keyshortcuts': canMove ? section ? 'ArrowUp ArrowDown' : 'ArrowUp ArrowDown ArrowLeft ArrowRight' : undefined,
      'aria-description': section ? undefined : hint('方向键上下排序、左右调整层级'),
      title: section ? (canMove ? '拖动或使用上下方向键移动整个分组' : undefined)
        : hint('拖动排序，放到文档中间可设为子文档' + (navigation.hasSections ? '，放到分组标题中间可加入分组' : '')),
      onKeyDown: canMove ? event => onMoveKey(event, node) : undefined,
    },
    icon: !section && <PermissionIcon node={node} />,
    actions: <BranchMenu node={node} navigation={navigation} />,
  })
}

function DocumentDragPreview({ node, navigation }: Pick<BranchProps, 'node' | 'navigation'>) {
  const section = 'documents' in node
  const children = section ? node.documents : node.children
  return <li>
    <div className="reader-chapter">
      {section ? <span className="document-section-title">{node.title}</span>
        : <span className="document-preview-title" aria-current={node.id === navigation.selectedId ? 'page' : undefined}>
          <PermissionIcon node={node} />{node.title}
        </span>}
    </div>
    {children.length > 0 && !navigation.collapsed.has(itemKey(node)) && <ul className={section ? undefined : 'document-children'}>
      {children.map(child => <DocumentDragPreview key={child.id} node={child} navigation={navigation} />)}
    </ul>}
  </li>
}

export default function SidebarEditor(props: EditorProps) {
  const { nodes, sidebar, setExpanded, onMove } = props
  const dragging = useRef(false)
  const keyboardFocus = useRef<string | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const canMove = !props.disabled

  useLayoutEffect(() => {
    const selector = keyboardFocus.current
    keyboardFocus.current = null
    if (!canMove || !selector) return
    const handle = sidebar.current?.querySelector<HTMLElement>(selector)
    if (!handle) return
    if (document.activeElement === document.body) handle.focus({ preventScroll: true })
    if (document.activeElement === handle) handle.scrollIntoView({ block: 'nearest' })
  }, [canMove, nodes])

  function previewDrop(operation: DragMoveEvent['operation'], point = operation.position.current) {
    const target = getDropTarget(operation, point)
    setDropTarget(current => current?.targetId === target?.targetId && current?.targetType === target?.targetType &&
      current?.placement === target?.placement ? current : target)
  }

  function move(node: OutlineItem, target: DropTarget) {
    if (target.placement === 'inside') {
      setExpanded(target.targetType === 'section' ? `section-${target.targetId}` : target.targetId, true)
    }
    onMove({ id: node.id, sourceType: itemType(node), ...target })
  }

  function endDrag({ canceled, nativeEvent, operation }: DragEndEvent) {
    dragging.current = false
    setDropTarget(null)
    if (canceled || !canMove || !operation.source) return
    const point = nativeEvent instanceof MouseEvent
      ? { x: nativeEvent.clientX, y: nativeEvent.clientY }
      : operation.position.current
    const target = getDropTarget(operation, point)
    if (target) move(operation.source.data.node, target)
  }

  function moveWithKey(event: KeyboardEvent<HTMLElement>, node: OutlineItem) {
    if (dragging.current || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const sourceType = itemType(node)
    if (sourceType === 'section' && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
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
    const row = target?.querySelector<HTMLElement>(':scope > .document-row')
    if (!row) return
    const { sectionId, documentId } = row.dataset
    keyboardFocus.current = `[data-${sourceType}-id="${node.id}"] :is(a, h2)`
    move(node, { targetId: Number(sectionId ?? documentId), targetType: sectionId ? 'section' : 'document', placement })
  }

  const navigation = { ...props, hasSections: nodes.some(node => 'documents' in node), dropTarget, onMoveKey: moveWithKey }
  const editBranch: BranchEditor<DocumentNode> = (node, root, ancestors, render) =>
    <EditableBranch key={itemKey(node)} node={node} root={root} ancestors={ancestors} navigation={navigation} render={render} />
  return <DragDropProvider plugins={plugins} sensors={sensors}
    onDragStart={() => { dragging.current = true }}
    onDragMove={({ operation, to }) => previewDrop(operation, to)}
    onDragOver={({ operation }) => previewDrop(operation)}
    onDragEnd={endDrag}>
    <SidebarTree {...props} editBranch={editBranch} />
    <DragOverlay className="document-drag-preview" dropAnimation={null}>
      {source => <ul aria-hidden="true"><DocumentDragPreview node={source.data.node} navigation={navigation} /></ul>}
    </DragOverlay>
  </DragDropProvider>
}
