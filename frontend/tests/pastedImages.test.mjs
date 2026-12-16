import assert from 'node:assert/strict'
import test from 'node:test'
import { existingRichImages, resolveImages } from '../src/components/imageCopy.ts'
import { documentImageSource, findDocumentImages, replaceDocumentImages } from '../src/components/pastedImages.ts'

const origin = 'https://wiki.example.test'
const name = 'VcZND81vnV98goCThX4_3w_20261215-234501_%E7%A4%BA%E4%BE%8B%20%23%2B%25_%28100%25%29~.webp'
const source = '/api/assets/doc-123/' + name
const target = '/api/assets/doc-7/' + name
const other = '/api/assets/doc-4/other.png'
const find = text => findDocumentImages(text, 7, origin)
const copy = text => replaceDocumentImages(text, find(text), new Map([[source, target]]))

test('批量预检按地址去重，合并各批次中需要确认和无法核实的图片', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/documents/7/assets/copy')
    assert.equal(options.method, 'POST')
    const { urls } = JSON.parse(options.body)
    calls.push(urls.length)
    return Response.json({ images: urls.filter(src => src !== other).map(src => ({
      source: src, url: src.replace('doc-123', 'doc-7'), requiresConfirmation: src === source,
    })) })
  })
  const batch = Array.from({ length: 99 }, (_, n) => source + n)
  const result = await resolveImages(7, [...batch, other, source, other, source])
  assert.deepEqual(calls, [100, 1])
  assert.equal(result.requiresConfirmation, true)
  assert.deepEqual(result.visibilityHints, ['有 1 张图片的来源文档未公开。'])
  assert.match(result.notice, /1 张图片暂时无法核实/)
  assert.equal(result.replacements.get(source), target)
  assert.equal(result.replacements.has(other), false)
})

test('来源删除和移除都需要确认，区分云端缺失、查询失败与隐私提示', async t => {
  const removed = source.replace('doc-123', 'doc-8')
  const hidden = source.replace('doc-123', 'doc-9')
  const missing = source + '.lost'
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    images: [
      { source, url: target, requiresConfirmation: true, sourceState: 'deleted' },
      { source: removed, url: target, requiresConfirmation: true, sourceState: 'removed' },
      { source: hidden, url: target, requiresConfirmation: true },
    ],
    missingCount: 1,
  }))
  const result = await resolveImages(7, [source, removed, hidden, missing, other, source])
  assert.equal(result.deletedCount, 1)
  assert.equal(result.unmatchedCount, 1)
  assert.equal(result.requiresConfirmation, true)
  assert.deepEqual(result.visibilityHints, ['有 1 张图片的来源文档未公开。'])
  assert.match(result.notice, /找不到 1 张原图/)
  assert.match(result.notice, /1 张图片暂时无法核实/)
  assert.deepEqual([...result.replacements.keys()], [source, removed, hidden])
})

test('隐藏状态和地址匹配分别判断，旧接口也能辨认随上级隐藏的实际来源', async t => {
  const docs = [
    { id: 1, title: '上级', visible: false, parentId: null },
    { id: 123, title: '自在', visible: true, parentId: 1 },
  ]
  const image = { source, url: target, requiresConfirmation: true, sourceState: 'removed' }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ images: [image] }))
  const result = await resolveImages(7, [source], docs)
  assert.deepEqual(result.visibilityHints, ['图片地址指向的文档《自在》随上级隐藏。'])
  assert.equal(result.unmatchedCount, 1)
  assert.equal(result.deletedCount, 0)
  assert.equal(result.requiresConfirmation, true)
  // 服务器最新的状态优先于目录缓存。
  Object.assign(image, { sourceState: undefined, sourceTitle: '自在', sourceVisibility: 'hidden' })
  const hidden = await resolveImages(7, [source], docs)
  assert.deepEqual(hidden.visibilityHints, ['图片地址指向的文档《自在》已隐藏。'])
  assert.equal(hidden.unmatchedCount, 0)
  assert.equal(hidden.requiresConfirmation, true)
  image.sourceVisibility = 'private'
  assert.match((await resolveImages(7, [source])).visibilityHints[0], /属于私密手册/)
})

test('整篇转换只改原文图片地址，预检期间编辑过的正文不会被覆盖', t => {
  globalThis.location = { origin }
  t.after(() => { delete globalThis.location })
  const content = `段落\r\n\r\n<!-- 编辑注释 -->\n\n\n![图](${source})\n\n![共享][x]\n\n[x]: ${source}`
  let saved
  const editor = { isEditable: true, state: { doc: {} }, commands: { setContent: () => true } }
  const edit = existingRichImages(editor, { id: 7, content }, raw => { saved = raw })
  assert.deepEqual(edit.sources, [source])
  const urls = new Map([[source, target]])
  assert.equal(edit.apply(urls), true)
  assert.equal(saved, content.replace(source, target))
  editor.state.doc = {}
  assert.equal(edit.apply(urls), false)
})

test('仅转换获准复制的图片，保留相同地址的普通链接、标题、URL 后缀和混合换行', () => {
  const markdown = `🦊 [放大 ![图一](${source} "图片标题")](${source})\r\n` +
    `> ![图二](<${origin}${source}?v=1#view> '标题')\n\n` +
    `- ![图三](${other}) 和 ![图四](${source}#size)\r\n`
  const images = find(markdown)
  assert.deepEqual(images.map(image => image.source), [source, source, other, source])
  assert.deepEqual(images.map(({ from, to }) => markdown.slice(from, to)), [source, origin + source, other, source])
  assert.equal(copy(markdown), `🦊 [放大 ![图一](${target} "图片标题")](${source})\r\n` +
    `> ![图二](<${target}?v=1#view> '标题')\n\n` +
    `- ![图三](${other}) 和 ![图四](${target}#size)\r\n`)
  assert.equal(replaceDocumentImages(markdown, images, new Map()), markdown)
})

test('识别行内和块内图片，按属性定位 src，保留宽度、其他属性和注释', () => {
  const content = url => [
    `图一 <img src="${url}" alt="图一" width="33%" style="width: 33%" />`,
    '',
    `<IMG data-src="${source}" alt="src='${source}' >" SRC = '${url}' width="120">`,
    `![](${url})`,
    '',
    '<div>',
    `<!-- <img src="${source}" /> -->`,
    `<img width=160 src=${url} />`,
    '</div>',
  ].join('\n')
  assert.equal(find(content(source)).length, 4)
  assert.equal(copy(content(source)), content(target))
})

test('示例代码、注释、原文链接、附件和命名引用保持不变', () => {
  const image = `![例子](${source})`
  const html = `<img src="${source}" width="60" />`
  const text = [
    `\`${image} ${html}\``,
    `~~~md\n${image}\n${html}\n~~~`,
    `    ${image}\n    ${html}`,
    `<pre><code>${html} ${image}</code></pre>`,
    `正文 <code>${html}</code>。`,
    `<!--\n\n${html}\n${image}\n\n-->`,
    `正文 <!-- ${image} --> \n`,
    `\\${image}`,
    `<a href="${source}">链接</a> <img data-src="${source}">`,
    `${source} [下载](${source} "attachment") [原图](${source})`,
    `![图][共享] [原图][共享]\n\n[共享]: ${source}`,
  ].join('\n\n')
  assert.deepEqual(find(text), [])
  assert.equal(copy(text), text)
})

test('同源绝对地址与站内路径指向相同资源，忽略本篇、其他域、封面和无效路径', () => {
  for (const url of [source, origin + source, '//wiki.example.test' + source + '?v=3#size']) {
    assert.equal(documentImageSource(url, 7, origin), source)
  }
  for (const url of [
    target, origin + target, 'https://other.test' + source, 'http://wiki.example.test' + source,
    'https://wiki.example.test:444' + source, '//wiki.example.test.evil.test' + source,
    'https://user@wiki.example.test' + source, '/api/assets/book-cover/' + name,
    source + '/extra', source + '%2Fextra', source + '%', source + '%00', source + '%5C',
    source.replace('doc-123', 'doc-0123'), 'data:image/png;base64,abc',
  ]) {
    assert.equal(documentImageSource(url, 7, origin), null, url)
  }
})
