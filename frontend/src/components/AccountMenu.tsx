import { NavLink, useLocation } from 'react-router'
import { LuEraser, LuFileText, LuLogOut, LuSettings, LuShieldCheck, LuUserRound } from 'react-icons/lu'

export default function AccountMenu({ onDocuments, onSecurity, onLogout }: {
  onDocuments: () => void; onSecurity: () => void; onLogout: () => void
}) {
  const { pathname, search, hash, state } = useLocation()
  // 在管理页之间切换时，保留最初进入管理页的知识库位置。
  const returnState = pathname.startsWith('/admin/') ? state : { from: pathname + search + hash, returnState: state }
  return <>
    <button className="account-avatar" title="用户菜单" aria-label="用户菜单" popoverTarget="account-menu">
      <LuUserRound aria-hidden="true" />
    </button>
    <div id="account-menu" className="reader-menu" role="group" aria-label="用户菜单" popover="auto"
      onClick={e => { if ((e.target as Element).closest('a, button')) e.currentTarget.hidePopover() }}>
      <NavLink to="/admin/settings" state={returnState}><LuSettings />站点设置</NavLink>
      <button onClick={onDocuments}><LuFileText />文档设置</button>
      <NavLink to="/admin/cleanup" state={returnState}><LuEraser />资源清理</NavLink>
      <hr />
      <button onClick={onSecurity}><LuShieldCheck />账户安全</button>
      <button className="danger" onClick={onLogout}><LuLogOut />退出登录</button>
    </div>
  </>
}
