import { LuChevronDown, LuMenu } from 'react-icons/lu'
import ReaderOutline, { OutlineProgress } from './ReaderOutline.tsx'

export function DocumentSkeleton() {
  return <div className="reader-document-skeleton" role="status" aria-label="正在加载文档">
    <p aria-hidden="true"><span style={{ width: '56%', height: '1.75rem' }} /></p>
    <p aria-hidden="true"><span /><span /><span /><span style={{ width: '70%' }} /></p>
    <p aria-hidden="true"><span /><span /><span style={{ width: '45%' }} /></p>
  </div>
}

export default function ReaderSkeleton({ standalone = false }: { standalone?: boolean }) {
  return <main className={standalone ? 'reader-shell reader-standalone' : 'reader-shell'} aria-busy="true">
    {!standalone && <div className="reader-mobile" aria-hidden="true">
      <button disabled><LuMenu />菜单</button>
      <button disabled>目录<OutlineProgress /><LuChevronDown /></button>
    </div>}
    {!standalone && <aside className="reader-chapters" aria-hidden="true">
      <div className="reader-navigation-skeleton">
        <span style={{ width: '68%' }} />
        <span style={{ marginInlineStart: '.75rem', width: '49%' }} />
        <span style={{ marginInlineStart: '.75rem', width: '57%' }} />
        <span style={{ width: '61%' }} />
      </div>
    </aside>}
    <div className="reader-paper" data-md-editor-layout="readonly">
      <DocumentSkeleton />
    </div>
    <ReaderOutline />
  </main>
}
