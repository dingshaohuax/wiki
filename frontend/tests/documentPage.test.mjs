import assert from 'node:assert/strict'
import test from 'node:test'
import { watchImageErrors } from '../src/pages/documentPage.ts'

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
