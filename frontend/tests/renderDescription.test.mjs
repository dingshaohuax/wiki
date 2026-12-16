import assert from 'node:assert/strict'
import test from 'node:test'
import { renderDescription } from '../src/components/renderDescription.ts'

test('简介保留普通换行，并支持强调、行内代码和链接', () => {
  assert.equal(renderDescription('  \n'), '')
  assert.equal(renderDescription('**后端**与*实践*\r\n`Go` [手册](/books)'),
    '<p><strong>后端</strong>与<em>实践</em><br>\n<code>Go</code> <a href="/books">手册</a></p>\n')
})

test('分类简介的三行列表和有序列表分别渲染', () => {
  assert.equal(renderDescription('- 探索系统\n- 沉淀思考\n- 构建世界\n\n1. 入门\n2. 进阶'),
    '<ul>\n<li>探索系统</li>\n<li>沉淀思考</li>\n<li>构建世界</li>\n</ul>\n' +
    '<ol>\n<li>入门</li>\n<li>进阶</li>\n</ol>\n')
})

test('简介不渲染标题、引用、图片、表格和代码块', () => {
  const source = '# 标题\n> 引用\n![封面](/cover.png)\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n```js\nalert(1)\n```'
  const html = renderDescription(source)
  assert.doesNotMatch(html, /<(?:h[1-6]|blockquote|img|a|table|pre|code)\b/)
  assert.ok(html.includes('![封面](/cover.png)'))
})

test('简介转义 HTML，拒绝脚本链接，保留普通超链接', () => {
  const html = renderDescription('<img src=x onerror=alert(1)> [脚本](javascript:alert(1)) [文档](https://example.com)')
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
  assert.doesNotMatch(html, /<img|href="javascript:/)
  assert.ok(html.includes('<a href="https://example.com">文档</a>'))
})
