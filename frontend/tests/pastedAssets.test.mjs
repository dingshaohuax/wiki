import assert from 'node:assert/strict'
import test from 'node:test'
import { enableAssetCopy, existingRichAssets, hasDocumentAssets, resolveAssets, resolvePastedAssets, richAssetPaste } from '../src/components/assetCopy.ts'
import { saveDocumentSettings } from '../src/api/documentSettings.ts'
import { documentAssetSource, findDocumentAssets, replaceDocumentAssets } from '../src/components/pastedAssets.ts'

const origin = 'https://wiki.example.test'
const object = 'VcZND81vnV98goCThX4_3w_20261215-234501_'
const name = object + '%E7%A4%BA%E4%BE%8B%20%23%2B%25_%28100%25%29~.webp'
const source = '/api/assets/doc-123/' + name
const target = '/api/assets/doc-7/' + name
const other = '/api/assets/doc-4/' + object + 'other.png'
const images = (...sources) => sources.map(source => ({ source, kind: 'image' }))
const find = text => findDocumentAssets(text, 7, origin)
const copy = text => replaceDocumentAssets(text, find(text), new Map([[source, target]]))

test('混合粘贴按地址去重，一次预检汇总可复制的各类资源，保留普通链接和无法核实的附件', async t => {
  const [audio, video, file, missing] = ['song.mp3', 'intro.mp4', 'doc.pdf', 'lost.zip'].map(name => '/api/assets/doc-4/' + object + name)
  const raw = [
    `![图](${source}) ![再次出现](${source}#small)`,
    `<audio src="${audio}#t=8"></audio><video controls src="${video}"></video>`,
    `[说明](${file} "attachment") [普通链接](${file}) [资料](${missing} "attachment")`,
  ].join('\n\n')
  const requests = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push(url)
    if (url === '/api/admin/document-settings') return Response.json({ referenceAssets: false })
    const { urls } = JSON.parse(options.body)
    assert.deepEqual(urls, [source, audio, video, file, missing])
    return Response.json({ assets: urls.slice(0, -1).map(source => ({
      source, url: source.replace(/doc-\d+/, 'doc-7'), requiresConfirmation: source === file,
      sourceVisibility: source === file ? 'password' : 'public',
    })), missingCount: 1 })
  })
  const assets = find(raw)
  const result = await resolvePastedAssets(7, assets)
  assert.deepEqual(requests, ['/api/admin/document-settings', '/api/documents/7/assets/copy'])
  assert.deepEqual(result.counts, { image: 1, audio: 1, video: 1, attachment: 1 })
  assert.equal(result.requiresConfirmation, true)
  assert.match(result.visibilityHints[0], /需要密码访问/)
  assert.match(result.notice, /1 个原文件/)
  const rewritten = replaceDocumentAssets(raw, assets, result.replacements)
  assert.equal(rewritten, raw.replaceAll(source, target).replace(audio, result.replacements.get(audio))
    .replace(video, result.replacements.get(video)).replace(file, result.replacements.get(file)))
})

test('可视化复制单个音频、视频或附件时也会写入对应 Markdown', () => {
  let serialize
  enableAssetCopy({
    view: { setProps: props => { serialize = props.clipboardTextSerializer } },
    markdown: { serialize: ({ content }) => content[0].type },
  })
  function clipboard(name, attrs) {
    const node = { type: { name }, attrs, toJSON: () => ({ type: name, attrs }) }
    return serialize({ content: { descendants: visit => visit(node), content: [node] } })
  }
  for (const name of ['image', 'audio', 'video']) assert.equal(clipboard(name, { src: source }), name)
  assert.equal(clipboard('attachment', { url: source }), 'attachment')
  assert.equal(clipboard('link', { href: source }), '')
  assert.equal(clipboard('audio', { src: 'https://example.com/song.mp3' }), '')
})

test('含图片的选区只保留完整选中的容器，局部复制不带外层 ID', () => {
  let serialize
  enableAssetCopy({
    view: { setProps: props => { serialize = props.clipboardTextSerializer } },
    markdown: { serialize: ({ content }) => content.map(node => node.type) },
  })
  const picture = { type: { name: 'image' }, attrs: { src: source }, toJSON: () => ({ type: 'image' }) }
  const block = { type: { name: 'customContainer' }, content: { content: [picture] }, toJSON: () => ({ type: 'customContainer' }) }
  const selection = (openStart, openEnd, ...content) =>
    serialize({ content: { descendants: visit => visit(picture), content }, openStart, openEnd })
  assert.deepEqual(selection(0, 0, block), ['customContainer'])
  assert.deepEqual(selection(2, 2, block), ['image'])
  assert.deepEqual(selection(2, 1, block, block, block), ['image', 'customContainer', 'image'])
})

test('含图片的 Markdown 容器转存后通过编辑器原生粘贴，普通图片仍内联插入', t => {
  globalThis.location = { origin }
  t.after(() => { delete globalThis.location })
  const image = `![图](${source}#detail)`
  const block = `::::secret{id="id1"}\n${image}\n::::`
  const selection = { $from: { parent: { type: { spec: {} } }, marks: () => [] }, eq: () => true }
  const editor = {
    isEditable: true, state: { doc: {}, selection },
    markdown: { parse: text => ({ content: [text.startsWith('::::')
      ? { type: 'customContainer' } : { type: 'paragraph', content: [{ type: 'image' }] }] }) },
    view: { pasteText(text) { assert.equal(text, block.replace(source, target)); return true } },
    commands: { insertContent(content) { assert.deepEqual(content, [{ type: 'image' }]); return true } },
  }
  for (const text of [block, image]) {
    const paste = richAssetPaste(editor, 7, { getData: type => type === 'text/plain' ? text : '' })
    assert.equal(paste.apply(new Map([[source, target]])), true)
  }
})

test('跨文档粘贴跟随已保存的设置，引用跳过预检，手动转换仍需确认', async t => {
  let referenceAssets = false
  let checks = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/admin/document-settings') {
      if (options.method === 'PUT') referenceAssets = JSON.parse(options.body).referenceAssets
      return Response.json({ referenceAssets })
    }
    assert.equal(url, '/api/documents/7/assets/copy')
    checks++
    return Response.json({ assets: [{ source, url: target, sourceVisibility: 'password', requiresConfirmation: true }], missingCount: 0 })
  })
  const paste = () => resolvePastedAssets(7, images(source))
  assert.equal((await paste()).requiresConfirmation, true)
  await saveDocumentSettings({ referenceAssets: true })
  assert.deepEqual(await paste(), { reference: true, notice: '' })
  assert.equal(checks, 1)
  assert.equal((await resolveAssets(7, images(source))).requiresConfirmation, true)
  // 另一窗口改回复制，下一次粘贴就使用新设置。
  referenceAssets = false
  assert.equal((await paste()).replacements.get(source), target)
  assert.equal(checks, 3)
})

test('文档设置读取失败或缺少布尔值时保留原引用并提示，不发起复制', async t => {
  const calls = []
  const responses = [Response.json({}, { status: 500 }), Response.json({}), Response.json({ referenceAssets: 0 })]
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url)
    return responses.shift()
  })
  for (let i = 0; i < 3; i++) {
    const result = await resolvePastedAssets(7, images(source))
    assert.equal(result.reference, true)
    assert.match(result.notice, /已保留原引用/)
  }
  assert.deepEqual(calls, Array(3).fill('/api/admin/document-settings'))
})

test('批量预检按地址去重，合并各批次中需要确认和无法核实的图片', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/documents/7/assets/copy')
    assert.equal(options.method, 'POST')
    const { urls } = JSON.parse(options.body)
    calls.push(urls.length)
    return Response.json({ assets: urls.filter(src => src !== other).map(src => ({
      source: src, url: src.replace('doc-123', 'doc-7'), requiresConfirmation: src === source,
      sourceVisibility: src === source ? 'password' : undefined,
    })), missingCount: 0 })
  })
  const batch = Array.from({ length: 99 }, (_, n) => source + n)
  const result = await resolveAssets(7, images(...batch, other, source, other, source))
  assert.deepEqual(calls, [100, 1])
  assert.equal(result.requiresConfirmation, true)
  assert.deepEqual(result.visibilityHints, ['有 1 项资源的来源文档需要密码访问。'])
  assert.match(result.notice, /1 项资源暂时无法核实/)
  assert.equal(result.replacements.get(source), target)
  assert.equal(result.replacements.has(other), false)
})

test('来源删除和移除都需要确认，区分云端缺失、查询失败与隐私提示', async t => {
  const removed = source.replace('doc-123', 'doc-8')
  const hidden = source.replace('doc-123', 'doc-9')
  const missing = source + '.lost'
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    assets: [
      { source, url: target, requiresConfirmation: true, sourceState: 'deleted' },
      { source: removed, url: target, requiresConfirmation: true, sourceState: 'removed', sourceVisibility: 'public' },
      { source: hidden, url: target, requiresConfirmation: true, sourceVisibility: 'hidden' },
    ],
    missingCount: 1,
  }))
  const result = await resolveAssets(7, images(source, removed, hidden, missing, other, source))
  assert.equal(result.deletedCount, 1)
  assert.equal(result.unmatchedCount, 1)
  assert.equal(result.requiresConfirmation, true)
  assert.deepEqual(result.visibilityHints, ['有 1 项资源的来源文档已隐藏。'])
  assert.match(result.notice, /找不到 1 个原文件/)
  assert.match(result.notice, /1 项资源暂时无法核实/)
  assert.deepEqual([...result.replacements.keys()], [source, removed, hidden])
})

test('预检按资源实际来源区分上级隐藏、直接隐藏和私密手册，不混淆地址移除状态', async t => {
  const asset = {
    source, url: target, requiresConfirmation: true, sourceState: 'removed',
    sourceTitle: '自在', sourceVisibility: 'ancestorHidden',
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ assets: [asset], missingCount: 0 }))
  const result = await resolveAssets(7, images(source))
  assert.deepEqual(result.visibilityHints, ['资源地址指向的文档《自在》随上级隐藏。'])
  assert.equal(result.unmatchedCount, 1)
  assert.equal(result.deletedCount, 0)
  assert.equal(result.requiresConfirmation, true)
  Object.assign(asset, { sourceState: undefined, sourceVisibility: 'hidden' })
  const hidden = await resolveAssets(7, images(source))
  assert.deepEqual(hidden.visibilityHints, ['资源地址指向的文档《自在》已隐藏。'])
  assert.equal(hidden.unmatchedCount, 0)
  assert.equal(hidden.requiresConfirmation, true)
  asset.sourceVisibility = 'private'
  assert.match((await resolveAssets(7, images(source))).visibilityHints[0], /属于私密手册/)
})

test('整篇转换只改原文图片地址，预检期间编辑过的正文不会被覆盖', t => {
  globalThis.location = { origin }
  t.after(() => { delete globalThis.location })
  const content = `段落\r\n\r\n<!-- 编辑注释 -->\n\n\n![图](${source})\n\n![共享][x]\n\n[x]: ${source}`
  let saved
  const editor = { isEditable: true, state: { doc: {} } }
  const edit = existingRichAssets(editor, { id: 7, content }, raw => { saved = raw; return true })
  assert.deepEqual(edit.sources, find(content))
  const urls = new Map([[source, target]])
  assert.equal(edit.apply(urls), true)
  assert.equal(saved, content.replace(source, target))
  editor.state.doc = {}
  assert.equal(edit.apply(urls), false)
})

test('普通正文和各加密块独立换址，仅回传块 ID 和原格式正文', t => {
  globalThis.location = { origin }
  t.after(() => { delete globalThis.location })
  const editor = { isEditable: true, state: { doc: {} } }
  const first = 'ec25f80b-094d-4852-a534-1aff74b38d81'
  const second = 'ec25f80b-094d-4852-a534-1aff74b38d82'
  const refs = `:::secret{${first}}\r\n\r\n:::secret{${second}}`
  const image = `<!-- 备注 -->\r\n\r\n![图](${source}#detail)`
  const file = `[资料](${other} "attachment")`
  const article = { id: 7, content: refs, blocks: [
    { id: first, content: image, permission: 'password', password: 'private' },
    { id: second, content: file, permission: 'users', users: [{ id: 9 }] },
  ] }
  assert.equal(hasDocumentAssets(article, origin), true)
  assert.equal(hasDocumentAssets({ ...article, blocks: [] }, origin), false)
  const content = image + '\n\n' + refs
  assert.equal(hasDocumentAssets({ id: 7, content }, origin), true)
  const urls = new Map([[source, target], [other, other.replace('doc-4', 'doc-7')]])
  const edit = existingRichAssets(editor, { ...article, content }, (markdown, blocks) => {
    assert.equal(markdown, content.replace(source, target))
    assert.deepEqual(blocks, [
      { id: first, content: image.replace(source, target) },
      { id: second, content: file.replace(other, urls.get(other)) },
    ])
    return true
  })
  assert.deepEqual(edit.sources.map(asset => asset.source), [source, source, other])
  assert.equal(edit.apply(urls), true)
  assert.equal(existingRichAssets(editor, article, () => false).apply(urls), false)
  const incomplete = { ...article, blocks: [article.blocks[0], { id: second, permission: 'password' }] }
  assert.equal(existingRichAssets(editor, incomplete, assert.fail).apply(urls), false)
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
  assert.equal(replaceDocumentAssets(markdown, images, new Map()), markdown)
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

test('示例代码、注释、普通下载链接和命名引用保持不变', () => {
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
    `${source} [下载](${source} "普通下载") [原图](${source})`,
    `![图][共享] [原图][共享]\n\n[共享]: ${source}`,
  ].join('\n\n')
  assert.deepEqual(find(text), [])
  assert.equal(copy(text), text)
})

test('同源绝对地址与站内路径指向相同资源，忽略本篇、其他域、封面和无效路径', () => {
  for (const url of [source, origin + source, '//wiki.example.test' + source + '?v=3#size']) {
    assert.equal(documentAssetSource(url, 7, origin), source)
  }
  for (const url of [
    target, origin + target, 'https://other.test' + source, 'http://wiki.example.test' + source,
    'https://wiki.example.test:444' + source, '//wiki.example.test.evil.test' + source,
    'https://user@wiki.example.test' + source, '/api/assets/book-cover/' + name,
    '/api/assets/doc-123/' + Buffer.from(object + 'a.png').toString('base64url'),
    source + '/extra', source + '%2Fextra', source + '%', source + '%00', source + '%5C',
    source.replace('doc-123', 'doc-0123'), 'data:image/png;base64,abc',
  ]) {
    assert.equal(documentAssetSource(url, 7, origin), null, url)
  }
})
