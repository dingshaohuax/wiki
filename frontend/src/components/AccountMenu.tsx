import { NavLink, useLocation } from 'react-router'
import { LuFileText, LuLogOut, LuSettings, LuShieldCheck, LuUserRound } from 'react-icons/lu'

export default function AccountMenu({ onDocuments, onSecurity, onLogout }: {
  onDocuments: () => void; onSecurity: () => void; onLogout: () => void
}) {
  const { pathname, search, hash, state } = useLocation()
  const settings = '/admin/settings'
  return <>
    <button className="account-avatar" title="用户菜单" aria-label="用户菜单" popoverTarget="account-menu">
      <LuUserRound aria-hidden="true" />
    </button>
    <div id="account-menu" className="reader-menu" role="group" aria-label="用户菜单" popover="auto"
      onClick={e => { if ((e.target as Element).closest('a, button')) e.currentTarget.hidePopover() }}>
      <NavLink to={settings} state={pathname === settings ? state : { from: pathname + search + hash, returnState: state }}>
        <LuSettings />站点设置
      </NavLink>
      <button onClick={onDocuments}><LuFileText />文档设置</button>
      <button onClick={onSecurity}><LuShieldCheck />账户安全</button>
      <hr />
      <button className="danger" onClick={onLogout}><LuLogOut />退出登录</button>
    </div>
  </>
}
