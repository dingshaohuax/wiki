import assert from 'node:assert/strict'
import test from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { readDocuments } from '../src/components/importDocuments.ts'

const prefix = 'VcZND81vnV98goCThX4_3w_20261215-234501_'
const endpoint = '/api/documents/import/assets'
const object = name => prefix + encodeURIComponent(name)
const pending = index => '\0' + index + '\0'
const asset = (index, name) => '/api/assets/doc-' + pending(index) + '/' + object(name)

function archive(entries) {
  const files = Object.fromEntries(Object.entries(entries).map(([name, text]) => [name, strToU8(text)]))
  return new File([zipSync(files)], '本地资料.zip')
}

function noNetwork(t) {
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('不应查询或上传文件'))
  t.after(() => assert.equal(fetch.mock.callCount(), 0))
}

test('单篇 Markdown 保留原文和相对路径，不尝试读取本地附件', async t => {
  noNetwork(t)
  const content = '![图片](./图.png)\r\n[附件](文件.pdf "attachment")\n'
  for (const ext of ['md', 'MARKDOWN']) {
    assert.deepEqual(await readDocuments(new File([content], '单篇.' + ext)), {
      documents: [{ title: '单篇', content, parentIndex: null }], assetCount: 0, missing: [], resolveLinks: false,
    })
  }
  await assert.rejects(readDocuments(new File([new Uint8Array([255])], '无效.md')), /UTF-8/)
  await assert.rejects(readDocuments(new File(['a\0b'], '无效.md')), /空字符/)
})

test('README 和 index 合并为目录正文后，仍按源文件解析子目录、上级目录、章节互链及共享附件', async t => {
  const posts = [], progress = []
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const path = new URL(url, 'https://wiki.example.test')
    assert.equal(path.pathname, endpoint)
    if (path.searchParams.has('hash')) return Response.json({})
    assert.equal(method, 'POST')
    assert.equal(path.searchParams.get('filename'), body.name)
    posts.push([body.name, body.type, await body.text()])
    return Response.json({ url: '/api/assets/import/' + object(body.name) })
  })
  const file = archive({
    '手册/README.md': '![封面](./媒体/图%20%231.webp?v=1#大图)\n' +
      '[下载](../附件/示例&#32;1.pdf "attachment") [下一页](章节/index.md#说明)',
    '手册/章节/index.md': '[返回](../README.md)\n<img src="../媒体/图 %231.webp" width="80">\n' +
      '<audio controls><source src="../../附件/录音.mp3"></audio>',
    '手册/媒体/图 #1.webp': '封面',
    '媒体/图 #1.webp': '同名但目录不同',
    '附件/示例 1.pdf': 'PDF',
    '附件/录音.mp3': '声音',
    '手册/媒体/未使用.webp': '不用上传',
    '__MACOSX/手册/._README.md': '不生成额外文档',
  })
  const result = await readDocuments(file, message => progress.push(message))
  assert.deepEqual(posts, [
    ['图 #1.webp', 'image/webp', '封面'], ['示例 1.pdf', 'application/pdf', 'PDF'], ['录音.mp3', 'audio/mpeg', '声音'],
  ])
  assert.match(progress.at(-1), /3\/3/)
  assert.deepEqual(result, {
    documents: [
      {
        title: '手册', parentIndex: null,
        content: `![封面](${asset(0, '图 #1.webp')}?v=1#大图)\n` +
          `[下载](${asset(0, '示例 1.pdf')} "attachment") [下一页](/article/${pending(1)}#说明)`,
      },
      {
        title: '章节', parentIndex: 0,
        content: `[返回](/article/${pending(0)})\n<img src="${asset(1, '图 #1.webp')}" width="80">\n` +
          `<audio controls><source src="${asset(1, '录音.mp3')}"></audio>`,
      },
    ],
    assetCount: 3, missing: [], resolveLinks: true,
  })
})

test('图片原文件命中已有对象时直接绑定到新文档，复用转码后的文件名', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, endpoint + '?hash=VcZND81vnV98goCThX4_3w')
    return Response.json({ url: '/api/assets/import/' + object('原图.webp'), size: 10, contentType: 'image/webp' })
  })
  const result = await readDocuments(archive({ '笔记.md': '![图][a]\n\n[a]: photo.png', 'photo.png': 'photo' }))
  assert.equal(fetch.mock.callCount(), 1)
  assert.equal(result.documents[0].content, '![图][a]\n\n[a]: ' + asset(0, '原图.webp'))
})

test('保留外链、站内绝对地址、锚点和代码，缺失及越界资源按来源提示，不回退到同名文件', async t => {
  noNetwork(t)
  const missing = ['找不到.pdf', '../../a.pdf', '%2e%2e/%2e%2e/a.pdf', '..%2Fa.pdf', '..%5Ca.pdf', 'a%00.pdf']
  const content = [
    '![图](https://external.test/a.pdf) [外部](//cdn.test/a.pdf) ![图](data:image/png;base64,xxx)',
    '[站内](/api/assets/doc-1/key.pdf) [锚点](#目录) [查询](?v=1)',
    '`[代码](../a.pdf)`',
    '![缺失](找不到.pdf)',
    ...missing.map(url => '[附件](' + url + ')'),
  ].join('\n')
  const result = await readDocuments(archive({ '目录/README.md': content, 'a.pdf': '私有文件', '找不到.pdf': '同名' }))
  assert.deepEqual(result.documents, [{ title: '目录', content, parentIndex: null }])
  assert.deepEqual(result.missing, missing.map(url => '目录/README.md → ' + url))
  assert.equal(result.resolveLinks, false)
  assert.equal(result.assetCount, 0)
})

test('归一化后重复的附件或文档路径、目录穿越和无文档压缩包均在上传前报错', async t => {
  noNetwork(t)
  const doc = { '正文.md': '[附件](a.pdf)', 'a.pdf': 'PDF' }
  await assert.rejects(readDocuments(archive({ ...doc, './a.pdf': '另一个文件' })), /重复路径「a.pdf」/)
  await assert.rejects(readDocuments(archive({ ...doc, 'café.md': '', 'cafe\u0301.md': '' })), /重复路径/)
  await assert.rejects(readDocuments(archive({ ...doc, '目录/../a.pdf': '越界' })), /无效的文件路径/)
  await assert.rejects(readDocuments(archive({ 'a.pdf': 'PDF' })), /没有 Markdown/)
})

test('附件上传失败时给出包内路径和错误原因，并中止剩余文件处理', async t => {
  const file = archive({ '文档.md': '[附件](a/1.pdf) [附件](b.pdf)', 'a/1.pdf': 'first', 'b.pdf': 'second' })
  const fetch = t.mock.method(globalThis, 'fetch', async (_, options) => options.body
    ? Response.json({ detail: '存储不可用' }, { status: 503 }) : Response.json({}))
  await assert.rejects(readDocuments(file), /a\/1\.pdf.*存储不可用/)
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[1].body?.name), [undefined, '1.pdf'])
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(readDocuments(file, undefined, controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 2)
})

test('正文或引用附件损坏时在上传前拒绝整个包', async t => {
  noNetwork(t)
  for (const name of ['正文.md', '资料.txt']) {
    const bytes = zipSync({
      '正文.md': strToU8('正文内容 [一](first.txt) [附件](资料.txt)'),
      'first.txt': strToU8('first'),
      '资料.txt': strToU8('附件内容'),
    }, { level: 0 })
    const pos = Buffer.from(bytes).indexOf(name === '正文.md' ? '正文内容' : '附件内容')
    assert.ok(pos > 0)
    bytes[pos + 2] ^= 1
    await assert.rejects(readDocuments(new File([bytes], '资料.zip')), /校验失败/)
  }
})
