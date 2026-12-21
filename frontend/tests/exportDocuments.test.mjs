import assert from 'node:assert/strict'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { exportDocuments, readExportArticles } from '../src/components/exportDocuments.ts'
import { readDocuments } from '../src/components/importDocuments.ts'
import { articleForExport } from '../src/pages/documentTree.ts'

const origin = 'https://wiki.example.test'
const object = 'VcZND81vnV98goCThX4_3w_20261215-234501_'
const image = '/api/assets/doc-7/' + object + '%E5%9B%BE%20%23%2B%25_%28100%25%29.webp'
const asset = '/api/assets/doc-7/' + object + 'report.pdf'
const article = content => ({ title: '文档', id: 7, parentId: null, content })
const bytes = new Uint8Array([0, 7, 9, 255])
const binary = (body = bytes) => new Response(body, { headers: { 'Content-Type': 'application/octet-stream' } })

async function archive(docs, progress = () => {}, signal = new AbortController().signal) {
  const blob = await exportDocuments(docs, origin, progress, signal, { username: 'alice', path: 'guide' })
  assert.equal(blob.type, 'application/zip')
  return unzipSync(new Uint8Array(await blob.arrayBuffer()))
}

test('同名手册只改写当前作者的章节链接', async () => {
  const doc = { ...article('[我的](/alice/guide/start) [其他](/bob/guide/start)'), slug: 'start' }
  const files = await archive([doc])
  const path = encodeURIComponent('文档.md')
  assert.equal(strFromU8(files['文档.md']), `[我的](${path}) [其他](/bob/guide/start)`)
})

test('单篇导出保留格式、代码和外链，只下载同源站内附件并保留查询参数和锚点', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.cache, 'no-store')
    assert.equal(options.redirect, 'error')
    assert.equal(options.mode, 'same-origin')
    return binary()
  })
  const text = (src, pdf) => [
    `![图](<${src}?v=1#preview> "标题")`,
    `[资料](${pdf} "attachment")`,
    `<video src="${pdf}" poster="${src}?a=1&amp;b=2"></video>`,
    `[站外](https://external.test${asset})`,
    `![图](//external.test${image})`,
    `[站外](https://other@wiki.example.test${asset})`,
    `[封面](/api/assets/book-cover/1-ABC.${object}cover.webp)`,
    `\`![图](${image})\``,
    `~~~md\n[附件](${asset})\n~~~`,
  ].join('\r\n\r\n')
  const progress = []
  const files = await archive([article(text(origin + image, asset))], message => progress.push(message))
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [image + '/download', asset + '/download'])
  assert.match(progress.at(-1), /2\/2/)
  assert.deepEqual(Object.keys(files), ['文档.md', 'assets/1/图 #+%_(100%).webp', 'assets/2/report.pdf'])
  assert.deepEqual(files['assets/1/图 #+%_(100%).webp'], bytes)
  assert.equal(strFromU8(files['文档.md']), text('assets/1/%E5%9B%BE%20%23%2B%25_%28100%25%29.webp', 'assets/2/report.pdf'))
})

test('附件下载地址和预览地址只打包一次，保留查询参数和锚点', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => binary())
  const files = await archive([article(`[下载](${asset}/download?v=2#page=3) [预览](${asset})`)])
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [asset + '/download'])
  assert.equal(strFromU8(files['文档.md']), '[下载](assets/1/report.pdf?v=2#page=3) [预览](assets/1/report.pdf)')
})

test('跨章节附件只有在来源公开且正文仍引用该文件时才按公开导入', async t => {
  t.mock.method(globalThis, 'fetch', async url => url === asset + '/download' ? binary() :
    Response.json({ url: asset.replace('/doc-7/', '/import/'), size: bytes.length, contentType: 'application/pdf' }))
  const ref = { ...article(`[引用](${asset})`), id: 8, visible: true }
  const source = { ...article(`[原件](${asset})`), title: '原件', visible: true }
  const parent = { ...article('上级'), id: 9, title: '上级', passwordProtected: true, visible: true }
  for (const [sources, hidden] of [
    [[source], false],
    [[{ ...source, visible: false }], true],
    [[{ ...source, passwordProtected: true }], true],
    [[parent, { ...source, parentId: 9 }], true],
    [[{ ...source, content: asset + '.bak' }], true],
    [[], true],
  ]) {
    const zip = await exportDocuments([ref, ...sources], origin, () => {}, new AbortController().signal)
    const { documents } = await readDocuments(new File([zip], '备份.zip'))
    assert.equal(!!documents[0].hidden, hidden, JSON.stringify(sources))
  }
})

test('章节导出按目录先序排列，数字链接、独立阅读和中文 Slug 转成相对路径', async t => {
  t.mock.method(globalThis, 'fetch', async () => binary())
  const chapters = [
    { ...article('[读子文档](/article/8?lang=zh#title)'), title: 'A #1' },
    { id: 8, parentId: 7, title: 'B', content: '[父](/alice/guide/7) [同级](/alice/guide/%E6%8C%87%E5%8D%97)' },
    { id: 9, parentId: 7, title: 'B', slug: '指南', content: '[下篇](' + origin + '/alice/guide/10)' },
    { id: 10, parentId: 9, title: 'C', content: `![图](${image}) [其它](/alice/other/10) [未导出](/article/11)` },
  ]
  const files = await archive(chapters)
  assert.deepEqual(Object.keys(files), [
    'A #1-7.md', 'A #1-7/B-8.md', 'A #1-7/B-9.md', 'A #1-7/B-9/C-10.md', 'assets/1/图 #+%_(100%).webp',
  ])
  assert.equal(strFromU8(files['A #1-7.md']), '[读子文档](A%20%231-7/B-8.md?lang=zh#title)')
  assert.equal(strFromU8(files['A #1-7/B-8.md']), '[父](../A%20%231-7.md) [同级](B-9.md)')
  assert.equal(strFromU8(files['A #1-7/B-9.md']), '[下篇](B-9/C-10.md)')
  assert.equal(strFromU8(files['A #1-7/B-9/C-10.md']),
    '![图](../../assets/1/%E5%9B%BE%20%23%2B%25_%28100%25%29.webp) [其它](/alice/other/10) [未导出](/article/11)')
})

test('拒绝整体编码的对象名，不发起下载', async t => {
  const encodedURL = '/api/assets/doc-8/' + Buffer.from(object + 'report.pdf').toString('base64url')
  const fetch = t.mock.method(globalThis, 'fetch', async () => binary())
  await assert.rejects(archive([article(`[报告](${encodedURL})`)]), /附件地址无效/)
  assert.equal(fetch.mock.callCount(), 0)
})

test('同一云端对象只打包一次，文档权限各自校验，同名文件和 Markdown 附件不互相覆盖', async t => {
  const shared = asset.replace('doc-7', 'doc-8')
  const other = asset.replace('234501', '234502')
  const note = asset.replace('report.pdf', 'README.md')
  const fetch = t.mock.method(globalThis, 'fetch', async url => binary(url === other + '/download' ? 'other' : bytes))
  const source = `[报告](${asset}) [同一份](${shared}) [另一个](${other}) [附件](${note} "attachment")`
  const files = await archive([{ ...article(source), title: 'A/B\\C:D' }])
  assert.deepEqual(fetch.mock.calls.map(c => c.arguments[0]), [asset, shared, other, note].map(p => p + '/download'))
  assert.equal(strFromU8(files['A_B_C_D.md']),
    '[报告](assets/1/report.pdf) [同一份](assets/1/report.pdf) [另一个](assets/2/report.pdf) [附件](assets/3/README.md "attachment")')
  assert.deepEqual(files['assets/1/report.pdf'], bytes)
  assert.equal(strFromU8(files['assets/2/report.pdf']), 'other')
  assert.deepEqual(files['assets/3/README.md'], bytes)
  assert.equal(Object.keys(files).length, 4)
})

test('权限不同的链接必须分别授权，服务端拒绝、返回网页或空文件时不导出残缺包', async t => {
  const second = asset.replace('doc-7', 'doc-8')
  const replies = [new Response(null, { status: 404 }), new Response('<html>error</html>'), binary('')]
  t.mock.method(globalThis, 'fetch', async url => url === asset + '/download' ? binary() : replies.shift())
  for (let i = 0; i < 3; ++i) {
    await assert.rejects(archive([article(`[a](${asset}) [b](${second})`)]), /无法下载附件「report.pdf」/)
  }
})

test('用户取消时中止下载，超过文档数量或目录深度时提前退出', async t => {
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    controller.abort()
    signal.throwIfAborted()
  })
  await assert.rejects(archive([article(`[a](${asset}) [b](${image})`)], undefined, controller.signal), { name: 'AbortError' })
  await assert.rejects(archive(Array(1001).fill(article(''))), /1,000/)
  const deep = Array.from({ length: 65 }, (_, i) => ({ ...article(''), id: i + 1, parentId: i }))
  await assert.rejects(archive(deep), /目录过深/)
  assert.equal(fetch.mock.callCount(), 1)
})

test('ZIP 往返保留中文标题、章节互链、共享图片和附件卡片，导入时绑定新文档', async t => {
  const uploads = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === image + '/download') return binary()
    if (url === asset + '/download') return binary('PDF')
    if (url.startsWith('/api/documents/import/assets?hash=')) return Response.json({})
    assert.match(url, /^\/api\/documents\/import\/assets\?filename=/)
    const file = options.body
    uploads.push([file.name, file.type, new Uint8Array(await file.arrayBuffer())])
    const original = file.type === 'image/webp' ? image : asset
    return Response.json({ url: original.replace('/doc-7/', '/import/') })
  })
  const docs = [
    { ...article(`[查看](/article/8#简介)\n\n![图](${image})\n\n[资料](${asset})`), visible: true },
    { id: 8, parentId: 7, title: '示例 (1)', content: `<img src="${image}" width="120">\n\n[附件](${asset} "attachment")` },
  ]
  const blob = await exportDocuments(docs, origin, () => {}, new AbortController().signal)
  const result = await readDocuments(new File([blob], '全部章节.zip'))
  assert.deepEqual(uploads, [
    ['图 #+%_(100%).webp', 'image/webp', bytes],
    ['report.pdf', 'application/pdf', new TextEncoder().encode('PDF')],
  ])
  assert.deepEqual(result.missing, [])
  assert.equal(result.assetCount, 2)
  assert.ok(result.documents.every(doc => !doc.hidden))
  assert.deepEqual(result.documents.map(doc => [doc.title, doc.parentIndex]), [['文档', null], ['示例 (1)', 0]])
  const [parent, child] = result.documents.map(doc => doc.content.replace(/\0(\d+)\0/g, (_, n) => String(80 + Number(n))))
  assert.equal(parent, docs[0].content.replace('/article/8', '/article/81').replaceAll('doc-7', 'doc-80'))
  assert.equal(child, docs[1].content.replaceAll('doc-7', 'doc-81'))
})

test('整本导出使用移动后的层级和新 Slug，保留当前草稿及上级限制', async t => {
  const book = { username: 'alice', path: 'guide', visible: true }
  const draft = { ...article('尚未保存'), visible: true, slug: 'old' }
  const chapters = [
    { id: 8, title: '上级', parentId: null, visible: false },
    { id: 7, title: '旧标题', parentId: 8, visible: true, slug: 'new' },
  ]
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/books/guide?username=alice') return Response.json({ book, documents: chapters })
    assert.equal(url, '/api/documents/8')
    return Response.json({ ...chapters[0], content: '[下级](/alice/guide/new)' })
  })
  const { signal } = new AbortController()
  const current = articleForExport(chapters[1], draft)
  const docs = await readExportArticles(current, { book, chapters, restricted: true }, () => {}, signal)
  const zip = await exportDocuments(docs, origin, () => {}, signal, book)
  const { documents } = await readDocuments(new File([zip], '整本.zip'))
  assert.equal(fetch.mock.callCount(), 2)
  assert.deepEqual(documents, [
    { title: '上级', parentIndex: null, hidden: true, content: '[下级](/article/\x001\x00)' },
    { title: '文档', parentIndex: 0, content: '尚未保存' },
  ])
  const [single] = await readExportArticles(current, { book, restricted: true }, () => {}, signal)
  assert.equal(single.visible, false)
  assert.equal(single.slug, 'new')
})

test('旧窗口导出保留草稿，按最新的当前章、上级和手册权限隐藏', async t => {
  const book = { id: 1, username: 'alice', path: 'guide', visible: true }
  const parent = { ...article('上级'), bookId: 1, visible: true }
  const child = { ...parent, id: 8, parentId: 7, title: '子章' }
  const chapters = [parent, child]
  const draft = articleForExport(child, { ...child, visible: false, content: '隐藏后编辑的草稿' })
  const manual = { book, documents: [parent, { ...child, visible: false }] }
  t.mock.method(globalThis, 'fetch', async url => {
    if (url === '/api/documents/7') return Response.json(parent)
    assert.equal(url, '/api/books/guide?username=alice')
    return Response.json(manual)
  })
  const { signal } = new AbortController()
  const read = chapters => readExportArticles(draft, { book, chapters, restricted: false }, () => {}, signal)
  const zip = await exportDocuments(await read(chapters), origin, () => {}, signal, book)
  const { documents } = await readDocuments(new File([zip], '整本.zip'))
  assert.equal(documents[1].content, '隐藏后编辑的草稿')
  assert.equal(documents[1].hidden, true)
  manual.documents = [{ ...parent, passwordProtected: true }, child]
  assert.equal((await read())[0].visible, false)
  manual.documents = chapters
  manual.book = { ...book, visible: false }
  assert.equal((await read(chapters))[0].visible, false)
  manual.documents = [parent, { ...child, parentId: null }]
  await assert.rejects(read(chapters), /目录已变更/)
})

test('读取其他章节时发现父级已变化，停止导出以免丢失继承权限', async t => {
  const draft = { ...article('上级'), visible: false }
  const child = { id: 8, parentId: 7, title: '章节', visible: true }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...child, parentId: 9, content: '正文' }))
  const options = { chapters: [draft, child], restricted: true }
  await assert.rejects(readExportArticles(draft, options, () => {}, new AbortController().signal), /目录已变更/)
})

test('顶层章节移到其他手册或成为独立文档后，旧目录不能导出新正文', async t => {
  const draft = { ...article('草稿'), bookId: 1, visible: true }
  const leaf = { ...draft, id: 8, title: '其他章节' }
  const options = { chapters: [draft, leaf], restricted: false }
  const { signal } = new AbortController()
  for (const bookId of [2, 0]) {
    const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...leaf, bookId, content: '移走后写入的正文' }))
    await assert.rejects(readExportArticles(draft, options, () => {}, signal), /目录已变更/)
    fetch.mock.restore()
  }
})

test('重命名 ZIP 后仍恢复原标题，隐藏和密码文档都按隐藏导入', async () => {
  const items = [
    { ...article('公开'), title: 'A/B-3', visible: true },
    { ...article('隐藏'), title: 'A:B', id: 8, parentId: 7, visible: false },
    { ...article('密码'), title: '历史纪录', id: 9, passwordProtected: true },
  ]
  const zip = await exportDocuments(items, origin, () => {}, new AbortController().signal)
  const { documents } = await readDocuments(new File([zip], '备份改名.zip'))
  assert.deepEqual(documents, [
    { title: 'A/B-3', parentIndex: null, content: '公开' },
    { title: 'A:B', parentIndex: 0, content: '隐藏', hidden: true },
    { title: '历史纪录', parentIndex: null, content: '密码', hidden: true },
  ])
})

test('作为附件上传的 Markdown 保留文件名，往返时不会额外生成章节', async t => {
  const note = asset.replace('report.pdf', 'README.md')
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === note + '/download') return binary('附件正文')
    if (!options.body) return Response.json({})
    assert.equal(options.body.name, 'README.md')
    return Response.json({ url: note.replace('/doc-7/', '/import/') })
  })
  const doc = article('[下载](' + note + ' "attachment")')
  const zip = await exportDocuments([doc], origin, () => {}, new AbortController().signal)
  const { documents, assetCount } = await readDocuments(new File([zip], '文档.zip'))
  assert.equal(documents.length, 1)
  assert.equal(assetCount, 1)
  assert.equal(documents[0].content.replace(/\0[0-9]+\0/g, '7'), doc.content)
})

test('重导 WebP 同时提供当前文件指纹和原图指纹，服务端核对后直接复用', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    if (url === image + '/download') return binary()
    const query = new URL(url, origin).searchParams
    assert.equal(query.get('originalHash'), object.slice(0, 22))
    assert.notEqual(query.get('hash'), query.get('originalHash'))
    return Response.json({ url: image.replace('/doc-7/', '/import/'), size: bytes.length, contentType: 'image/webp' })
  })
  const doc = article('![](' + image + ')')
  const blob = await exportDocuments([doc], origin, () => {}, new AbortController().signal)
  const result = await readDocuments(new File([blob], 'reimport.zip'))
  assert.equal(result.documents[0].content.replace(/\0[0-9]+\0/g, '7'), doc.content)
  assert.equal(fetch.mock.callCount(), 2)
})
