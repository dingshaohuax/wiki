import assert from 'node:assert/strict'
import test from 'node:test'
import { documentLinks } from '../src/components/documentLinks.ts'
import { duplicateContent } from '../src/components/duplicateDocument.ts'

const origin = 'https://wiki.example.test'
const object = 'VcZND81vnV98goCThX4_3w_20261215-234501_'
const path = '/api/assets/doc-21/' + object
const image = path + '%E7%A4%BA%E4%BE%8B%20%23%2B%25.webp'
const attachment = '/api/assets/doc-7/' + object + 'file.pdf'
const mark = url => '\0' + url + '\0'
const duplicate = raw => duplicateContent(raw, origin)

test('所有站内媒体和附件均标记原始地址，按路径去重，保留查询串、锚点和下载路由', () => {
  const text = link => [
    `🦊 [查看 ![图](${link(image)}#small)](${link(origin + image)}?raw=1 "大图")`,
    `<img src='  ${link('//wiki.example.test' + image)}  ' width="70%" />`,
    `<audio controls src="${link(path + 'song.ogg')}#t=8"></audio>`,
    `<video poster="${link(image)}" src="${link(path + 'v.mp4')}">`,
    `  <source src="${link(path + 'v.webm')}?a=1&amp;b=2#t=1">`,
    `  <track src="${link(path + 'captions.vtt')}" />`,
    '</video>',
    `[讲义](<${link(attachment)}&#x3f;v=1> "attachment") [下载](${link(attachment)}/download#page=3)`,
    `<span data-name="附件" data-url="${link(attachment)}" data-upload-file-card></span>`,
    `<a href="${link(attachment)}/download?x=1">下载</a>`,
    `[下载](${link(attachment)}\\/download)`,
  ].join('\r\n')
  const raw = text(url => url)
  const result = duplicate(raw)
  assert.deepEqual(result, { content: text(mark), assetCount: 6, externalCount: 0 })
  assert.equal(result.content.replaceAll('\0', ''), raw)
})

test('跨文档的命名引用只标记已使用的定义，保留原始转义及普通文档链接', () => {
  const src = image.replace('doc-21', 'doc-7')
  const escaped = path + 'notes\\_1.pdf'
  const text = link => [
    '![图][预览] [查看大图][预览] [笔记][] [附件] [原文](/article/21)',
    '',
    `[预览]: <${link(image)}> "标题"`,
    `[预览]: ${attachment}`,
    `[笔记]: ${link(escaped)}\\#page=1 "attachment"`,
    `[附件]: ${link(src)}`,
    `[未用]: ${image}`,
  ].join('\n')
  const raw = text(url => url)
  assert.deepEqual(duplicate(raw), { content: text(mark), assetCount: 3, externalCount: 0 })
})

test('只统计保留原址的媒体、附件及本站其他资源，普通站外链接和内嵌数据不计数', () => {
  const other = 'https://cdn.example.test' + image
  const raw = [
    `![图片](${other}) ![同图](${other}#small) [站外](https://other.test${image})`,
    '<audio src="//cdn.example.test/song.mp3"></audio>',
    '<video src="v.mp4"></video>',
    '[讲义](https://example.test/notes.pdf "attachment")',
    `![封面](/api/assets/book-cover/1-ABC.${object}image.webp) ![图标](data:image/png;base64,YQ==)`,
    '![预览][图] [查看][图] [下载][附件] [友情链接][网站]',
    '',
    '[图]: https://example.test/preview.png',
    '[附件]: https://example.test/doc.pdf "attachment"',
    '[网站]: https://example.test/',
  ].join('\n')
  assert.deepEqual(duplicate(raw), { content: raw, assetCount: 0, externalCount: 7 })
})

test('跳过示例代码、注释和未使用的定义，不在普通文本中替换路径', () => {
  const sample = `![示例](${image}) <audio src="${attachment}"></audio>`
  const raw = [
    '~~~/md\n' + sample + '\n~~~',
    '    ' + sample,
    '`' + sample + '`',
    '<pre><code>' + sample + '</code></pre>',
    '<!--\n\n' + sample + '\n\n-->',
    '[未使用]: ' + image,
    '资源地址是 ' + image,
  ].join('\n\n')
  assert.deepEqual(duplicate(raw), { content: raw, assetCount: 0, externalCount: 0 })
})

test('发现非法站内地址或已有空字符时停止创建，避免悄悄保留源文档依赖', () => {
  const invalid = [
    'doc-21/' + Buffer.from(object + 'a.png').toString('base64url'),
    ...['0', '01', '9223372036854775808'].map(id => `doc-${id}/${object}a.png`),
    'doc-21/', 'doc-21/a.png', 'doc-21/%2e%2e/a.png', 'doc-21/..',
    ...['a/b', 'a%2Fb', '%5C', '%00', 'f%zz'].map(name => 'doc-21/' + object + name),
  ]
  for (const suffix of invalid) {
    const raw = `![图](${image}) [无法复制](/api/assets/${suffix})`
    assert.throws(() => duplicate(raw), /无效的站内文档资源地址/, suffix)
  }
  assert.throws(() => duplicate(`<img src="https://user@wiki.example.test${image}">`), /无效的站内文档资源地址/)
  assert.throws(() => duplicate('正文\0' + image), /空字符/)
})

test('尖括号自动链接与 GFM 裸链保留主机，仅显式链接替换完整地址', () => {
  const text = link => [
    `<${origin}${link(image)}?size=1#top> 和 ${origin}${link(attachment)}/download.`,
    `**${origin}${link(image)}** [${origin}${image}](${link(origin + attachment)})`,
    `[<${origin}${image}>](/article/21) [**${origin}${image}**](/article/21)`,
    `<https://cdn.example.test${image}> https://cdn.example.test${attachment}`,
    `<code>${origin}${image}</code> \`${origin}${image}\``,
    `[未使用]: ${origin}${image}`,
  ].join('\n\n')
  const raw = text(url => url)
  assert.deepEqual(duplicate(raw), { content: text(mark), assetCount: 2, externalCount: 0 })
})

test('图片和 source 的 srcset 各候选地址单独换址，保留描述符、外链、嵌入图和示例', () => {
  const large = path + 'large.webp'
  const text = link => [
    '<picture>',
    `  <source media="(min-width: 640px)" srcset="${link(image)}?crop=0,1 320w, ${link(large)} 640w">`,
    `  <img src="${link(image)}" SRCSET='data:image/png;base64,YQ== 1x,${link(origin + large)} 2x, https://cdn.example.test/p.png 3x'>`,
    '</picture>',
    `<img srcset="${link(image)}, ${link(large)} 2x" data-srcset="${attachment}">`,
    `<pre><img srcset="${attachment} 1x"></pre>`,
  ].join('\n')
  const raw = text(url => url)
  assert.deepEqual(duplicate(raw), { content: text(mark), assetCount: 2, externalCount: 1 })
})

test('常规粘贴和导入导出仍只处理原有的显式地址', () => {
  const raw = `<${origin}${image}> ${origin}${attachment}\n\n<img src="${image}" srcset="${path}large.webp 2x">`
  assert.deepEqual(documentLinks(raw).map(link => link.url), [image])
})
