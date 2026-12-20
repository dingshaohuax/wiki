import assert from 'node:assert/strict'
import test from 'node:test'
import { ancestorKeys, chapterPath, documentTree, findChapter, flatten, itemKey, resolvePlacement, rootDocuments } from '../src/pages/documentTree.ts'

const sections = [
  { id: 1, title: '基础', position: 2 },
  { id: 2, title: '进阶', position: 5 },
  { id: 3, title: '空组', position: 7 },
]
const docs = [
  { id: 1, title: '介绍', sectionId: null, parentId: null, position: 1 },
  { id: 2, title: '变量', sectionId: 1, parentId: null, position: 3 },
  { id: 3, title: '循环', sectionId: 1, parentId: null, position: 4 },
  { id: 4, title: '闭包', sectionId: 2, parentId: null, position: 6 },
  { id: 5, title: '示例', sectionId: null, parentId: 2, position: 1 },
]
const read = outline => flatten(rootDocuments(outline))
const titles = list => list.map(item => item.title)

test('文档归属互斥，区分同编号的手册和分类，不把失效选项当作未分类', () => {
  const catalog = { books: [{ id: 1 }], categories: [{ id: 1 }] }
  const doc = { bookId: 0, categoryId: 1, visible: true }
  const inBook = resolvePlacement(doc, catalog, 'book-1', false)
  assert.equal(inBook.book.id, 1)
  assert.equal(inBook.category, undefined)
  assert.equal(inBook.access, undefined)
  assert.equal(resolvePlacement(doc, catalog, '1', false), undefined)
  assert.equal(resolvePlacement(doc, catalog, 'book-11', false), undefined)
  assert.equal(resolvePlacement(doc, catalog, '11', false), undefined)
  assert.equal(resolvePlacement(doc, undefined, '0', false), undefined)
  assert.equal(resolvePlacement(doc, catalog, '0', false).category, undefined)
})

test('移出受限上级时默认隐藏，允许显式改为公开或密码访问', () => {
  const catalog = { books: [{ id: 1 }], categories: [{ id: 1 }] }
  const doc = { bookId: 1, visible: true }
  const moved = resolvePlacement(doc, catalog, '1', true)
  assert.equal(moved.category.id, 1)
  assert.equal(moved.book, undefined)
  assert.equal(moved.access, 'hidden')
  assert.equal(resolvePlacement(doc, catalog, 'book-1', true), undefined)
  assert.equal(resolvePlacement(doc, catalog, '0', true, 'public').access, 'public')
  assert.equal(resolvePlacement(doc, catalog, '0', true, 'password').access, 'password')
  assert.equal(resolvePlacement({ ...doc, visible: false }, catalog, '0', true).access, undefined)
})

test('展开当前文档的祖先时区分同号分组和文档，保留当前节点自身的折叠状态', () => {
  const outline = documentTree(docs, sections)
  assert.notEqual(itemKey(outline[0]), itemKey(outline[1]))
  assert.deepEqual(ancestorKeys(outline, 1), [])
  assert.deepEqual(ancestorKeys(outline, 2), ['section-1'])
  assert.deepEqual(ancestorKeys(outline, 5), ['section-1', 2])
  assert.equal(ancestorKeys(outline, 99), undefined)
  const moved = documentTree(docs, sections, [{ id: 2, targetId: 4, placement: 'inside' }])
  assert.deepEqual(ancestorKeys(moved, 5), ['section-2', 4, 2])
})

test('分组与文档同号时，目录、阅读顺序和权限路径互不干扰', () => {
  const outline = documentTree(docs.toReversed(), sections.toReversed())
  assert.deepEqual(titles(outline), ['介绍', '基础', '进阶', '空组'])
  const documents = read(outline)
  assert.deepEqual(titles(documents), ['介绍', '变量', '示例', '循环', '闭包'])
  assert.equal(findChapter(documents).title, '介绍')
  assert.deepEqual(titles(chapterPath(documents, findChapter(documents, '5'))), ['变量', '示例'])
})

test('移动整组和跨组拖动可以连续重放，子树随顶层文档移动，原始数据不变', () => {
  const outline = documentTree(docs, sections, [
    { id: 2, sourceType: 'section', targetId: 1, placement: 'before' },
    { id: 2, targetId: 2, targetType: 'section', placement: 'inside' },
    { id: 3, targetId: 2, placement: 'before' },
  ])
  assert.deepEqual(titles(outline), ['进阶', '介绍', '基础', '空组'])
  assert.deepEqual(titles(read(outline)), ['闭包', '循环', '变量', '示例', '介绍'])
  assert.deepEqual(outline[0].documents.map(d => d.sectionId), [2, 2, 2])
  assert.equal(read(outline)[3].parentId, 2)
  assert.equal(docs[1].sectionId, 1)
  assert.equal(outline[2].documents.length, 0)
})

test('变成子文档时清除直接分组，拖出分组后仍能携带子文档', () => {
  const nested = { id: 2, targetId: 4, placement: 'inside' }
  const moved = read(documentTree(docs, sections, [nested])).find(d => d.id === 2)
  assert.equal(moved.parentId, 4)
  assert.equal(moved.sectionId, null)
  const outline = documentTree(docs, sections, [nested, { id: 2, targetId: 1, targetType: 'section', placement: 'after' }])
  assert.deepEqual(titles(outline), ['介绍', '基础', '变量', '进阶', '空组'])
  assert.equal(outline[2].parentId, null)
  assert.equal(outline[2].sectionId, null)
  assert.deepEqual(titles(outline[2].children), ['示例'])
})

test('失效的移动和循环嵌套不会吞掉文档，解散中间分组保留原位置', () => {
  const ungrouped = docs.map(doc => doc.sectionId === 2 ? { ...doc, sectionId: null } : doc)
  const outline = documentTree(ungrouped, sections.filter(s => s.id !== 2), [
    { id: 1, targetId: 2, targetType: 'section', placement: 'inside' },
    { id: 2, targetId: 5, placement: 'inside' },
    { id: 3, sourceType: 'section', targetId: 2, placement: 'before' },
  ])
  assert.deepEqual(titles(outline), ['介绍', '基础', '闭包', '空组'])
  assert.deepEqual(titles(read(outline)), ['介绍', '变量', '示例', '循环', '闭包'])
})
