import type { ReactNode } from 'react'

export default function SiteBanner({ title, subtitle, image, category, children }: {
  title: string; subtitle: string; image?: string; category?: boolean; children?: ReactNode
}) {
  return <section className={image ? 'hero custom' + (category ? '' : ' site-banner') : 'hero'}>
    {image && <img alt="" key={image} className="hero-image" src={image} onError={e => { e.currentTarget.hidden = true }} />}
    <div className="hero-text">
      {children ? <h1>{title}</h1> : <strong>{title}</strong>}
      <p>{subtitle}</p>
      {children}
    </div>
  </section>
}
