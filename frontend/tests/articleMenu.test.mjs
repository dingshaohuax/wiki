import assert from 'node:assert/strict'
import test from 'node:test'
import { articleTarget, articleTree } from '../src/pages/articleMenu.ts'
import { ancestorKeys } from '../src/pages/documentTree.ts'

const items = [
  { id: 4, parentId: null, title: '学生端CR' },
  { id: 8, parentId: 3, title: '问题分析' },
  { id: 3, parentId: 4, title: '问题确定' },
  { id: 2, parentId: 4, title: '修改方案' },
]

test('分享菜单按接口的同级顺序建树，支持子项先于父项返回', () => {
  const tree = articleTree(items, 4)
  assert.deepEqual(tree.children.map(item => item.title), ['问题确定', '修改方案'])
  assert.deepEqual(ancestorKeys([tree], 8), [4, 3])
  assert.deepEqual(ancestorKeys([tree], 4), [])
  assert.equal(tree.children[0].children[0].title, '问题分析')
  assert.equal(tree.children[1].children.length, 0)
  assert.equal(articleTree(items, 3), undefined)
  assert.equal(articleTree(items.slice(0, 2), 4), undefined)
})

test('切换多层子文档始终保留原分享根，返回分享起点恢复独立地址', () => {
  assert.equal(articleTarget(3, 4), '3?root=4')
  assert.equal(articleTarget(8, 4), '8?root=4')
  assert.equal(articleTarget(4, 4), '4')
  assert.equal(articleTarget(3, 3), '3')
})
