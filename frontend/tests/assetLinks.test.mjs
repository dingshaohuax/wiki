import assert from 'node:assert/strict'
import test from 'node:test'
import { findDocumentAssets, replaceDocumentAssets } from '../src/components/pastedAssets.ts'

const origin = 'https://wiki.example.test'
const object = 'VcZND81vnV98goCThX4_3w_20261215-234501_'
const source = '/api/assets/doc-123/' + object
const target = '/api/assets/doc-7/' + object
const file = source + 'notes_1.pdf'
const find = text => findDocumentAssets(text, 7, origin)

function copy(text) {
  const assets = find(text)
  const urls = new Map(assets.map(({ source: url }) => [url, url.replace(source, target)]))
  return replaceDocumentAssets(text, assets, urls)
}

test('按原文顺序转换图文、附件、音视频、封面和字幕，保留同址普通链接和媒体属性', () => {
  const text = path => [
    `🦊 [预览 ![图](${path}photo.webp)](${source}photo.webp) [讲义](<${path}notes_1.pdf> "attachment")`,
    `<audio controls src='${path}a.mp3#t=5'></audio>`,
    `<audio><source src="${path}b.ogg" type="audio/ogg"></audio>`,
    `<VIDEO poster="${path}cover.png" controls SRC = '${path}v.mp4' width="70%">`,
    `  <source src="${path}v.webm?x=1&amp;y=2#t=8" type="video/webm">`,
    `  <track srclang="zh" src="${path}sub.vtt" />`,
    '</VIDEO>',
    `<img src=${path}photo.webp width=90 />`,
  ].join('\r\n')
  assert.deepEqual(find(text(source)).map(a => a.kind),
    ['image', 'attachment', 'audio', 'audio', 'image', 'video', 'video', 'attachment', 'image'])
  assert.equal(copy(text(source)), text(target))
})

test('只处理有附件标记和文件名的 Markdown 链接，保留原有转义和后缀', () => {
  const text = path => [
    `[讲义](<${path}notes_1.pdf&#x3f;x=1&amp;y=2> "attachment")`,
    `[讲义](${path}notes_1.pdf\\#page=3 'attachment')`,
    `[讲义](${path}notes_1.pdf (attachment))`,
  ].join('\n')
  const raw = text(origin + source).replaceAll('notes_', 'notes\\_')
  assert.deepEqual(find(raw).map(a => a.source), [file, file, file])
  assert.equal(copy(raw), text(target))
  assert.deepEqual(find([
    `[普通](${file}) [另存](${file} "Attachment") [](${file} "attachment")`,
    `[普通](${file} "attachment ") [普通](${file} "my attachment")`,
    `<a href="${file}" title="attachment">附件</a>`,
    `![图][共享] [附件][共享]\n\n[共享]: ${file} "attachment"`,
  ].join('\n\n')), [])
})

test('编辑器附件卡片只替换 data-url，忽略普通链接、伪造属性、重复属性和缺失名称的卡片', () => {
  const text = path => [
    `<span data-name="文档" data-upload-file-card data-url="${path}notes_1.pdf"><a href="${file}">文档</a></span>`,
    `<DIV data-url='${path}notes_1.pdf' data-name="文档" DATA-UPLOAD-FILE-CARD="true" data-size="42"></DIV>`,
    `<span data-name="文档" title=" data-upload-file-card" data-url="${file}"></span>`,
    `<div data-upload-file-card data-url="${file}" data-name=""></div>`,
    `<span data-upload-file-card data-url="${file}"></span>`,
    `<span data-upload-file-card data-name="文档" data-url="local" data-url="${file}"></span>`,
    `<p data-upload-file-card data-name="文档" data-url="${file}"></p>`,
  ].join('\n')
  assert.deepEqual(find(text(source)).map(a => a.kind), ['attachment', 'attachment'])
  assert.equal(copy(text(source)), text(target))
})

test('音视频子资源遵守来源限制，忽略无父媒体的 source、代码、注释及示例属性', () => {
  const sample = `<video src="${file}"></video> [文件](${file} "attachment")`
  const text = [
    `<audio src="${target}a.mp3"><source src="https://other.test${file}"></audio>`,
    `<video title=" src='${file}'" data-src="${file}" poster="${file}%2Fz"></video>`,
    `<source src="${file}">`,
    `<track src="${file}">`,
    `<picture><source src="${file}"></picture>`,
    `<!--\n\n${sample}\n\n-->`,
    `<pre>${sample}</pre>`,
    '`' + sample + '`',
    `~~~md\n${sample}\n~~~`,
    `    ${sample}`,
  ].join('\n\n')
  assert.deepEqual(find(text), [])
  assert.equal(copy(text), text)
})
