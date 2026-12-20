import { memo } from 'react'
import { renderDescription } from './renderDescription.ts'

export default memo(function MarkdownDescription({ content, variant }: {
  content: string; variant: 'banner' | 'compact'
}) {
  const html = renderDescription(content)
  return html ? <div className={'markdown-description ' + variant} dangerouslySetInnerHTML={{ __html: html }} /> : null
})
