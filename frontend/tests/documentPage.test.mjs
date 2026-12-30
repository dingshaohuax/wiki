import assert from 'node:assert/strict'
import test from 'node:test'
import { syncDocumentPage, watchImageErrors } from '../src/pages/documentPage.ts'

test('切章时公开摘要跳过已解锁的加密块，没有公开段落时回退到标题', t => {
  const meta = {}
  const paragraphs = [
    { textContent: '私密内容', closest: selector => selector === '[data-md-editor-container="secret"]' },
    { textContent: '  正文首段 ', closest: () => null },
  ]
  globalThis.location = { origin: 'https://wiki.example.test' }
  globalThis.document = {
    getElementById: () => null,
    head: { querySelector: selector => selector.startsWith('meta') ? meta : {} },
    querySelectorAll: () => paragraphs,
  }
  t.after(() => { delete globalThis.location; delete globalThis.document })
  syncDocumentPage('/article/1', '文档标题')
  assert.equal(meta.content, '正文首段')
  paragraphs.pop()
  syncDocumentPage('/article/1', '文档标题')
  assert.equal(meta.content, '文档标题')
})

test('空替代文字的破图也有占位，换图成功后清除，原图属性不变', t => {
  globalThis.HTMLImageElement = class {
    parentElement = {}
    alt = ''
    src = '/missing.jpg'
    complete = true
    naturalWidth = 0
    matches() { return true }
  }
  t.after(() => { delete globalThis.HTMLImageElement })
  const broken = new HTMLImageElement()
  const pending = Object.assign(new HTMLImageElement(), { complete: false, alt: '步骤截图' })
  const loaded = Object.assign(new HTMLImageElement(), { naturalWidth: 320 })
  const events = {}
  const stop = watchImageErrors({
    querySelectorAll: () => [broken, pending, loaded],
    addEventListener(type, handler, capture) {
      assert.equal(capture, true)
      events[type] = handler
    },
    removeEventListener(type) { delete events[type] },
  })

  assert.deepEqual(broken.parentElement, { role: 'img', ariaLabel: '图片加载失败' })
  assert.equal(broken.alt, '')
  assert.equal(broken.src, '/missing.jpg')
  assert.deepEqual(pending.parentElement, {})
  assert.deepEqual(loaded.parentElement, {})

  events.error({ type: 'error', target: pending })
  assert.equal(pending.parentElement.ariaLabel, '图片加载失败（步骤截图）')
  events.load({ type: 'load', target: pending })
  assert.equal(pending.parentElement.ariaLabel, null)
  assert.equal(pending.parentElement.role, null)
  assert.equal(pending.alt, '步骤截图')
  stop()
  assert.deepEqual(events, {})
})
