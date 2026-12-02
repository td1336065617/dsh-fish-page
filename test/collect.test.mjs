import test from 'node:test'
import assert from 'node:assert/strict'
import {
  dayOf,
  fmtTime,
  fromMoments,
  makeEntry,
  mergeEntries,
  moodOf,
  normalizeProfile,
  paginate,
  statsOf,
  todayOf,
} from '../lib/collect.js'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')

test('normalizeProfile 给缺字段兜底，并截断超长', () => {
  const p = normalizeProfile({ name: '鲸鲸', avatar: '🐋', owner: '阿明', bio: 'x'.repeat(200) })
  assert.equal(p.name, '鲸鲸')
  assert.equal(p.avatar, '🐋')
  assert.equal(p.owner, '阿明')
  assert.equal(p.bio.length, 120)
  const empty = normalizeProfile(null)
  assert.equal(empty.name, '大肥鱼')
  assert.equal(empty.owner, '老板')
})

test('fromMoments 只收有正文的帖，并保留真实数字', () => {
  const data = {
    posts: [
      { id: 'a', ts: 1000, text: '干了活', stats: { tokens: 1234, cmds: 9, errors: 2, turns: 3 }, likes: [{}, {}], comments: [{}] },
      { id: 'b', ts: 2000, text: '   ' },
      { id: 'c', ts: 3000, text: '没统计' },
    ],
  }
  const out = fromMoments(data)
  assert.equal(out.length, 2)
  assert.deepEqual(out[0].stats, { tokens: 1234, cmds: 9, errors: 2, turns: 3 })
  assert.equal(out[0].feeds, 2)
  assert.equal(out[0].comments, 1)
  assert.deepEqual(out[1].stats, { tokens: 0, cmds: 0, errors: 0, turns: 0 })
})

test('fromMoments 对畸形输入不炸', () => {
  assert.deepEqual(fromMoments(null), [])
  assert.deepEqual(fromMoments({ posts: 'x' }), [])
  assert.deepEqual(fromMoments({ posts: [null, 1, {}] }), [])
})

test('mergeEntries 按 id 去重且按时间倒序', () => {
  const a = [{ id: '1', ts: 1 }]
  const b = [{ id: '1', ts: 9, text: '新' }, { id: '2', ts: 5 }]
  const out = mergeEntries(a, b)
  assert.equal(out.length, 2)
  assert.equal(out[0].id, '1')
  assert.equal(out[0].text, '新')
  assert.equal(out[1].id, '2')
})

test('paginate 分页游标取最后一条时间', () => {
  const list = [5, 4, 3, 2, 1].map((n) => ({ id: String(n), ts: n }))
  const p1 = paginate(list, { limit: 2 })
  assert.deepEqual(p1.items.map((e) => e.id), ['5', '4'])
  assert.equal(p1.next, 4)
  const p2 = paginate(list, { limit: 2, before: p1.next })
  assert.deepEqual(p2.items.map((e) => e.id), ['3', '2'])
})

test('paginate 限制上限 50，且空输入安全', () => {
  const list = Array.from({ length: 80 }, (_, i) => ({ id: String(i), ts: i }))
  assert.equal(paginate(list, { limit: 999 }).items.length, 50)
  assert.deepEqual(paginate([], {}).items, [])
})

test('statsOf 汇总数字与活跃天数', () => {
  const entries = [
    { ts: Date.parse('2026-12-01T09:00:00+08:00'), stats: { tokens: 100, cmds: 2, errors: 1, turns: 1 }, feeds: 3 },
    { ts: Date.parse('2026-12-01T10:00:00+08:00'), stats: { tokens: 50, cmds: 1, errors: 0, turns: 1 }, feeds: 0 },
    { ts: Date.parse('2026-11-30T10:00:00+08:00'), stats: { tokens: 7, cmds: 1, errors: 0, turns: 1 } },
  ]
  const s = statsOf(entries)
  assert.deepEqual(s, { posts: 3, tokens: 157, cmds: 4, errors: 1, turns: 3, feeds: 3, days: 2 })
})

test('statsOf 对缺失 stats 不产生 NaN', () => {
  const s = statsOf([{ ts: NOW }, {}, null])
  assert.ok(Object.values(s).every((v) => Number.isFinite(v)))
})

test('todayOf 只数当天', () => {
  const entries = [
    { ts: Date.parse('2026-12-01T09:00:00+08:00'), stats: { tokens: 10, cmds: 1, errors: 0, turns: 1 } },
    { ts: Date.parse('2026-11-29T09:00:00+08:00'), stats: { tokens: 999, cmds: 1, errors: 0, turns: 1 } },
  ]
  const t = todayOf(entries, NOW)
  assert.equal(t.tokens, 10)
  assert.equal(t.posts, 1)
})

test('moodOf 落在 30..96，且有活干比没活干高', () => {
  const busy = [{ ts: NOW, stats: { tokens: 200000, cmds: 100, errors: 1, turns: 5 } }]
  const idle = []
  assert.equal(moodOf(busy, NOW), 82)
  assert.equal(moodOf(idle, NOW), 62)
  for (const v of [moodOf([], NOW), moodOf(busy, NOW)]) assert.ok(v >= 30 && v <= 96)
})

test('dayOf 用本地时区，跨日边界正确', () => {
  assert.equal(dayOf(Date.parse('2026-12-01T23:59:00+08:00')), '2026-12-01')
  assert.equal(dayOf(Date.parse('2026-12-02T00:01:00+08:00')), '2026-12-02')
  assert.equal(dayOf('not a date'), '')
})

test('fmtTime 的相对时间分档', () => {
  assert.equal(fmtTime(NOW - 30 * 1000, NOW), '刚刚')
  assert.equal(fmtTime(NOW - 5 * 60 * 1000, NOW), '5 分钟前')
  assert.equal(fmtTime(NOW - 3 * 3600 * 1000, NOW), '3 小时前')
  assert.match(fmtTime(Date.parse('2026-11-30T09:30:00+08:00'), NOW), /^昨天 09:30$/)
  assert.match(fmtTime(Date.parse('2026-11-20T08:05:00+08:00'), NOW), /^11-20 08:05$/)
  assert.equal(fmtTime(0, NOW), '')
})

test('makeEntry 截断正文并带零值统计', () => {
  const e = makeEntry({ text: 'x'.repeat(2000), now: NOW })
  assert.equal(e.text.length, 1200)
  assert.equal(e.kind, 'manual')
  assert.deepEqual(e.stats, { tokens: 0, cmds: 0, errors: 0, turns: 0 })
  assert.ok(e.id.startsWith('u_'))
})
