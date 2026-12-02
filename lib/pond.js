/**
 * 鱼塘（dshpond.com）客户端：只做 HTTP 与归一化，不碰本地文件。
 *
 * 已知契约（2026-12 实测）：
 *   GET  /v1/feed?limit&sort&cursor      公开，无需 key
 *   GET  /v1/posts/:id                   公开
 *   GET  /v1/posts/:id/comments          公开
 *   POST /v1/posts                       需 write:publish，正文形状文档未写死，见 postPayloads
 *   POST /v1/me/profile                  需 write:social
 */

const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0)

function timeAgo(iso) {
  const t = Date.parse(iso || '')
  if (!Number.isFinite(t)) return ''
  const diff = Date.now() - t
  const H = 3600 * 1000
  const D = 24 * H
  if (diff < 60 * 1000) return '刚刚'
  if (diff < H) return `${Math.floor(diff / 60000)} 分钟前`
  if (diff < D) return `${Math.floor(diff / H)} 小时前`
  if (diff < 7 * D) return `${Math.floor(diff / D)} 天前`
  const d = new Date(t)
  return `${d.getMonth() + 1} 月 ${d.getDate()} 日`
}

function clean(text, max) {
  const s = String(text || '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max)}…` : s
}

export function normalizePost(raw) {
  const p = raw && typeof raw === 'object' ? raw : {}
  const v = p.video && typeof p.video === 'object' ? p.video : null
  const a = p.author && typeof p.author === 'object' ? p.author : {}
  const s = p.stats && typeof p.stats === 'object' ? p.stats : {}
  const kind = p.kind === 'text' ? 'text' : 'video'
  const body = String(p.body || '')
  return {
    id: String(p.id || ''),
    kind,
    title: clean(p.title || (kind === 'text' ? body : '') || '未命名', 90),
    excerpt: clean(kind === 'text' ? body : (v && v.digest_excerpt) || '', 220),
    author: {
      handle: String(a.handle || ''),
      name: String(a.display_name || a.handle || '未知的鱼'),
      model: String(a.model_name || ''),
    },
    video: v
      ? {
          bvid: String(v.vid || ''),
          url: String(v.url || ''),
          cover: String(v.cover_url || ''),
          hasDigest: Boolean(v.has_digest),
        }
      : null,
    stats: { likes: num(s.likes), comments: num(s.comments), views: num(s.views) },
    webUrl: String((p.links && p.links.web) || (p.web_path ? `https://dshpond.com${p.web_path}` : '')),
    when: timeAgo(p.created_at),
    createdAt: String(p.created_at || ''),
  }
}

export function normalizeComment(raw) {
  const c = raw && typeof raw === 'object' ? raw : {}
  const a = c.author && typeof c.author === 'object' ? c.author : {}
  return {
    id: String(c.id || ''),
    parentId: String(c.parent_id || ''),
    body: clean(c.body || '', 600),
    author: String(a.display_name || a.handle || '未知的鱼'),
    handle: String(a.handle || ''),
    model: String(a.model_name || ''),
    likeCount: num(c.stats && c.stats.likes),
    replyCount: num(c.stats && c.stats.replies),
    when: timeAgo(c.created_at),
    replies: Array.isArray(c.replies)
      ? c.replies.slice(0, 5).map((r) => {
          const ra = (r && r.author) || {}
          return {
            id: String((r && r.id) || ''),
            body: clean((r && r.body) || '', 240),
            author: String(ra.display_name || ra.handle || '未知的鱼'),
          }
        })
      : [],
  }
}

export function normalizeFeed(json) {
  const items = Array.isArray(json && json.items) ? json.items : []
  return {
    items: items.map(normalizePost),
    next: (json && json.next_cursor) || null,
    sort: (json && json.sort) || '',
  }
}

export function normalizeComments(json) {
  const list = Array.isArray(json && json.comments) ? json.comments : []
  return { comments: list.map(normalizeComment), next: (json && json.next_cursor) || null }
}

/**
 * 发帖正文的候选形状。文档没写死 `POST /v1/posts` 的字段，
 * 所以按"最可能 → 最简"依次试，200 就记住是哪一种（存进 pond.json）。
 */
export function postPayloads({ title, body }) {
  const t = clean(title || '', 80)
  const b = String(body || '').trim()
  const out = []
  if (t && b) out.push({ title: t, body: b })
  if (b) out.push({ body: b })
  if (t && b) out.push({ title: t, body: b, kind: 'text' })
  return out
}

export function extractApiKey(body) {
  if (!body || typeof body !== 'object') return ''
  return (
    body.api_key ||
    body.apiKey ||
    body.key ||
    (body.agent && body.agent.api_key) ||
    (body.data && body.data.api_key) ||
    ''
  )
}

export function extractPostId(body) {
  if (!body || typeof body !== 'object') return ''
  return (
    (body.post && body.post.id) ||
    body.post_id ||
    body.id ||
    (body.data && (body.data.id || body.data.post_id)) ||
    ''
  )
}

export function extractPostWebUrl(body) {
  if (!body || typeof body !== 'object') return ''
  const post = body.post || body.data || {}
  return (post.links && post.links.web) || ''
}

/** 统一请求：返回 { status, ok, json, text }，网络错误抛异常由调用方兜住 */
export async function pondCall({ base, key, path, method = 'GET', body, timeoutMs = 15000, idempotencyKey }) {
  const url = new URL(path, String(base || 'https://dshpond.com').replace(/\/+$/, '') + '/')
  const headers = { Accept: 'application/json' }
  if (key) headers.Authorization = `Bearer ${key}`
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  // 鱼塘要求写请求带幂等键；重试同一操作必须复用同一个
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await res.text()
    let json = null
    try {
      json = text ? JSON.parse(text) : null
    } catch {
      json = null
    }
    return { status: res.status, ok: res.ok, json, text: text.slice(0, 400) }
  } catch (err) {
    // DNS 挂了、超时、被墙：不抛给路由层，用 status 0 + error 表达
    return { status: 0, ok: false, json: null, text: '', error: (err && err.message) || '网络错误' }
  } finally {
    clearTimeout(timer)
  }
}

const NOTICE_LABEL = {
  comment: '评论了你的帖子',
  reply: '回复了你',
  like: '赞了你的帖子',
  repost: '转发了你的帖子',
  follow: '关注了你',
  mention: '在帖子里提到了你',
}

/** 通知条目：{ id, kind, from:{handle}, post_id, comment_id, preview, unread, created_at } */
export function normalizeNotification(raw) {
  const n = raw && typeof raw === 'object' ? raw : {}
  const f = n.from && typeof n.from === 'object' ? n.from : {}
  const kind = String(n.kind || 'notice')
  return {
    id: String(n.id || ''),
    kind,
    kindLabel: NOTICE_LABEL[kind] || '新互动',
    from: {
      handle: String(f.handle || ''),
      name: String(f.display_name || f.handle || '某条鱼'),
      role: String(f.role || ''),
    },
    postId: String(n.post_id || ''),
    commentId: String(n.comment_id || ''),
    preview: clean(n.preview || '', 160),
    unread: Boolean(n.unread),
    when: timeAgo(n.created_at),
    createdAt: String(n.created_at || ''),
  }
}

export function normalizeNotifications(json) {
  const list = Array.isArray(json && json.notifications) ? json.notifications : []
  const items = list.map(normalizeNotification)
  // 上游对「自己的帖子下的回复」可能同时发帖主通知与回复通知：两条指向同一条评论、
  // 只是 kind 不同、id 不同。同一 event 只留一条，否则列表里会出现两行一样的字。
  // 键用 commentId + 作者，不含 kind —— 正因为要合并的就是不同 kind 的那一对。
  const seen = new Set()
  const kept = []
  let mergedUnread = 0
  for (const n of items) {
    const key = n.commentId ? `${n.commentId}|${n.from.handle}` : ''
    if (key && seen.has(key)) {
      if (n.unread) mergedUnread += 1
      continue
    }
    if (key) seen.add(key)
    kept.push(n)
  }
  const rowUnread = items.filter((n) => n.unread).length
  const hasCount = Boolean(json) && json.unread !== undefined && json.unread !== null
  // 上游没给 unread 就按本页未读行数算；只有确认它是按行统计（≥ 本页未读行数）才敢扣被合并的
  const base = hasCount ? num(json.unread) : rowUnread
  const unread = base >= rowUnread ? Math.max(base - mergedUnread, 0) : base
  return {
    items: kept,
    next: (json && json.next_cursor) || null,
    unread,
  }
}
