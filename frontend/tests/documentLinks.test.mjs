import assert from 'node:assert/strict'
import test from 'node:test'
import { documentLinks, linkSuffix, replaceAssetLink } from '../src/components/documentLinks.ts'

function rewrite(text, urls) {
  const links = documentLinks(text)
  assert.deepEqual(links.map(link => link.url), urls)
  for (const [index, { start, end }] of [...links.entries()].reverse()) {
    text = text.slice(0, start) + 'asset-' + index + text.slice(end)
  }
  return text
}

test('按原文位置替换图片、外层链接、附件和文档地址，保留标题与换行', () => {
  const text = '🦊 [查看 ![图片](./a\\(1\\).png?raw#img "大图")](../原图.png)\r\n' +
    '> [说明书](<files/说明 书&#32;1.pdf> "attachment")\n' +
    "- [下一章](./%E6%AD%A3%E6%96%87.md#起点 '继续')"
  assert.equal(rewrite(text, [
    './a(1).png?raw#img', '../原图.png', 'files/说明 书 1.pdf', './%E6%AD%A3%E6%96%87.md#起点',
  ]), '🦊 [查看 ![图片](asset-0 "大图")](asset-1)\r\n' +
    '> [说明书](<asset-2> "attachment")\n' +
    "- [下一章](asset-3 '继续')")
})

test('链接文字或图片替代文本是网址时，只改写实际目标', () => {
  const text = (page, image, next, chapter) => `[https://example.org](${page}) [![https://example.org/logo](${image})](${next})\n` +
    `[https://example.org/book][手册]\n\n[手册]: ${chapter}`
  const urls = ['index.md', 'logo.png', 'next.md', 'chapter.md']
  const raw = text(...urls)
  assert.equal(rewrite(raw, urls), text('asset-0', 'asset-1', 'asset-2', 'asset-3'))
  assert.deepEqual(documentLinks(raw, { forDuplicate: true }), documentLinks(raw))
})

test('只替换用到的第一条引用定义，支持共享、折叠和简写引用', () => {
  const text = (a, b, c) => [
    '[A b]: <' + a + '> "标题"',
    '[a b]: 重复定义.png',
    '[未使用]: 私人文件.pdf',
    '',
    '![预览][A  B] [原图][a b] [下载][] ![图标] [未使用]()',
    '',
    '[下载]: ' + b + ' "attachment"',
    '[图标]:',
    '  ' + c,
  ].join('\n')
  const urls = ['图 片.png', 'doc.pdf', 'icon.svg']
  assert.equal(rewrite(text(...urls), urls), text('asset-0', 'asset-1', 'asset-2'))
})

test('识别富文本图片、音视频、链接和子资源的地址，保留其他属性', () => {
  const text = (src, audio, poster, video, subtitle, href) => [
    `正文 <IMG title="src='示例.png' >" data-src='预览.png' SRC = '${src}' width="50%" />`,
    '',
    `<audio src="${audio}" controls></audio>`,
    '',
    `<video controls playsinline poster=${poster}>`,
    `  <source src="${video}" type="video/mp4">`,
    `  <track src="${subtitle}" />`,
    '</video>',
    '',
    `<a href="${href}">下载</a>`,
  ].join('\n')
  const urls = ['a&amp;b.png', '音频.mp3', 'cover.webp', 'video.mp4', '说明.vtt', 'A&#x26;B.xlsx']
  assert.equal(rewrite(text(...urls), ['a&b.png', ...urls.slice(1, 5), 'A&B.xlsx']),
    text(...urls.map((_, i) => 'asset-' + i)))
})

test('代码示例、注释、未引用定义和图片的替代文本不会触发额外上传', () => {
  const example = '![图片](秘密.png) [文件](档案.zip "attachment") <video src="素材.mov"></video>'
  const text = [
    '`' + example + '`',
    '~~~md\n' + example + '\n~~~',
    '    ' + example,
    '<pre><code>' + example + '</code></pre>',
    '正文 <code>' + example + '</code>',
    '<div>\n<!--\n\n' + example + '\n\n-->\n</div>',
    '正文 <!-- ' + example + ' -->',
    '[示例]: 附件.pdf',
    '',
    '`[示例]`',
    '![' + example + '](显示.png)',
  ].join('\n\n')
  assert.equal(rewrite(text, ['显示.png']), text.replace('显示.png', 'asset-0'))
})

test('分离原始查询串和锚点时跳过文件名内的字符引用，保留属性内的转义', () => {
  assert.equal(linkSuffix('./图&#32;片&#x26;样例%23.png'), '')
  assert.equal(linkSuffix('./图&#32;片.png?x=&quot;&amp;y=2#top'), '?x=&quot;&amp;y=2#top')
  assert.equal(linkSuffix('a&#x20;b.md#段落'), '#段落')
  assert.equal(linkSuffix('a.md&#35;段落'), '&#35;段落')
  assert.equal(linkSuffix('a.md&#x3f;a=1#b'), '&#x3f;a=1#b')
})

test('不解析含空字符或其他控制字符的地址，包括数字字符引用', () => {
  assert.deepEqual(documentLinks('![图](a\0b.png) [文档](c&#0;d.pdf) <img src="a&#x00;b"> <a href="a&Tab;b">'), [])
})

test('转存只替换点中的那一处，保留注释、普通链接、同址图片和原始媒体标签', () => {
  const url = 'https://cdn.example/video.mp4?a=1&amp;b=2'
  const local = '/api/assets/doc-1/demo.mp4'
  const intro = '[原文](' + url + ') ![图片](' + url + ')'
  const raw = src => '<!-- 备注 -->\r\n\r\n' + intro + '\r\n\r\n<video preload="none" controls><source src="' + src + '"></video>'
  const view = src => intro + '\n\n<video src="' + src + '" controls playsinline></video>'
  assert.equal(replaceAssetLink(raw(url), view(url), view(local)), raw(local))
  assert.equal(replaceAssetLink(raw(local), view(local), view(url)), raw(url))
})

test('多个资源共用一处引用定义时不能误改全部引用', () => {
  assert.equal(replaceAssetLink('![a][x] ![b][x]\n\n[x]: old', '![a](old) ![b](old)', '![a](new) ![b](old)'), undefined)
})
