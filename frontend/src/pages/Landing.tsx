import { useState, type ReactNode } from 'react'
import { FaGithub } from 'react-icons/fa6'
import { LuMoon, LuSun } from 'react-icons/lu'
import { readHomeAction } from '../api/homeAction.ts'
import { SiteBrand } from '../components/Site.tsx'

const art = '/covers/landing/'

export function PendingHomeAction({ retry }: { retry?: () => void }) {
  const [action] = useState(readHomeAction)
  if (action === 'hidden') return null
  return <button type="button" className="login" inert={!retry} onClick={retry}
    title={retry ? '登录状态加载失败，点击重试' : undefined}>
    {action === 'member' ? '进入我的' : '立即使用'}
  </button>
}

// 静态首页和 React 共用顶栏，数据就绪后只填充对应位置。
export function LandingHeader({ brand, theme, action }: {
  brand?: ReactNode; theme?: ReactNode; action?: ReactNode
}) {
  return <header className="site-header landing-header">
    <div className="wrap topbar">
      {brand ?? <a className="brand" href="/"><SiteBrand name="Wiki" /></a>}
      <a className="landing-github" href="https://github.com/dingshaohuax/wiki" target="_blank" rel="noreferrer" aria-label="GitHub 源码"><FaGithub /></a>
      <div className="reader-tools">
        {theme ?? <button type="button" className="reader-theme" inert>
          <LuMoon className="theme-moon" /><LuSun className="theme-sun" />
        </button>}
        {action}
      </div>
    </div>
  </header>
}

export function InitialLanding() {
  return <><LandingHeader action={<PendingHomeAction />} /><Landing /></>
}

export function LandingHero({ preview }: { preview?: boolean }) {
  const Heading = preview ? 'strong' : 'h1'
  return <section className="landing-hero">
    <Heading>
      <span className="landing-accent">AI</span> 为你添翼
      <span className="landing-reminder">但也别忘了，把沿途的收获装进知识锦囊</span>
    </Heading>
    <img alt="" width="2560" height="1182" fetchPriority="high"
      src={art + 'book.avif'} />
  </section>
}

export default function Landing() {
  return <main className="wrap landing">
    <LandingHero />
    <section className="landing-writing">
      <div>
        <h2>有时候，只是想记下来</h2>
        <p>在 Wiki 里，你可以写一篇读书随笔，记下自己解决难题的过程，或是和 AI 聊天时得到的启发。也可以只写一句「今天，巷口的桂花开了。」</p>
      </div>
      <img src={art + 'write.avif'} alt="" width="1340" height="1000" loading="lazy" />
    </section>
    <section className="landing-story">
      <h2>一页一页，<span>慢慢成章</span></h2>
      <p>重读那本书时，你有了不同的看法，便在随笔后又添了几行。翻看过去的笔记，你把一路摸索出来的好办法分门别类，编成一本实用的手册。自己的知识库，就是这样一页一页写成的。</p>
      <div className="landing-pair">
        <img src={art + 'study.avif'} alt="" width="1100" height="464" loading="lazy" />
        <img src={art + 'teach.avif'} alt="" width="1100" height="464" loading="lazy" />
      </div>
    </section>
    <section>
      <h2>写给谁，由你决定</h2>
      <p>那本手册，可以分享给正好需要它的朋友。那句「桂花开了」，也可以只写给明年的自己。等风里又有了熟悉的香气，翻回那一页，看看今年的花比去年开得早，还是晚。</p>
      <img src={art + 'together.avif'} alt="" width="2560" height="1091" loading="lazy" />
    </section>
  </main>
}
