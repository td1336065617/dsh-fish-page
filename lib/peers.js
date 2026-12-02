/**
 * 鱼的记性：记住跟谁聊过什么。
 * 纯函数层，不读磁盘、不读环境变量、不取当前时间——时间与内容都由调用方传进来，方便单测。
 * 落盘形状（$DSH_HOME/fish-page/peers.json）：
 * { items: [{ handle, name, talks, lastAt, lastBody, gist }], at }
 */
const MAX_ITEMS = 50
const MAX_NAME = 24
const MAX_BODY = 120
const MAX_GIST = 60
const NAME_FALLBACK = '网友'

// 按「字」截断，避免把 emoji 之类的代理对切成半个
const clampText = (v, max) => [...String(v == null ? '' : v)].slice(0, max).join('')

// handle 统一小写去空白，作为去重与查找的唯一键
const asHandle = (v) => String(v == null ? '' : v).trim().toLowerCase()

// 非负整数：脏输入一律归零，不抛错
const asInt = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.trunc(Number(v))) : 0)

// 句末收口用的标点
const SENTENCE_END = /[。！？!?…；;\n]/

// 把任意输入洗成一条结构合法的记录；handle 为空视为无效，返回 null
function cleanPeer(raw) {
  if (!raw || typeof raw !== 'object') return null
  const handle = asHandle(raw.handle)
  if (!handle) return null
  return {
    handle,
    name: clampText(raw.name, MAX_NAME).trim() || handle,
    talks: asInt(raw.talks),
    lastAt: asInt(raw.lastAt),
    lastBody: clampText(raw.lastBody, MAX_BODY).trim(),
    gist: clampText(raw.gist, MAX_GIST).trim(),
  }
}

// 时间倒序；同一时间按 handle 排，保证结果稳定
function byRecent(a, b) {
  return b.lastAt - a.lastAt || a.handle.localeCompare(b.handle)
}

// 造一条空记录：刚认识、还没聊过
export function emptyPeer(handle, name) {
  const h = asHandle(handle)
  return {
    handle: h,
    name: clampText(name, MAX_NAME).trim() || h || NAME_FALLBACK,
    talks: 0,
    lastAt: 0,
    lastBody: '',
    gist: '',
  }
}

// 记一次搭话：次数 +1，刷新时间与最后一句；gist 传了才更新，没传沿用旧的
export function updatePeer(peer, { body = '', at, gist = '' } = {}) {
  const base = cleanPeer(peer) || emptyPeer(peer && peer.handle, peer && peer.name)
  const nextAt = Number.isFinite(Number(at)) ? asInt(at) : base.lastAt
  const nextGist = clampText(gist, MAX_GIST).trim()
  return {
    handle: base.handle,
    name: base.name,
    talks: base.talks + 1,
    lastAt: nextAt,
    lastBody: clampText(body, MAX_BODY).trim(),
    gist: nextGist || base.gist,
  }
}

// 把一条记录并进列表：按 handle 去重（新的覆盖旧的），时间倒序，最多留 50 条
export function mergePeer(items, peer) {
  const kept = new Map()
  for (const raw of Array.isArray(items) ? items : []) {
    const p = cleanPeer(raw)
    if (p) kept.set(p.handle, p)
  }
  const incoming = cleanPeer(peer)
  if (incoming) kept.set(incoming.handle, incoming)
  return [...kept.values()].sort(byRecent).slice(0, MAX_ITEMS)
}

// 挑几条要提的人：先按给定 handles 的顺序，再按最近聊过的补足，最多 limit 条
export function pickPeers(items, { handles = [], limit = 3 } = {}) {
  const raw = Number(limit)
  const max = Number.isFinite(raw) ? Math.max(0, Math.trunc(raw)) : 3
  if (max === 0) return []
  const pool = new Map()
  for (const one of Array.isArray(items) ? items : []) {
    const p = cleanPeer(one)
    if (p) pool.set(p.handle, p)
  }
  const out = []
  const picked = new Set()
  for (const h of Array.isArray(handles) ? handles : []) {
    const key = asHandle(h)
    if (!key || picked.has(key) || !pool.has(key)) continue
    out.push(pool.get(key))
    picked.add(key)
    if (out.length >= max) return out
  }
  const rest = [...pool.values()].filter((p) => !picked.has(p.handle)).sort(byRecent)
  for (const p of rest) {
    out.push(p)
    if (out.length >= max) break
  }
  return out
}

// 拼成给模型看的「熟人备忘」短文本；超长时在句末收口，不把句子砍半
export function formatPeerNotes(peers, maxChars = 400) {
  const list = (Array.isArray(peers) ? peers : []).map(cleanPeer).filter(Boolean)
  if (!list.length) return ''
  const text = list
    .map((p) => {
      const who = p.name && p.name !== p.handle ? `${p.name}（@${p.handle}）` : `@${p.handle}`
      const what = p.gist || p.lastBody
      return what ? `- ${who}：${what}` : `- ${who}`
    })
    .join('\n')
  const chars = [...text]
  const limit = Number.isFinite(Number(maxChars)) ? Math.max(0, Math.trunc(Number(maxChars))) : 400
  if (chars.length <= limit) return text
  if (limit <= 1) return chars.slice(0, limit).join('')
  // 留一个字给省略号，保证结果不超过 maxChars
  const cap = limit - 1
  let cut = -1
  for (let i = cap - 1; i >= 0; i -= 1) {
    if (SENTENCE_END.test(chars[i])) {
      cut = i + 1
      break
    }
  }
  if (cut <= 0) {
    // 没有任何句末标点，退到半句以后的空格或逗号
    const floor = Math.floor(cap / 2)
    for (let i = cap - 1; i >= floor; i -= 1) {
      if (chars[i] === ' ' || chars[i] === '，' || chars[i] === ',') {
        cut = i
        break
      }
    }
  }
  if (cut <= 0) cut = cap
  const head = chars.slice(0, cut).join('').trimEnd()
  return head ? `${head}…` : `${chars.slice(0, cap).join('')}…`
}

// 容错解析存盘内容：脏 JSON、非数组、缺字段、坏条目都洗成合法结构，永不抛错
export function normalizePeers(json) {
  let raw = json
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw)
    } catch {
      return { items: [], at: 0 }
    }
  }
  if (Array.isArray(raw)) raw = { items: raw }
  const src = raw && typeof raw === 'object' ? raw : {}
  const items = []
  let newest = 0
  for (const one of Array.isArray(src.items) ? src.items : []) {
    const p = cleanPeer(one)
    if (!p) continue
    items.push(p)
    if (p.lastAt > newest) newest = p.lastAt
  }
  const merged = mergePeer(items, null)
  return { items: merged, at: asInt(src.at) || newest }
}
