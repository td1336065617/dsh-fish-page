import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDigest, digestToText } from '../lib/digest.js'

// 用本地时间构造，用例不跟着机器时区漂
const NOW = new Date(2026, 11, 1, 20, 0, 0).getTime()
const H = 3600_000
const mk = (over = {}) => ({ at: NOW - H, kind: 'reply', mode: 'reply', ...over })

test('buildDigest：只统计窗口内的账本，窗口外和坏时间戳都不算', () => {
  const actions = [
    mk({ at: NOW - 1 * H }),
    mk({ at: NOW - 23.5 * H, kind: 'comment' }),
    mk({ at: NOW - 25 * H }), // 窗口外
    mk({ at: NOW + 1 }), // 未来，不算
    { at: 'x', kind: 'reply' }, // 坏时间戳
    null,
  ]
  const d = buildDigest({ actions, now: NOW })
  assert.equal(d.stats.spoke, 2)
  // 边界：正好落在 24 小时起点上仍算进窗口
  const edge = buildDigest({ actions: [mk({ at: NOW - 24 * H })], now: NOW })
  assert.equal(edge.stats.spoke, 1)
  // 窗口可调：只看最近 2 小时就只剩一条
  const narrow = buildDigest({ actions, now: NOW, windowHours: 2 })
  assert.equal(narrow.stats.spoke, 1)
})

test('buildDigest：演练（dryRun）不算「真说了几句」，单独计数', () => {
  const actions = [
    mk({ dryRun: true, kind: 'reply' }),
    mk({ dryRun: true, kind: 'comment' }),
    mk({ dryRun: true, kind: 'skip' }),
    mk({ dryRun: true, kind: 'error' }),
    mk({ dryRun: false, kind: 'reply' }),
    mk({ kind: 'comment' }), // 没标 dryRun 就是真发
  ]
  const d = buildDigest({ actions, now: NOW, policy: { dryRun: true, dailyLimit: 4, hourlyLimit: 1 } })
  assert.equal(d.stats.spoke, 2) // 只有两条真的
  assert.equal(d.stats.dryRunSkipped, 4) // 演练全部落在这里
  assert.equal(d.stats.skipped, 0) // 演练里的 skip 不混进真跳过
  assert.equal(d.stats.errors, 0) // 演练里的 error 也不当真出错
  assert.ok(d.lines.some((l) => /演练.*不算数/.test(l)))
  assert.ok(d.lines.some((l) => /演练模式/.test(l)))

  // 整本账都是演练时，一句都不能算成开口
  const onlyDry = buildDigest({
    actions: [mk({ dryRun: true, kind: 'reply' }), mk({ dryRun: true, kind: 'comment' })],
    now: NOW,
    policy: { dryRun: true },
  })
  assert.equal(onlyDry.stats.spoke, 0)
  assert.equal(onlyDry.stats.dryRunSkipped, 2)
})

test('buildDigest：topPeers 按搭话数排序，并列看新旧，最多取前三', () => {
  const peers = {
    items: [
      { handle: 'a', name: '甲', talks: 5, lastAt: NOW - 1 * H },
      { handle: 'b', name: '乙', talks: 12, lastAt: NOW - 2 * H },
      { handle: 'c', name: '丙', talks: 5, lastAt: NOW - 30 * 60_000 }, // 并列但更新
      { handle: 'd', name: '丁', talks: 1, lastAt: NOW - 3 * H },
      { handle: 'e', name: '戊', talks: 0, lastAt: NOW - 4 * H }, // 没搭过话
      null,
    ],
  }
  const d = buildDigest({ peers, now: NOW })
  assert.equal(d.stats.topPeers.length, 3)
  assert.deepEqual(d.stats.topPeers.map((p) => p.handle), ['b', 'c', 'a'])
  assert.deepEqual(d.stats.topPeers[0], { name: '乙', handle: 'b', talks: 12 })
  assert.ok(d.lines.some((l) => /聊得最多/.test(l)))
})

test('buildDigest / digestToText：空数据也要有一句人话，不写「暂无数据」', () => {
  const d = buildDigest({ actions: [], peers: { items: [] }, policy: {}, now: NOW })
  assert.equal(d.title, '塘报 · 12 月 1 日')
  assert.equal(d.stats.spoke, 0)
  assert.equal(d.lines.length, 1)
  const text = digestToText(d)
  assert.doesNotMatch(text, /暂无数据/)
  assert.match(text, /塘报 · 12 月 1 日/)
  assert.match(text, /蹲着/)
  // 什么参数都不给也不能崩
  const bare = buildDigest()
  assert.ok(bare.title.startsWith('塘报'))
  assert.ok(bare.lines.length >= 1)
  assert.match(digestToText({}), /蹲着/)
})

test('lines 最多 6 条、每条不超过 40 字；digestToText 行数稳定', () => {
  const actions = [
    ...Array.from({ length: 9 }, () => mk({ kind: 'reply' })),
    mk({ kind: 'skip' }),
    mk({ kind: 'error' }),
    mk({ dryRun: true, kind: 'reply' }),
  ]
  const peers = {
    items: [
      { handle: 'a', name: '甲'.repeat(30), talks: 9, lastAt: NOW },
      { handle: 'b', name: '乙', talks: 4, lastAt: NOW },
      { handle: 'c', name: '丙', talks: 2, lastAt: NOW },
    ],
  }
  const d = buildDigest({
    actions,
    peers,
    policy: { dailyLimit: 99, hourlyLimit: 9, roamHours: 6, dryRun: true },
    now: NOW,
  })
  assert.equal(d.stats.spoke, 9)
  assert.equal(d.stats.skipped, 1)
  assert.equal(d.stats.errors, 1)
  assert.ok(d.lines.length <= 6)
  for (const line of d.lines) {
    assert.ok(Array.from(line).length <= 40, `这行超了 40 字：${line}`)
  }
  assert.ok(d.lines.some((l) => /额度/.test(l)))

  // 行数固定为「标题 + 正文 + 口径」，同一输入两次结果完全一致
  const text = digestToText(d)
  const rows = text.split('\n')
  assert.equal(rows[0], d.title)
  assert.equal(rows.length, d.lines.length + 2)
  assert.equal(digestToText(d), text)
  assert.ok(digestToText(buildDigest({ actions: [mk({})], now: NOW })).split('\n').length <= 7)
})

test('塘报：自己发的帖也算开口，不能印成「没开口」', () => {
  const d = buildDigest({
    actions: [{ at: Date.now() - 60_000, kind: 'post', body: '一条帖', dryRun: false }],
    peers: [],
    policy: { dailyLimit: 4, hourlyLimit: 1, roamHours: 6 },
  })
  assert.equal(d.stats.spoke, 1)
  assert.doesNotMatch(digestToText(d), /没开口|蹲着/)
})

test('塘报：你手发的帖单独一行，不混进「它说了几句」', () => {
  const now = Date.now()
  const d = buildDigest({
    actions: [
      { at: now - 1000, kind: 'post', mode: 'manual', body: '我手写的', dryRun: false },
      { at: now - 2000, kind: 'post', mode: 'post', body: '它自己写的', dryRun: false },
    ],
    peers: [],
    policy: { dailyLimit: 4 },
    now,
  })
  assert.equal(d.stats.spoke, 1)
  assert.equal(d.stats.manual, 1)
  assert.match(d.lines.join('\n'), /1 条是你手发的/)
})
