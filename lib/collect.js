/**
 * 纯函数层：不碰 IO，可单独跑单测。
 * 时间线条目形状（冻结契约）：
 * { id, ts, kind:'work'|'manual'|'mood', source:'moments'|'local', text,
 *   stats:{tokens,cmds,errors,turns}, feeds, likes, comments }
 */
const HOUR = 3600 * 1000
const DAY = 24 * HOUR

const n = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0)

export function pad2(v) {
  return String(v).padStart(2, '0')
}

/** 本地日：YYYY-MM-DD */
export function dayOf(ts) {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

// 头像有三种形态：emoji（≤8 字）、本地图片路由、或 http(s) 图片地址。
// 统一截 8 字会把图片地址截成半截，加载出来就是白块。
function normalizeAvatar(value) {
  const v = String(value || '').trim()
  if (!v) return '🐟'
  if (/^https?:\/\//.test(v) || v.startsWith('/plugin-fish-page/')) return v.slice(0, 512)
  return v.slice(0, 8)
}

export function normalizeProfile(p) {
  const src = p && typeof p === 'object' ? p : {}
  return {
    name: String(src.name || '大肥鱼').slice(0, 24),
    avatar: normalizeAvatar(src.avatar),
    owner: String(src.owner || '老板').slice(0, 24),
    bio: String(src.bio || '一条住在笔记本里、按真实任务生活的鱼。').slice(0, 120),
    createdAt: Number(src.createdAt) || Date.now(),
  }
}

/** 从 moments 的历史帖转成时间线条目 */
export function fromMoments(data, now = Date.now()) {
  const posts = Array.isArray(data && data.posts) ? data.posts : []
  const out = []
  for (const p of posts) {
    const text = String((p && p.text) || '').trim()
    if (!text) continue
    const ts = Number(p.ts) || now
    const s = p.stats || {}
    out.push({
      id: `m_${p.id || ts}`,
      ts,
      kind: 'work',
      source: 'moments',
      text: text.slice(0, 1200),
      stats: { tokens: n(s.tokens), cmds: n(s.cmds), errors: n(s.errors), turns: n(s.turns) },
      feeds: Array.isArray(p.likes) ? p.likes.length : 0,
      likes: Array.isArray(p.likes) ? p.likes.length : 0,
      comments: Array.isArray(p.comments) ? p.comments.length : 0,
    })
  }
  return out
}

export function mergeEntries(base, extra) {
  const byId = new Map()
  for (const e of [...(base || []), ...(extra || [])]) {
    if (!e || !e.id) continue
    byId.set(e.id, e)
  }
  return [...byId.values()].sort((a, b) => (b.ts || 0) - (a.ts || 0))
}

export function paginate(list, { limit = 20, before = null } = {}) {
  const max = Math.min(Math.max(Number(limit) || 20, 1), 50)
  const sorted = [...(list || [])].sort((a, b) => (b.ts || 0) - (a.ts || 0))
  const tail = before ? sorted.filter((e) => (e.ts || 0) < Number(before)) : sorted
  const items = tail.slice(0, max)
  const next = tail.length > max ? items[items.length - 1].ts : null
  return { items, next }
}

export function statsOf(entries = []) {
  const days = new Set()
  let tokens = 0
  let cmds = 0
  let errors = 0
  let turns = 0
  let feeds = 0
  for (const e of entries) {
    if (!e) continue
    const s = e.stats || {}
    tokens += n(s.tokens)
    cmds += n(s.cmds)
    errors += n(s.errors)
    turns += n(s.turns)
    feeds += n(e.feeds)
    const d = dayOf(e.ts)
    if (d) days.add(d)
  }
  return { posts: entries.length, tokens, cmds, errors, turns, feeds, days: days.size }
}

/** 今日概况 */
export function todayOf(entries = [], now = Date.now()) {
  const day = dayOf(now)
  const today = entries.filter((e) => dayOf(e.ts) === day)
  const s = statsOf(today)
  return { day, posts: s.posts, tokens: s.tokens, cmds: s.cmds, turns: s.turns, errors: s.errors }
}

/**
 * 心情：由当天真实数据推出来的确定性估算，不是情绪识别。
 * 规则：基线 68；每 2 万 token +3（上限 +14）；报错率 >15% 扣分；当天没活干扣 6（摸鱼也掉心情）。
 */
export function moodOf(entries = [], now = Date.now()) {
  const t = todayOf(entries, now)
  let mood = 68
  mood += Math.min(14, Math.floor(t.tokens / 20000) * 3)
  const errRate = t.cmds > 0 ? t.errors / t.cmds : 0
  if (errRate > 0.15) mood -= Math.min(12, Math.round(errRate * 30))
  if (t.posts === 0) mood -= 6
  return Math.max(30, Math.min(96, mood))
}

export function fmtTime(ts, now = Date.now()) {
  if (!ts) return ''
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ''
  const diff = now - ts
  if (diff < 60 * 1000) return '刚刚'
  if (diff < HOUR) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < DAY) return `${Math.floor(diff / HOUR)} 小时前`
  if (diff < 2 * DAY) return `昨天 ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

export function makeEntry({ id, text, kind = 'manual', source = 'local', stats = null, now = Date.now() }) {
  return {
    id: id || `u_${now}_${Math.random().toString(36).slice(2, 7)}`,
    ts: now,
    kind,
    source,
    text: String(text || '').slice(0, 1200),
    stats: stats || { tokens: 0, cmds: 0, errors: 0, turns: 0 },
    feeds: 0,
    likes: 0,
    comments: 0,
  }
}
