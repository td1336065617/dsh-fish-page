// lib/peers.js 的单测：纯函数、零依赖，直接用 node:test 跑。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  emptyPeer,
  updatePeer,
  mergePeer,
  pickPeers,
  formatPeerNotes,
  normalizePeers,
} from '../lib/peers.js'

// 造一条测试用记录
const peer = (handle, lastAt, extra = {}) => ({
  handle,
  name: handle,
  talks: 1,
  lastAt,
  lastBody: `和 ${handle} 说过一句话`,
  gist: '',
  ...extra,
})

test('emptyPeer：handle 归一化，其余字段为空', () => {
  const p = emptyPeer('  Alice ', '小爱')
  assert.equal(p.handle, 'alice')
  assert.equal(p.name, '小爱')
  assert.equal(p.talks, 0)
  assert.equal(p.lastAt, 0)
  assert.equal(p.lastBody, '')
  assert.equal(p.gist, '')

  // 没给名字就退到 handle，handle 也没有就用兜底称呼
  assert.equal(emptyPeer('bob').name, 'bob')
  assert.equal(emptyPeer('').name, '网友')
})

test('updatePeer：次数 +1、刷新时间与最后一句，且不改原对象', () => {
  const before = emptyPeer('a', '阿')
  const next = updatePeer(before, { body: '  今天也在摸鱼  ', at: 1700000000000, gist: '聊了摸鱼' })
  assert.equal(before.talks, 0) // 原对象没被改
  assert.equal(next.talks, 1)
  assert.equal(next.lastAt, 1700000000000)
  assert.equal(next.lastBody, '今天也在摸鱼')
  assert.equal(next.gist, '聊了摸鱼')
})

test('updatePeer：lastBody 截 120 字、不切坏 emoji；gist 没传就沿用', () => {
  const base = emptyPeer('a', '阿')
  const once = updatePeer(base, { body: '🐟'.repeat(200), at: 5, gist: '旧印象' })
  assert.equal([...once.lastBody].length, 120) // 按码点算 120「字」
  // 代理对完整，没有落单的高位代理
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(once.lastBody), false)

  const twice = updatePeer(once, { body: '再说一句', at: 9 })
  assert.equal(twice.gist, '旧印象')
  assert.equal(twice.talks, 2)
})

test('updatePeer：脏输入不抛错', () => {
  assert.equal(updatePeer(null).talks, 1)
  assert.equal(updatePeer({ handle: 'x', talks: -3 }, { at: 'oops' }).talks, 1)
})

test('mergePeer：按 handle 去重，新的覆盖旧的', () => {
  const items = [peer('A', 1, { talks: 7 }), peer('b', 2)]
  const out = mergePeer(items, peer('a', 9, { name: '新名字' }))
  assert.equal(out.length, 2)
  const a = out.find((p) => p.handle === 'a')
  assert.equal(a.lastAt, 9)
  assert.equal(a.name, '新名字')
  assert.equal(a.talks, 1) // 整条覆盖，不是累加
})

test('mergePeer：按 lastAt 倒序，且不修改传入数组', () => {
  const items = [peer('a', 100), peer('b', 300), peer('c', 200)]
  const out = mergePeer(items, peer('d', 250))
  assert.deepEqual(out.map((p) => p.handle), ['b', 'd', 'c', 'a'])
  assert.equal(items.length, 3)
  // 同一时间按 handle 排，结果稳定
  assert.deepEqual(mergePeer([peer('y', 5), peer('x', 5)], null).map((p) => p.handle), ['x', 'y'])
})

test('mergePeer：最多留 50 条，保留最新的那批', () => {
  const many = Array.from({ length: 60 }, (_, i) => peer(`h${i}`, i))
  const out = mergePeer(many, null)
  assert.equal(out.length, 50)
  assert.equal(out[0].handle, 'h59')
  assert.equal(out[0].lastAt, 59)
  assert.equal(out[49].lastAt, 10)
  assert.equal(out.some((p) => p.handle === 'h9'), false)
})

test('mergePeer：垃圾条目与非数组输入被丢掉', () => {
  const out = mergePeer([null, {}, { handle: '' }, 'x', peer('ok', 1)], { handle: '  ' })
  assert.deepEqual(out.map((p) => p.handle), ['ok'])
  assert.deepEqual(mergePeer(null, null), [])
  assert.deepEqual(mergePeer('nope', null), [])
})

test('pickPeers：先按 handles 给的顺序，再按最近聊过的补足', () => {
  const items = [peer('a', 100), peer('b', 300), peer('c', 200), peer('d', 400)]
  // 默认 3 条，没人点就按最近
  assert.deepEqual(pickPeers(items).map((p) => p.handle), ['d', 'b', 'c'])
  // 点名的排前面，顺序就是 handles 的顺序
  assert.deepEqual(pickPeers(items, { handles: ['c', 'A'] }).map((p) => p.handle), ['c', 'a', 'd'])
  // 点名的用完后按最近补足
  assert.deepEqual(pickPeers(items, { handles: ['c'], limit: 2 }).map((p) => p.handle), ['c', 'd'])
  // 不存在的 handle 直接跳过
  assert.deepEqual(pickPeers(items, { handles: ['zzz', 'b'], limit: 1 }).map((p) => p.handle), ['b'])
  // limit 边界
  assert.deepEqual(pickPeers(items, { limit: 0 }), [])
  assert.deepEqual(pickPeers(items, { limit: -2 }), [])
  assert.equal(pickPeers(items, { limit: 99 }).length, 4)
})

test('formatPeerNotes：空列表返回空字符串', () => {
  assert.equal(formatPeerNotes([]), '')
  assert.equal(formatPeerNotes(null), '')
  assert.equal(formatPeerNotes([{ handle: '' }]), '')
})

test('formatPeerNotes：不超长时原样拼出，名字与 handle 都不缺', () => {
  const text = formatPeerNotes([{ handle: 'a', name: '小鱼', gist: '爱说冷笑话' }])
  assert.equal(text, '- 小鱼（@a）：爱说冷笑话')
  // 没 gist 用最后一句；都没有就只留称呼
  assert.equal(formatPeerNotes([{ handle: 'b', lastBody: '你好' }]), '- @b：你好')
  assert.equal(formatPeerNotes([{ handle: 'c' }]), '- @c')
})

test('formatPeerNotes：超长在句末截断，不把句子砍半', () => {
  const one = [{ handle: 'a', name: '小鱼', gist: '第一句话说完了。第二句话还没写完，但是很长很长很长。' }]
  const out = formatPeerNotes(one, 20)
  assert.equal(out, '- 小鱼（@a）：第一句话说完了。…')
  assert.ok([...out].length <= 20)
  assert.equal(out.endsWith('第二'), false)

  // 没有句末标点，退到半句后的空格
  const spaced = formatPeerNotes([{ handle: 'a', gist: 'hello world this is long text' }], 14)
  assert.equal(spaced, '- @a：hello…')
  assert.ok([...spaced].length <= 14)
})

test('formatPeerNotes：完全没有断点时就硬截，长度始终不超 maxChars', () => {
  const peers = [{ handle: 'long', gist: 'x'.repeat(50) }]
  const out = formatPeerNotes(peers, 10)
  assert.equal(out, '- @long：x…')
  assert.ok([...out].length <= 10)
  // 抽几个长度扫一遍，结果都不能超
  const multi = [
    { handle: 'a', gist: '一二三四五六七八九十。'.repeat(3) },
    { handle: 'b', gist: '甲'.repeat(80) },
  ]
  for (const max of [1, 4, 5, 12, 30, 60, 400]) {
    const s = formatPeerNotes(multi, max)
    assert.ok([...s].length <= max, `maxChars=${max} 时长度 ${[...s].length} 超标`)
    assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(s), false)
  }
})

test('normalizePeers：脏 JSON / 非对象一律安全退回空结构', () => {
  assert.deepEqual(normalizePeers('{ 这不是 json'), { items: [], at: 0 })
  assert.deepEqual(normalizePeers(undefined), { items: [], at: 0 })
  assert.deepEqual(normalizePeers(null), { items: [], at: 0 })
  assert.deepEqual(normalizePeers(42), { items: [], at: 0 })
  assert.deepEqual(normalizePeers({ items: '不是数组' }), { items: [], at: 0 })
  assert.deepEqual(normalizePeers('[]'), { items: [], at: 0 })
})

test('normalizePeers：缺字段补默认值，坏条目丢弃', () => {
  const out = normalizePeers({ items: [{ handle: '  A  ' }, null, {}, 'x', { handle: '' }] })
  assert.equal(out.items.length, 1)
  const a = out.items[0]
  assert.equal(a.handle, 'a')
  assert.equal(a.name, 'a')
  assert.equal(a.talks, 0)
  assert.equal(a.lastBody, '')
  assert.equal(a.gist, '')

  const messy = normalizePeers({ items: [{ handle: 'b', talks: -5, lastAt: '123', lastBody: null, name: 7 }] })
  assert.equal(messy.items[0].talks, 0)
  assert.equal(messy.items[0].lastAt, 123)
  assert.equal(typeof messy.items[0].name, 'string')
})

test('normalizePeers：去重、倒序、50 上限、at 兜底', () => {
  const items = Array.from({ length: 60 }, (_, i) => ({ handle: `h${i}`, lastAt: i }))
  items.push({ handle: 'H59', lastAt: 999 }) // 与 h59 同一个 handle
  const out = normalizePeers({ items, at: 'x' })
  assert.equal(out.items.length, 50)
  assert.equal(out.items[0].handle, 'h59')
  assert.equal(out.items[0].lastAt, 999)
  assert.equal(out.at, 999) // at 坏了就退到最新的 lastAt

  assert.equal(normalizePeers({ items: [], at: 99 }).at, 99)
  assert.equal(normalizePeers({ items: [{ handle: 'a', lastAt: 5 }] }).at, 5)
  // 顶层直接给数组也认
  assert.deepEqual(normalizePeers([{ handle: 'a' }]).items.map((p) => p.handle), ['a'])
})
