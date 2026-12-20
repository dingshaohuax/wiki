import assert from 'node:assert/strict'
import test from 'node:test'
import { catalogGroups, placementGroups } from '../src/pages/catalog.ts'

const catalog = {
  categories: [{ id: 3 }, { id: 1 }, { id: 2 }],
  books: [
    { categoryId: 0, title: '旅行', description: '' },
    { categoryId: 3, title: '入门', description: 'Vue 基础' },
  ],
  standalone: [
    { categoryId: 1, title: '音乐' },
    { categoryId: 3, title: 'Vue 进阶' },
    { categoryId: 0, title: '计划' },
    { title: '随笔' },
  ],
}

function titles(query = '', kind = '', mine = false) {
  return catalogGroups(catalog, query, kind, mine).map(g => [
    g.category?.id, g.books.map(b => b.title), g.standalone.map(d => d.title),
  ])
}

test('知识库保留分类和内容顺序，未分类统一排在最后，作者可管理空分类', () => {
  assert.deepEqual(titles(), [
    [3, ['入门'], ['Vue 进阶']],
    [1, [], ['音乐']],
    [undefined, ['旅行'], ['计划', '随笔']],
  ])
  assert.deepEqual(titles('', '', true)[2], [2, [], []])
  assert.deepEqual(catalogGroups({ categories: [], books: [], standalone: [] }, '', '', true), [])
})

test('手册与独立文档分别按标题筛选，手册还可按简介匹配', () => {
  assert.deepEqual(titles('vue'), [[3, ['入门'], ['Vue 进阶']]])
  assert.deepEqual(titles('vue', 'book', true), [[3, ['入门'], []]])
  assert.deepEqual(titles('vue', 'document'), [[3, [], ['Vue 进阶']]])
  assert.deepEqual(titles('计划', 'book', true), [])
  assert.deepEqual(titles('', 'book'), [[3, ['入门'], []], [undefined, ['旅行'], []]])
})

const destinations = {
  categories: [{ id: 3, name: 'Web 后端' }, { id: 1, name: '临时' }],
  books: [
    { categoryId: 3, title: 'Python', path: 'intro' },
    { categoryId: 0, title: '随手记', path: 'notes' },
    { categoryId: 3, title: '数据库', path: 'sql' },
  ],
}

test('移动目标以未分类开头，保留空分类、分类顺序和手册顺序', () => {
  const [python, notes, sql] = destinations.books
  assert.deepEqual(placementGroups(destinations, '  '), [
    { id: 0, name: '未分类', books: [notes] },
    { id: 3, name: 'Web 后端', books: [python, sql] },
    { id: 1, name: '临时', books: [] },
  ])
  assert.deepEqual(placementGroups({ categories: [], books: [] }, ''), [{ id: 0, name: '未分类', books: [] }])
})

test('移动时搜索分类保留整组，搜索手册标题或路径只保留匹配手册及所在分类', () => {
  const [python, notes, sql] = destinations.books
  assert.deepEqual(placementGroups(destinations, ' WEB '), [{ id: 3, name: 'Web 后端', books: [python, sql] }])
  assert.deepEqual(placementGroups(destinations, '临时'), [{ id: 1, name: '临时', books: [] }])
  for (const query of [' yTh ', 'NTR', '/INTRO']) {
    assert.deepEqual(placementGroups(destinations, query), [{ id: 3, name: 'Web 后端', books: [python] }])
  }
  assert.deepEqual(placementGroups(destinations, '/notes'), [{ id: 0, name: '未分类', books: [notes] }])
  assert.deepEqual(placementGroups(destinations, '没有匹配'), [])
})
