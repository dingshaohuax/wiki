import assert from 'node:assert/strict'
import test from 'node:test'
import { catalogGroups } from '../src/pages/catalog.ts'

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
