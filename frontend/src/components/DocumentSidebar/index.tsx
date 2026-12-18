import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react'
import { LuChevronDown, LuChevronRight } from 'react-icons/lu'
import { Link, type LinkProps } from 'react-router'
import type { DocumentPlacement } from '../../api/wiki'
import { ancestorKeys, itemKey, type Chapter, type ItemKey, type OutlineItem } from '../../pages/documentTree'
import './style.css'

export type SidebarProps<T> = {
  nodes: OutlineItem<T>[]
  selectedId?: number
  chapterLink: (node: T) => LinkProps
  label: string
  mobileOpen: boolean
}

export type BranchBindings = {
  branchRef: Ref<HTMLLIElement>
  rowRef: Ref<HTMLDivElement>
  handleRef: (element: HTMLElement | null) => void
  dragging: boolean
  placement?: DocumentPlacement
  handle: React.HTMLAttributes<HTMLElement>
  icon?: ReactNode
  actions: ReactNode
}

export type BranchEditor<T> = (node: OutlineItem<T>, root: OutlineItem<T>, ancestors: T[],
  render: (bindings: BranchBindings) => ReactNode) => ReactNode

export type TreeState = {
  collapsed: ReadonlySet<ItemKey>
  setExpanded: (key: ItemKey, expanded: boolean) => void
  sidebar: React.RefObject<HTMLElement | null>
}

export function SidebarTree<T extends Chapter<T>>({ nodes, selectedId, chapterLink, label, collapsed, setExpanded, sidebar, editBranch }:
  SidebarProps<T> & TreeState & { editBranch?: BranchEditor<T> }) {
  function branch(node: OutlineItem<T>, root: OutlineItem<T>, ancestors: T[]): ReactNode {
    const section = 'documents' in node
    const children = section ? node.documents : node.children
    const key = itemKey(node)
    const expanded = !collapsed.has(key)
    const groupId = 'chapters-' + key
    const parents = !editBranch || section ? ancestors : [...ancestors, node]
    function render(edit?: BranchBindings) {
      return <li key={key} ref={edit?.branchRef} className="document-branch" data-dragging={edit?.dragging || undefined}
        data-section={section || undefined}>
        <div ref={edit?.rowRef} className="document-row" data-document-id={section ? undefined : node.id}
          data-section-id={section ? node.id : undefined} data-drop-placement={edit?.placement}>
          <div className="reader-chapter">
            {children.length > 0 && <button className="document-toggle" type="button" aria-expanded={expanded}
              aria-controls={groupId} aria-label={(expanded ? '收起' : '展开') + node.title} onClick={() => setExpanded(key, !expanded)}>
              {expanded ? <LuChevronDown aria-hidden="true" /> : <LuChevronRight aria-hidden="true" />}
            </button>}
            {section ? <h2 ref={edit?.handleRef} className="document-section-title" {...edit?.handle}>{node.title}</h2>
              : <Link ref={edit?.handleRef} {...chapterLink(node)} aria-current={node.id === selectedId ? 'page' : undefined}
                {...edit?.handle}>{edit?.icon}{node.title}</Link>}
            {edit?.actions}
          </div>
        </div>
        {children.length > 0 && <ul id={groupId} hidden={!expanded} className={section ? undefined : 'document-children'}>
          {expanded && children.map(child => branch(child, root, parents))}
        </ul>}
      </li>
    }
    return editBranch ? editBranch(node, root, ancestors, render) : render()
  }

  return <nav className="document-tree" ref={sidebar} aria-label={label}>
    <ul>{nodes.map(node => branch(node, node, []))}</ul>
  </nav>
}

type Props<T> = SidebarProps<T> & {
  editor?: (props: SidebarProps<T> & TreeState) => ReactNode
}

export default function DocumentSidebar<T extends Chapter<T>>({ editor, ...props }: Props<T>) {
  const { nodes, selectedId, mobileOpen } = props
  const sidebar = useRef<HTMLElement>(null)
  const [collapsed, setCollapsed] = useState(() => new Set<ItemKey>())

  function setExpanded(key: ItemKey, expanded: boolean) {
    setCollapsed(previous => {
      if (previous.has(key) !== expanded) return previous
      const next = new Set(previous)
      if (expanded) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const path = useMemo(() => ancestorKeys(nodes, selectedId), [nodes, selectedId])
  const hidden = path?.some(key => collapsed.has(key))
  // 编辑标题也会刷新节点对象。仅在选中路径变化或打开菜单时恢复可见性。
  useLayoutEffect(() => {
    if (!path || !hidden) return
    setCollapsed(previous => {
      const next = new Set(previous)
      for (const key of path) next.delete(key)
      return next.size === previous.size ? previous : next
    })
  }, [selectedId, path?.join('/'), mobileOpen])
  useLayoutEffect(() => {
    if (!hidden) sidebar.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' })
  }, [selectedId, mobileOpen, hidden])

  const tree = { ...props, collapsed, setExpanded, sidebar }
  return editor ? editor(tree) : <SidebarTree {...tree} />
}
