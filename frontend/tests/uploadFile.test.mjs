import assert from 'node:assert/strict'
import test from 'node:test'
import { coverInput, externalAssetURL, isSvgCover, previewCover, StorageQuotaError, transferAsset, uploadFile } from '../src/api/upload.ts'

const path = '/api/documents/7/assets'
const hash = 'VcZND81vnV98goCThX4_3w' // SHA-256("photo") 的前 16 字节
const prefix = hash + '_20261215-234501_'
const object = prefix + '%E7%A4%BA%E4%BE%8B%20%23%2B%25_%28100%25%29~.webp'
const asset = { url: '/api/assets/doc-7/' + object, size: 12, contentType: 'image/webp' }
const photo = name => new File(['photo'], name, { type: 'image/jpeg' })
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>'
const signal = () => new AbortController().signal

test('上传超额时使用服务端返回的剩余容量和实际大小，不触发用户名冲突提示', async t => {
  const file = new File([svg], 'avatar.svg', { type: 'image/svg+xml' })
  const problem = { detail: '个人存储空间不足', code: 'storage_quota_exceeded', remainingBytes: 0, requiredBytes: file.size }
  t.mock.method(globalThis, 'fetch', async (_, init) => init.body ? Response.json(problem, { status: 409 }) : Response.json({}))
  for (const target of [7, 'profile-avatar']) {
    await assert.rejects(uploadFile(target, file, signal()), error => {
      assert.ok(error instanceof StorageQuotaError)
      assert.equal(error.message, problem.detail)
      assert.equal(error.remainingBytes, 0)
      assert.equal(error.requiredBytes, file.size)
      assert.equal(error.status, undefined)
      return true
    })
  }
})

test('普通冲突、旧版响应和无效容量信息沿用原始错误提示', async t => {
  const file = new File(['abc'], 'notes.txt', { type: 'text/plain' })
  const problem = { detail: '上传失败', code: 'storage_quota_exceeded', remainingBytes: 1, requiredBytes: 3 }
  const replies = [
    [409, { detail: problem.detail }], [409, { ...problem, code: 'other' }], [503, problem],
    [409, { ...problem, remainingBytes: -1 }], [409, { ...problem, requiredBytes: 1 }],
    [409, { ...problem, requiredBytes: '3' }],
  ]
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    if (!init.body) return Response.json({})
    const [status, body] = replies.shift()
    return Response.json(body, { status })
  })
  while (replies.length) {
    await assert.rejects(uploadFile(7, file, signal()), error => error.constructor === Error && error.message === problem.detail)
  }
})

test('外链转存排除本站、相对地址、临时链接、带凭据和非标准端口的地址', () => {
  const origin = 'https://wiki.example'
  for (const src of [
    asset.url, origin + asset.url, '//wiki.example/api/assets/doc-2/x', 'images/local.png', '#anchor',
    'blob:https://cdn.example/file', 'data:image/gif;base64,abc', 'ftp://cdn.example/file',
    'https://user:pass@cdn.example/file', 'https://cdn.example:8080/file', 'https://localhost/a',
    'https://invalid host/image', 'https://cdn.example/\n', 'https://cdn.example/\\bad', '///outside',
  ]) assert.equal(externalAssetURL(src, origin), null, src)
  assert.equal(externalAssetURL('//cdn.example/image.png', origin).href, 'https://cdn.example/image.png')
  assert.equal(externalAssetURL('http://cdn.example:80' + asset.url, origin).origin, 'http://cdn.example')
})

test('点击转存时仅向本站提交下载地址，去掉临时签名并保留播放时间', async t => {
  const url = 'https://cdn.example/play?key=secret&x=1'
  const source = new URL(url + '#t=10,20')
  const controller = new AbortController()
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    assert.equal(path, '/api/documents/7/assets/external')
    assert.equal(init.method, 'POST')
    assert.equal(init.signal, controller.signal)
    assert.deepEqual(JSON.parse(init.body), { url, kind: 'video' })
    return Response.json(asset, { status: 201 })
  })
  assert.equal(await transferAsset(7, 'video', source, controller.signal), asset.url + '#t=10,20')
})

test('转存失败、取消或返回其他文档的地址都不能写回正文', async t => {
  const source = new URL('https://cdn.example/file.png')
  const replies = [Response.json({ detail: '资源过大' }, { status: 413 }),
    Response.json({ url: asset.url.replace('doc-7', 'doc-8') }), Response.json(asset)]
  t.mock.method(globalThis, 'fetch', async () => replies.shift())
  await assert.rejects(transferAsset(7, 'image', source, signal()), /资源过大/)
  await assert.rejects(transferAsset(7, 'image', source, signal()), /有效的站内地址/)
  const controller = new AbortController()
  const result = transferAsset(7, 'image', source, controller.signal)
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
})

test('命中原文件时无需解码，使用当前文件名和已存储图片的元数据', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `${path}?hash=${hash}`)
    assert.equal(options.cache, 'no-store')
    assert.equal(options.body, undefined)
    return Response.json(asset)
  })
  assert.deepEqual(await uploadFile(7, photo('new.name.JPG'), signal()), {
    url: asset.url, file: { name: 'new.name.webp', size: 12, type: 'image/webp' },
  })
  assert.equal(fetch.mock.callCount(), 1)
})

test('未命中后才转码，上传 WebP 并附带原始文件哈希', async t => {
  const events = []
  globalThis.Image = class {
    naturalWidth = 10
    naturalHeight = 10
    async decode() { events.push('decode') }
  }
  globalThis.document = { createElement: () => ({
    getContext: () => ({ drawImage() {} }),
    toBlob: (cb, type) => cb(new Blob(['webp'], { type })),
  }) }
  t.after(() => { delete globalThis.Image; delete globalThis.document })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!options.body) {
      events.push('lookup')
      assert.equal(url, `${path}?hash=${hash}`)
      return Response.json({})
    }
    events.push('upload')
    assert.equal(url, `${path}?filename=new.webp&sourceHash=${hash}`)
    assert.equal(options.method, 'POST')
    assert.equal(options.headers['Content-Type'], 'image/webp')
    assert.equal(await options.body.text(), 'webp')
    return Response.json({ url: asset.url })
  })
  const result = await uploadFile(7, photo('new.jpg'), signal())
  assert.deepEqual(events, ['lookup', 'decode', 'upload'])
  assert.equal(result.url, asset.url)
  assert.deepEqual(result.file, { name: 'new.webp', size: 4, type: 'image/webp' })
})

test('查询失败或响应不完整时不上传，重试原样发送未转码的附件', async t => {
  const file = new File(['abc'], 'a.txt', { type: 'text/plain' })
  const replies = [Response.json({ detail: '存储不可用' }, { status: 502 }), Response.json({ url: asset.url }), Response.json({})]
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (replies.length) {
      assert.equal(url, path + '?hash=ungWv48Bz-pBQUDeXa4iIw')
      return replies.shift()
    }
    assert.equal(url, path + '?filename=a.txt')
    assert.equal(options.body, file)
    return Response.json({ url: '/api/assets/doc-7/ungWv48Bz-pBQUDeXa4iIw_20261215-234501_a.txt' })
  })
  await assert.rejects(uploadFile(7, file, signal()), /存储不可用/)
  await assert.rejects(uploadFile(7, file, signal()), /查询已有附件失败/)
  await uploadFile(7, file, signal())
  assert.equal(fetch.mock.callCount(), 4)
})

test('同一文档并发插入共用请求，单独取消不影响其他插入', async t => {
  const pending = Promise.withResolvers()
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url.startsWith('/api/documents/8/')) return Response.json({ ...asset, url: '/api/assets/doc-8/' + object })
    await pending.promise
    assert.equal(options.signal.aborted, false)
    return Response.json(asset)
  })
  const first = uploadFile(7, photo('a.jpg'), controller.signal)
  const second = uploadFile(7, photo('b.jpg'), signal())
  // 哈希按顺序计算，另一份文档的预查完成时，前两次已进入同一个请求。
  await uploadFile(8, photo('c.jpg'), signal())
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  pending.resolve()
  assert.equal((await second).file.name, 'b.webp')
  assert.equal(fetch.mock.callCount(), 2)
})

test('取消最后一次插入时中止预查，网络故障也可以继续重试', async t => {
  const started = Promise.withResolvers()
  const controller = new AbortController()
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, `${path}?hash=${hash}`)
    started.resolve(options.signal)
    return new Promise((_, reject) => {
      options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true })
    })
  })
  const first = uploadFile(7, photo('a.jpg'), controller.signal)
  const requestSignal = await started.promise
  controller.abort()
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(requestSignal.aborted, true)
  fetch.mock.mockImplementation(async () => { throw new TypeError('Failed to fetch') })
  await assert.rejects(uploadFile(7, photo('b.jpg'), signal()), /查询已有附件失败/)
  fetch.mock.mockImplementation(async () => Response.json(asset))
  assert.equal((await uploadFile(7, photo('c.jpg'), signal())).url, asset.url)
  assert.equal(fetch.mock.callCount(), 3)
})

test('无 Web Crypto 时跳过预查，沿用原来的上传请求', async t => {
  t.mock.getter(globalThis, 'crypto', () => ({}))
  const file = new File(['photo'], 'original.webp', { type: 'image/webp' })
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, path + '?filename=original.webp')
    assert.equal(options.method, 'POST')
    assert.equal(options.body, file)
    return Response.json({ url: asset.url })
  })
  assert.equal((await uploadFile(7, file, signal())).url, asset.url)
})

test('相同图片作为手册或分类封面时，每次单独取得受保护的链接', async t => {
  const pending = Promise.withResolvers()
  let sequence = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.cache, 'no-store')
    const target = url.split('/')[3].split('?')[0]
    assert.equal(url, `/api/assets/${target}?hash=${hash}`)
    const token = '1-' + 'ABC'[sequence++]
    if (target === 'book-cover') await pending.promise
    return Response.json({ ...asset, url: `/api/assets/${target}/${token}.${object}` })
  })
  const first = uploadFile('book-cover', photo('first.jpg'), signal())
  const second = uploadFile('book-cover', photo('second.jpg'), signal())
  const category = await uploadFile('category-cover', photo('category.jpg'), signal())
  pending.resolve()
  assert.equal((await first).url, '/api/assets/book-cover/1-A.' + object)
  assert.equal((await second).url, '/api/assets/book-cover/1-B.' + object)
  assert.equal(category.url, '/api/assets/category-cover/1-C.' + object)
})

test('站点图标和个人横幅按各自用途查重，不能互换引用或上传普通附件', async t => {
  let scope = 'site-icon'
  const lookup = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, `/api/assets/${scope}?hash=${hash}`)
    return Response.json({ ...asset, url: `/api/assets/${scope}/1-TOKEN.${object}` })
  })
  for (scope of ['site-icon', 'profile-banner']) {
    await assert.rejects(uploadFile(scope, new File(['test'], 'x.txt'), signal()), /JPG/)
    const result = await uploadFile(scope, photo('site.jpg'), signal())
    assert.equal(result.url, `/api/assets/${scope}/1-TOKEN.${object}`)
  }
  assert.equal(lookup.mock.callCount(), 2)
  lookup.mock.mockImplementation(async () => Response.json({ ...asset, url: '/api/assets/profile-banner/1-TOKEN.' + object }))
  await assert.rejects(uploadFile('site-icon', photo('icon.jpg'), signal()), /站内地址/)
})

test('本地预览和已保存的 SVG 封面使用相同的显示方式，忽略网址参数和片段', () => {
  assert.equal(isSvgCover('/api/assets/book-cover/1-TOKEN.' + prefix + 'python.svg'), true)
  assert.equal(isSvgCover('https://example.org/icon.SVG?v=1#logo'), true)
  assert.equal(isSvgCover('https://example.org/cover.png?name=logo.svg'), false)
  assert.equal(isSvgCover(''), false)
  assert.equal(isSvgCover(new File([svg], 'icon', { type: 'image/svg+xml' })), true)
  assert.equal(isSvgCover(photo('photo.jpg')), false)
})

test('封面选择器接受 SVG，预览仅有 viewBox 的文件时补全缺失的图片类型', async () => {
  const accept = coverInput.accept.split(',')
  assert.ok(accept.includes('image/svg+xml') && accept.includes('.svg'))
  for (const type of ['image/svg+xml', '', 'application/octet-stream']) {
    const file = new File([svg], 'logo.SVG', { type })
    assert.equal(isSvgCover(file), true)
    const preview = previewCover(file)
    assert.equal(preview.file, file)
    try {
      const response = await fetch(preview.src)
      assert.equal(response.headers.get('Content-Type'), 'image/svg+xml')
      assert.equal(await response.text(), svg)
    } finally {
      URL.revokeObjectURL(preview.src)
    }
  }
  assert.equal(previewCover(new File([svg], 'logo.svg', { type: 'text/html' })), undefined)
})

test('手册、分类、站点图标、横幅、正文和导入的 SVG 都原样上传，无需位图解码或转码', async t => {
  const fetch = t.mock.method(globalThis, 'fetch')
  for (const target of ['book-cover', 'category-cover', 'site-icon', 'profile-banner', 7, 'import']) {
    const cover = target !== 7 && target !== 'import'
    const path = cover ? '/api/assets/' + target : `/api/documents/${target}/assets`
    const scope = target === 7 ? 'doc-7' : target
    const url = `/api/assets/${scope}/${cover ? '1-TOKEN.' : ''}${prefix}logo.svg`
    for (const type of ['image/svg+xml', '', 'application/octet-stream']) {
      const file = new File([svg], 'logo.svg', { type })
      fetch.mock.mockImplementation(async (request, options) => {
        if (!options.body) return Response.json({})
        assert.equal(request, path + '?filename=logo.svg')
        assert.equal(options.headers['Content-Type'], 'image/svg+xml')
        assert.equal(options.body, file)
        return Response.json({ url })
      })
      assert.deepEqual(await uploadFile(target, file, signal()), {
        url, file: { name: file.name, size: file.size, type: 'image/svg+xml' },
      })
    }
  }
})

test('封面未命中时按用途上传，校验原样保留的图片像素并清理预览地址', async t => {
  let height = 4001
  globalThis.Image = class {
    naturalWidth = 5000
    naturalHeight = height
    async decode() {}
  }
  t.after(() => { delete globalThis.Image })
  const revoke = t.mock.method(URL, 'revokeObjectURL')
  const file = new File(['photo'], 'cover.gif', { type: 'image/gif' })
  const cover = { url: '/api/assets/category-cover/2-CURRENT.' + prefix + 'cover.gif', size: file.size, contentType: file.type }
  const fetch = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!options.body) {
      assert.equal(url, `/api/assets/category-cover?hash=${hash}`)
      return Response.json({})
    }
    assert.equal(url, '/api/assets/category-cover?filename=cover.gif')
    assert.equal(options.body, file)
    return Response.json(cover)
  })
  await assert.rejects(uploadFile('category-cover', file, signal()), /2000 万像素/)
  assert.equal(fetch.mock.callCount(), 1)
  height = 4000
  assert.equal((await uploadFile('category-cover', file, signal())).url, cover.url)
  assert.equal(revoke.mock.callCount(), 2)
})

test('封面的格式和体积限制不影响文档附件', async t => {
  const pdf = new File(['pdf'], 'x.pdf', { type: 'application/pdf' })
  const large = new File([new Uint8Array(5 * 1024 * 1024 + 1)], 'x.webp', { type: 'image/webp' })
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json({ ...asset, size: large.size }))
  await assert.rejects(uploadFile('book-cover', pdf, signal()), /JPG/)
  await assert.rejects(uploadFile('book-cover', large, signal()), /5 MiB/)
  await assert.rejects(uploadFile('profile-banner', new File([large], 'large.svg'), signal()), /5 MiB/)
  assert.equal(fetch.mock.callCount(), 0)
  await assert.rejects(uploadFile('book-cover', photo('x.jpg'), signal()), /5 MiB/)
  assert.equal((await uploadFile(7, large, signal())).file.size, large.size)
})

test('拒绝临时签名链接和其他文档、用途的引用', async t => {
  const urls = ['https://cdn.example.com/file?sign=once', '/api/assets/doc-8/' + object,
    '/api/assets/category-cover/1-REF.' + object, '/api/assets/book-cover/' + object, '/api/assets/doc-7/1-REF.' + object, '/api/assets/book-cover/ABC.' + object]
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...asset, url: urls.shift() }))
  for (const target of [7, 7, 'book-cover', 'book-cover', 7, 'book-cover']) {
    await assert.rejects(uploadFile(target, photo('x.jpg'), signal()), /站内地址/)
  }
})

test('拒绝路径分隔符、控制字符、无效转义和附加查询参数', async t => {
  const names = ['../a', 'a\\b', '%2E%2E', '..%2Fb', 'a%5cb', 'a%00', 'a%0a', 'a%7F', 'a%C2%80',
    'a%', 'a%ZZ', '%FF', 'a?sign=temp', 'a#fragment', 'a b', '%20', '']
  let url
  t.mock.method(globalThis, 'fetch', async () => Response.json({ ...asset, url }))
  for (const name of names) {
    url = '/api/assets/doc-7/' + prefix + name
    await assert.rejects(uploadFile(7, photo('x.jpg'), signal()), /站内地址/, name)
  }
})
