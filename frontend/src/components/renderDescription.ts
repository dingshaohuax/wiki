import MarkdownIt from 'markdown-it'

const md = new MarkdownIt('zero', { html: false, breaks: true })
  .enable(['list', 'newline', 'emphasis', 'backticks', 'link'])

// 禁用图片和代码块后，避免把它们的标记误当成链接和行内代码。
md.inline.ruler.before('backticks', 'literal_markers', (state, silent) => {
  const marker = /^(?:!\[|`{3,})/.exec(state.src.slice(state.pos, state.posMax))?.[0]
  if (!marker) return false
  if (!silent) state.pending += marker
  state.pos += marker.length
  return true
})

export function renderDescription(content: string) {
  return md.render(content)
}
