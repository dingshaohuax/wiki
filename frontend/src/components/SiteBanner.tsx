import type { ReactNode } from 'react'
import { isSvgCover } from '../api/upload'
import type { Profile } from '../api/wiki'
import MarkdownDescription from './MarkdownDescription'

export default function SiteBanner({ title, subtitle, image, category, profile, profileAction, children }: {
  title: string; subtitle: string; image?: string; category?: boolean; children?: ReactNode
  profile?: Pick<Profile, 'avatar'>; profileAction?: ReactNode
}) {
  const Heading = children ? 'h1' : 'strong'
  return <section className={image ? 'hero custom' + (category ? '' : ' site-banner') : 'hero'}>
    {image && <img alt="" key={image} className="hero-image" src={image} data-svg={category && isSvgCover(image)}
      onError={e => { e.currentTarget.hidden = true }} />}
    <div className={profile ? 'hero-text profile-banner' : 'hero-text'}>
      {profile && <span className="profile-avatar" aria-hidden>
        {profile.avatar && <img alt="" key={profile.avatar} src={profile.avatar} referrerPolicy="no-referrer"
          onError={e => { e.currentTarget.hidden = true }} />}
        <span>{Array.from(title.trim())[0]}</span>
      </span>}
      <div>
        {profile ? <div className="profile-title">
          <Heading title={title}>{title}</Heading>
          {profileAction}
        </div> : <Heading className="hero-title">{title}</Heading>}
        <MarkdownDescription content={subtitle} variant="banner" />
        {children}
      </div>
    </div>
  </section>
}
