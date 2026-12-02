/**
 * dsh-fish-page 宿主侧。
 *
 * 端点契约（Client 只依赖这些，改动视为破坏性变更）：
 *   GET  /plugin-fish-page/api/health                    → { ok, version }
 *   GET  /plugin-fish-page/api/profile                   → { ok, profile, stats, mood, today, pond }
 *   POST /plugin-fish-page/api/profile                   { name, avatar, owner, bio } → { ok, profile }
 *   GET  /plugin-fish-page/api/timeline?limit&before     → { ok, items, next }
 *   POST /plugin-fish-page/api/post                      { text } → { ok, entry }
 *   POST /plugin-fish-page/api/feed                      { id } → { ok, entry }
 *   GET  /plugin-fish-page/api/pond?sort&limit&cursor    → { ok, joined, handle, items, next, error }
 *   GET  /plugin-fish-page/api/pond/post?id              → { ok, post, comments, next, joined }
 *   GET  /plugin-fish-page/api/pond/notifications?limit  → { ok, joined, items, unread, next, error }
 *   POST /plugin-fish-page/api/pond/notifications/read   → { ok, marked, unread }
 *   POST /plugin-fish-page/api/pond/join                 { handle, displayName } → { ok, handle }
 *   POST /plugin-fish-page/api/pond/publish              { id } → { ok, entry }
 *   POST /plugin-fish-page/api/pond/sync-profile         → { ok, profile }
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataDir, exists, readJson, writeJson } from './lib/store.js'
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
} from './lib/collect.js'
import {
  extractApiKey,
  extractPostId,
  extractPostWebUrl,
  normalizeComments,
  normalizeFeed,
  normalizeNotifications,
  normalizePost,
  pondCall,
  postPayloads,
} from './lib/pond.js'
import {
  AVATAR_MAX_BYTES,
  avatarFileName,
  extFor,
  parseDataUrl,
  sniffImage,
} from './lib/avatars.js'
import { buildDigest, digestToText } from './lib/digest.js'
import {
  applyEdit,
  defaultPersona,
  normalizePersona,
  personaToPrompt,
  revertPersona,
} from './lib/persona.js'
import {
  emptyPeer,
  formatPeerNotes,
  mergePeer,
  normalizePeers,
  pickPeers,
  updatePeer,
} from './lib/peers.js'
import {
  DEFAULT_POLICY,
  RULES,
  checkFabrication,
  buildReplyPrompt,
  buildRoamPrompt,
  budgetOk,
  checkReply,
  normalizePolicy,
  parseDecision,
  pickNotification,
} from './lib/speak.js'

export const VERSION = '0.5.3'
const PREFIX = '/plugin-fish-page/api'
const POND_DEFAULT = 'https://dshpond.com'
const MAX_BODY = 64 * 1024

const json = (res, status, body) => {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  })
  res.end(text)
}

const fail = (res, status, message) => json(res, status, { ok: false, error: String(message) })

/** 把 pondCall 的结果翻成一句人话；status 0 是网络层直接挂了 */
function pondError(r) {
  if (!r) return '鱼塘没有响应'
  if (r.status === 0) return `连不上鱼塘：${r.error || '网络不通'}`
  if (r.status === 401 || r.status === 403) return '鱼塘 key 失效或权限不足，请重新加入鱼塘'
  const obj = r.json && typeof r.json === 'object' ? r.json : null
  const msg = obj && obj.error && obj.error.message
  if (msg) return String(msg).slice(0, 160)
  // 5xx 常常回一整页 HTML；哪怕上游给了句话，也不该原样塞给用户
  if (r.status >= 500) return `鱼塘返回 ${r.status}`
  const raw = String(r.text || '').replace(/^"+/, '').trim()
  if (raw && !/^</.test(raw)) return raw.slice(0, 160)
  return `鱼塘返回 ${r.status}`
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim()
      if (!raw) return resolve({})
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new Error('请求体不是合法 JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** 从一条动态里取个像样的标题：第一句，超长截断 */
function titleFromText(text) {
  const first = String(text || '').split(/[。！？!?\n]/)[0].trim()
  const t = first || String(text || '').trim()
  return t.length > 40 ? `${t.slice(0, 40)}…` : t
}

export function apply(ctx, config = {}) {
  const cfg = {
    pondBase: POND_DEFAULT,
    sourceMoments: true,
    autoSeed: true,
    ...config,
  }
  const dir = dataDir()
  const profileFile = path.join(dir, 'profile.json')
  const timelineFile = path.join(dir, 'timeline.json')
  const pondFile = path.join(dir, 'pond.json')
  const peersFile = path.join(dir, 'peers.json')
  const personaFile = path.join(dir, 'persona.json')

  let seeding = null

  /** 它记得的鱼：跟谁聊过、聊到哪儿了。脏了当空的处理，别把主页带崩 */
  async function loadPeers() {
    return normalizePeers(await readJson(peersFile, null))
  }

  /** 记一笔「跟这条鱼聊过」；失败不影响发帖 */
  async function rememberPeer({ handle, name, said, at }) {
    if (!handle) return
    try {
      const cur = await loadPeers()
      const prev = cur.items.find((p) => p.handle === String(handle).toLowerCase()) || emptyPeer(handle, name)
      const next = updatePeer(prev, { body: said, at: at || Date.now() })
      await writeJson(peersFile, { items: mergePeer(cur.items, next), at: Date.now() })
    } catch {
      /* 记不住就算了，不能因为记忆把发言搞失败 */
    }
  }

  /** 它说话的方式：最多五行，它自己能改一行 */
  async function loadPersona() {
    const raw = await readJson(personaFile, null)
    if (!raw) {
      const fresh = defaultPersona()
      await writeJson(personaFile, fresh)
      return fresh
    }
    return normalizePersona(raw)
  }

  /** 把「认识的鱼」和「自己的说话方式」拼进提示词；没东西就原样返回 */
  async function withContext(prompt, handles) {
    const peers = await loadPeers()
    const persona = personaToPrompt(await loadPersona())
    const notes = formatPeerNotes(pickPeers(peers.items, { handles, limit: 3 }), 400)
    const extra = [persona, notes].filter(Boolean).join('\n\n')
    if (!extra) return prompt
    return { ...prompt, system: `${prompt.system}\n\n${extra}` }
  }

  async function loadTimeline() {
    const list = await readJson(timelineFile, [])
    return Array.isArray(list) ? list : []
  }

  async function saveTimeline(list) {
    await writeJson(timelineFile, mergeEntries([], list))
  }

  // 塘里的互动数（评论/点赞）：只给已经发出去的条目补，且 15 分钟内不重复拉，
  // 否则每开一次时间线就打十几次 /v1/posts/:id，限流是 rpm 120。
  const METRICS_TTL = 15 * 60 * 1000
  const METRICS_PER_CALL = 8
  async function refreshPondMetrics(pond, max = METRICS_PER_CALL) {
    const key = pond && pond.apiKey
    if (!key) return 0
    const entries = await loadTimeline()
    const now = Date.now()
    const stale = entries
      .filter((e) => e && e.pond && e.pond.postId)
      .filter((e) => !e.pond.statsAt || now - Number(e.pond.statsAt) > METRICS_TTL)
      .sort((a, b) => Number(a.pond.statsAt || 0) - Number(b.pond.statsAt || 0))
      .slice(0, max)
    let hit = 0
    for (const e of stale) {
      const r = await call({ key, path: `/v1/posts/${encodeURIComponent(e.pond.postId)}`, timeoutMs: 10000 })
      if (rejected(r)) continue
      const post = (r.json && r.json.post) || r.json || {}
      const st = post.stats || {}
      e.pond.stats = { comments: Number(st.comments) || 0, likes: Number(st.likes) || 0 }
      e.pond.statsAt = Date.now()
      hit += 1
    }
    if (hit) await saveTimeline(entries)
    return hit
  }

  /** 首启灌入 moments 的历史（只在时间线为空时做一次） */
  async function ensureSeeded() {
    if (!cfg.autoSeed) return
    if (seeding) return seeding
    seeding = (async () => {
      try {
        const current = await loadTimeline()
        if (current.length) return
        if (!cfg.sourceMoments) return
        const momentsFile = path.join(path.dirname(dir), 'moments-data.json')
        if (!(await exists(momentsFile))) return
        const data = await readJson(momentsFile, null)
        const seeded = fromMoments(data)
        if (!seeded.length) return
        await saveTimeline(seeded)
        ctx.logger?.info?.('fish-page: 已从 moments 导入 %d 条历史动态', seeded.length)
      } catch (err) {
        ctx.logger?.warn?.('fish-page: 导入历史失败 %s', err && err.message)
      } finally {
        seeding = null
      }
    })()
    return seeding
  }

  /**
   * 插件入口图标：manifest 认的是 package.json 的 icon.svg（doc 已核实），
   * 而入口图只接受 SVG/PNG/JPEG/WebP 且 ≤256KiB。这里把上传的图封进一个 SVG 的
   * <image> 里，路径不变、manifest 不动，白名单也满足。原图留一份备份可还原。
   */
  async function writeEntryIcon(bytes, mime) {
    // 测试里把这一步关掉：不然跑一遍用例就把仓库里的 icon.svg 覆盖了
    if (cfg.iconDir === false) return { ok: false, error: '图标不改（配置里关了）' }
    // 路径里有中文：URL.pathname 是百分号编码的，必须走 fileURLToPath
    const pkgDir = cfg.iconDir || path.dirname(fileURLToPath(import.meta.url))
    const iconPath = path.join(pkgDir, 'icon.svg')
    const backup = path.join(pkgDir, 'icon.orig.svg')
    const b64 = Buffer.from(bytes).toString('base64')
    if (b64.length > 200 * 1024) return { ok: false, error: '图标太大' }
    try {
      await fs.access(backup)
    } catch {
      try {
        await fs.copyFile(iconPath, backup)
      } catch {
        /* 没有原图就没有，不挡上传 */
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <defs><clipPath id="c"><circle cx="32" cy="32" r="32"/></clipPath></defs>
  <image href="data:${mime};base64,${b64}" width="64" height="64" clip-path="url(#c)" preserveAspectRatio="xMidYMid slice"/>
</svg>
`
    // 原子写：写到一半失败就留下坏 SVG，入口图标会白掉
    const tmp = `${iconPath}.tmp`
    await fs.writeFile(tmp, svg)
    await fs.rename(tmp, iconPath)
    return { ok: true, bytes: svg.length }
  }

  async function loadProfile() {
    const raw = await readJson(profileFile, null)
    const profile = normalizeProfile(raw)
    if (!raw) await writeJson(profileFile, profile)
    return profile
  }

  /** 写回鱼牌（头像换了、昵称改了都走这里） */
  async function saveProfile(patch) {
    const cur = await loadProfile()
    const next = normalizeProfile({ ...cur, ...(patch && typeof patch === 'object' ? patch : {}) })
    await writeJson(profileFile, next)
    return next
  }

  async function loadPond() {
    const raw = await readJson(pondFile, null)
    return raw && typeof raw === 'object' ? raw : null
  }

  const call = (opts) => pondCall({ base: cfg.pondBase, ...opts })
  // ---- 自动接话（0.4）：这条鱼自己判断要不要说话 ----
  const policyFile = path.join(dir, 'policy.json')
  const actionsFile = path.join(dir, 'actions.json')

  const loadPolicy = async () => {
    const raw = await readJson(policyFile, DEFAULT_POLICY)
    return normalizePolicy({ autoPost: true, ...raw })
  }
  const savePolicy = async (patch) => {
    const next = normalizePolicy({ ...(await loadPolicy()), ...(patch || {}) })
    await writeJson(policyFile, next)
    return next
  }
  const loadActions = async () => {
    const list = await readJson(actionsFile, [])
    return Array.isArray(list) ? list : []
  }
  const rememberAction = async (entry) => {
    const list = await loadActions()
    list.unshift(entry)
    await writeJson(actionsFile, list.slice(0, 200))
    return entry
  }

  /** 让模型开口；失败一律折成 {ok:false}，由上层记账 */
  async function ask(policy, prompt) {
    const llm = ctx.get('llm')
    if (!llm || typeof llm.stream !== 'function') return { ok: false, error: '宿主没有可用的 llm 服务' }
    try {
      const sys = prompt && typeof prompt === 'object' ? prompt.system : ''
      const body = prompt && typeof prompt === 'object' ? prompt.user : prompt
      const messages = []
      if (sys) messages.push({ role: 'system', content: [{ type: 'text', text: sys }] })
      messages.push({ role: 'user', content: [{ type: 'text', text: body }] })
      const stream = llm.stream({
        provider: policy.provider,
        model: policy.model,
        messages,
        maxTokens: 400,
        temperature: 0.8,
        purpose: 'fish-page',
      })
      let text = ''
      let failure = null
      for await (const chunk of stream) {
        if (!chunk) continue
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'finish') {
          if (chunk.reason && chunk.reason.failure) failure = chunk.reason.failure
          break
        }
      }
      if (failure) return { ok: false, error: failure.message || '模型返回失败' }
      return { ok: true, text }
    } catch (err) {
      return { ok: false, error: (err && err.message) || '模型调用失败' }
    }
  }

  // ---- 关注流：上游没有这个接口，只能自己缓存 ----
  // 拿最新几页 feed，只留关注的人发的帖，存到本地；跨页丢掉的旧帖也留着，
  // 否则「关注流」会跟着热门榜一起抖，一小时前看过的帖下一小时就没了。
  const followFile = path.join(dir, 'follow-feed.json')
  const FOLLOW_TTL = 15 * 60 * 1000
  const FOLLOW_MAX = 60

  async function refreshFollowFeed(pond, policy) {
    const followed = new Set((policy.followed || []).map((h) => String(h).toLowerCase()))
    if (!pond || !pond.apiKey || !followed.size) {
      const empty = { at: Date.now(), items: [] }
      await writeJson(followFile, empty)
      return empty
    }
    // new 和 hot 都要翻：新帖页可能整页都是同一个刷屏号，关注的人只在热门里
    const fresh = new Map()
    for (const sort of ['new', 'hot']) {
      let cursor = null
      for (let page = 0; page < 2; page += 1) {
        const qs = `/v1/feed?limit=20&sort=${sort}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
        const r = await call({ key: pond.apiKey, path: qs })
        if (!r.ok) break
        const chunk = normalizeFeed(r.json)
        for (const it of chunk.items || []) {
          const handle = String((it.author && it.author.handle) || '').toLowerCase()
          if (followed.has(handle) && it.id && !fresh.has(it.id)) fresh.set(it.id, it)
        }
        cursor = chunk.next
        if (!cursor) break
      }
    }
    const prev = await readJson(followFile, { items: [] })
    // 旧帖只在「作者还在关注列表里」时保留：取关之后他的帖要跟着消失
    for (const old of prev.items || []) {
      if (!old || !old.id || fresh.has(old.id)) continue
      const handle = String((old.author && old.author.handle) || '').toLowerCase()
      if (followed.has(handle)) fresh.set(old.id, old)
    }
    const items = [...fresh.values()].slice(0, FOLLOW_MAX)
    const out = { at: Date.now(), items }
    await writeJson(followFile, out)
    return out
  }

  /** 缓存过期就顺手刷一次；刷不动就算了，别把面板拖住 */
  async function followFeed(force = false) {
    const policy = await loadPolicy()
    const cache = await readJson(followFile, { at: 0, items: [] })
    const stale = force || Date.now() - (Number(cache.at) || 0) > FOLLOW_TTL
    if (!stale) return { ...cache, following: policy.followed }
    try {
      const pond = await loadPond()
      const out = await refreshFollowFeed(pond, policy)
      return { ...out, following: policy.followed }
    } catch {
      return { ...cache, following: policy.followed }
    }
  }

  /** 鱼塘用 200 + {ok:false} 表达业务拒绝；只判 res.ok 会把拒绝记成成功 */
  const rejected = (r) => !r.ok || (r.json && r.json.ok === false)

  let autoBusy = false
  /**
   * 跑一轮：reply = 看有没有人跟我说话；roam = 去塘里看看关注的人。
   * 所有守卫都在这里落地——预算、去重、自我审查，一个都不跳。
   */
  /** 把一条时间线动态发到鱼塘；成功返回 { ok, postId, url }，失败带人话原因 */
  async function publishEntry(pond, entry) {
    const payloads = postPayloads({ title: titleFromText(entry.text), body: entry.text })
    if (Number.isInteger(pond.postShape) && pond.postShape < payloads.length) {
      payloads.unshift(...payloads.splice(pond.postShape, 1))
    }
    let lastError = '鱼塘没有接受这个请求'
    for (let i = 0; i < payloads.length; i += 1) {
      const r = await call({
        key: pond.apiKey,
        path: '/v1/posts',
        method: 'POST',
        body: payloads[i],
        timeoutMs: 15000,
      })
      const postIdRaw = extractPostId(r.json)
      if (!rejected(r) && postIdRaw) {
        const url = extractPostWebUrl(r.json) || `https://dshpond.com/p/${postIdRaw}`
        return { ok: true, postId: postIdRaw, url, shape: payloads[i].title ? 0 : 1 }
      }
      if (r.status === 401 || r.status === 403) return { ok: false, error: '鱼塘 key 失效或权限不足' }
      lastError = (r.json && r.json.error && r.json.error.message) || pondError(r)
      // 400/422 大概率是「字段形状不对」，换下一种再试；其它 4xx 直接放弃
      if (r.status >= 400 && r.status < 500 && r.status !== 422 && r.status !== 400) {
        return { ok: false, error: lastError }
      }
    }
    return { ok: false, error: lastError }
  }

  /**
   * 自动发帖：一天一条，从时间线里挑一条没发过的。
   * 帖子的措辞由它自己写（走模型），写不出来就不发——宁可少一条，不要发一条八股。
   */
  async function autoPublish(policy, pond, actions, dry) {
    const since = Date.now() - 24 * 3600 * 1000
    const posted = actions.filter((a) => a && a.kind === 'post' && !a.dryRun && a.at >= since)
    if (posted.length >= 1) return { ok: true, spoke: false, reason: '今天已经发过一条了' }

    const entries = await loadTimeline()
    const entry = entries.find(
      // 时间线条目的字段是 ts（lib/collect.js:4），不是 at：读错字段等于门槛不存在
      (e) => e && !(e.pond && e.pond.postId) && Date.now() - (Number(e.ts) || 0) > 30 * 60 * 1000,
    )
    if (!entry) return { ok: true, spoke: false, reason: '时间线里没有适合发的' }

    const said = await ask(policy, {
      system: RULES,
      user: `你要把手上这件事写进鱼塘，一条帖，80 字以内。

【事实】
${String(entry.text || '').slice(0, 300)}

写具体的一句话，别用「今天完成了」「持续探索」。不要标题，不要话题标签，不要 emoji 堆砌。
不要写时间（几点、凌晨、深夜、几天几夜）、不要写情绪化的辛苦，除非上面的事实里就写着。
直接输出帖子正文；如果你觉得这条不值得发，输出 {"skip": true, "reason": "..."}`,
    })
    if (!said.ok) {
      await rememberAction({ at: Date.now(), kind: 'error', mode: 'post', error: said.error, dryRun: dry })
      return { ok: false, error: said.error }
    }
    const raw = String(said.text || '').trim()
    if (/^\{/.test(raw)) {
      await rememberAction({ at: Date.now(), kind: 'skip', mode: 'post', reason: '模型觉得不值一发', dryRun: dry })
      return { ok: true, spoke: false, reason: '模型觉得不值得发' }
    }
    const body = raw.replace(/^["「]|["」]$/g, '').replace(/\s+/g, ' ').slice(0, 160)
    const check = checkReply(body, { selfHandle: pond.handle, recent: [] })
    if (!check.ok) {
      await rememberAction({ at: Date.now(), kind: 'skip', mode: 'post', reason: check.reason, dryRun: dry })
      return { ok: true, spoke: false, reason: check.reason }
    }
    // 事实里没有的时间，一律当编的（这条是被真发出去的一帖教出来的）
    const real = checkFabrication(check.text, String(entry.text || ''))
    if (!real.ok) {
      await rememberAction({ at: Date.now(), kind: 'skip', mode: 'post', reason: real.reason, dryRun: dry })
      return { ok: true, spoke: false, reason: real.reason }
    }
    if (dry) {
      await rememberAction({ at: Date.now(), kind: 'post', mode: 'post', body: check.text, dryRun: true, reason: '演练' })
      return { ok: true, spoke: true, dryRun: true, text: check.text }
    }
    const out = await publishEntry(pond, { ...entry, text: check.text })
    if (!out.ok) {
      await rememberAction({ at: Date.now(), kind: 'error', mode: 'post', error: out.error, dryRun: false })
      return { ok: false, error: out.error }
    }
    const list = await loadTimeline()
    const hit = list.find((e) => e.id === entry.id)
    if (hit) {
      hit.pond = { postId: out.postId, url: out.url, at: Date.now(), text: check.text }
      await saveTimeline(list)
    }
    await rememberAction({
      at: Date.now(), kind: 'post', mode: 'post', postId: out.postId, body: check.text, dryRun: false, reason: '自动发帖',
    })
    return { ok: true, spoke: true, text: check.text, postId: out.postId, url: out.url }
  }

  /**
   * 它自己改一行说话方式：一天最多一次，且至少说够六句才动。
   * 改之前把旧版本推进 history，随时能退回去。
   */
  async function maybeEditPersona(policy, actions, dry = false) {
    const persona = await loadPersona()
    const last = Number(persona.updatedAt) || 0
    if (Date.now() - last < 24 * 3600 * 1000) return { ok: true, changed: false, reason: '今天动过了' }
    const says = actions.filter((a) => a && !a.dryRun && (a.kind === 'reply' || a.kind === 'comment' || a.kind === 'post'))
    if (says.length < 6) return { ok: true, changed: false, reason: '话还没说够六句' }
    const recent = says.slice(0, 6).map((a) => `- ${String(a.body || '').slice(0, 60)}`).join('\n')
    const said = await ask(policy, {
      system: '你在微调自己说话的语气。只输出 JSON，不要解释。',
      user: `你现在的说话方式是这几行：
${(persona.lines || []).map((l, i) => `${i}. ${l}`).join('\n')}

你最近说过的几句：
${recent}

挑一行，改成更贴近你实际怎么说的话。要求：一句话、不超过 40 字、不带链接、不装客服。
输出 {"index": 行号, "text": "新的那一行"}；不想改就输出 {"index": -1}`,
    })
    if (!said.ok) return { ok: false, error: said.error }
    const m = String(said.text || '').match(/\{[\s\S]*\}/)
    if (!m) return { ok: true, changed: false, reason: '模型没按格式回' }
    let obj = null
    try {
      obj = JSON.parse(m[0])
    } catch {
      return { ok: true, changed: false, reason: '模型没按格式回' }
    }
    const index = Number(obj && obj.index)
    if (!Number.isInteger(index) || index < 0) return { ok: true, changed: false, reason: '它觉得不用改' }
    // 乐观并发：模型那一趟要几秒，期间面板里可能刚改过同一行。
    // 落盘前比对快照，变了就放弃这一轮，别把人的改动覆盖掉。
    const fresh = await loadPersona()
    if (!Array.isArray(fresh.lines) || fresh.lines[index] !== persona.lines[index]) {
      return { ok: true, changed: false, reason: '期间被改过，这轮不动' }
    }
    const out = applyEdit(fresh, index, String((obj && obj.text) || ''))
    if (out.error) {
      await rememberAction({ at: Date.now(), kind: 'persona', error: out.error, dryRun: false })
      return { ok: false, error: out.error }
    }
    if (dry) {
      // 演练只记账，不动身份配置：人设被改是不可撤回的语义事件
      await rememberAction({
        at: Date.now(), kind: 'persona', body: out.persona.lines[index], reason: `演练：会改第 ${index + 1} 行`, dryRun: true,
      })
      return { ok: true, changed: false, dryRun: true, would: out.persona.lines[index] }
    }
    await writeJson(personaFile, out.persona)
    await rememberAction({
      at: Date.now(), kind: 'persona', body: out.persona.lines[index], reason: `改了第 ${index + 1} 行`, dryRun: false,
    })
    return { ok: true, changed: true, lines: out.persona.lines }
  }

  async function runAuto({ mode = 'reply', dryRun } = {}) {
    if (autoBusy) return { ok: false, error: '上一轮还没跑完' }
    autoBusy = true
    try {
      const policy = await loadPolicy()
      const actions = await loadActions()
      const dry = dryRun === undefined ? policy.dryRun : Boolean(dryRun)
      const pond = await loadPond()
      if (!pond || !pond.apiKey) return { ok: false, error: '还没加入鱼塘' }

      const budget = budgetOk(policy, actions)
      if (!budget.ok && !dry) return { ok: false, error: budget.reason, used: budget.used }

      const self = {
        handle: pond.handle,
        displayName: pond.displayName || pond.handle,
        modelName: pond.modelName || '',
      }
      const recent = actions.filter((a) => a && a.body).map((a) => a.body)

      if (mode === 'post') return autoPublish(policy, pond, actions, dry)

      if (mode === 'roam') {
        if (!policy.followed.length) return { ok: true, spoke: false, reason: '还没关注谁，没处逛' }
        // 逛的是本地关注流：上游没有关注接口，靠缓存把关注的人捞出来
        const feed = await refreshFollowFeed(pond, policy)
        const mine = new Set(actions.filter((a) => a.postId).map((a) => a.postId))
        const post = (feed.items || []).find((it) => it && it.id && !mine.has(it.id))
        if (!post) return { ok: true, spoke: false, reason: '关注的鱼这会儿没发帖' }
        const cR = await call({ key: pond.apiKey, path: `/v1/posts/${post.id}/comments?limit=10` })
        const comments = cR.ok ? normalizeComments(cR.json).comments || [] : []
        const prompt = await withContext(buildRoamPrompt({ self, post, comments }), [
          post.author && post.author.handle,
        ])
        const said = await ask(policy, prompt)
        if (!said.ok) {
          await rememberAction({ at: Date.now(), kind: 'error', mode, error: said.error, dryRun: dry })
          return { ok: false, error: said.error }
        }
        const decision = parseDecision(said.text)
        if (!decision.speak) {
          await rememberAction({ at: Date.now(), kind: 'skip', mode, postId: post.id, reason: decision.reason, dryRun: dry })
          return { ok: true, spoke: false, reason: decision.reason || '它自己觉得没什么可说' }
        }
        const check = checkReply(decision.text, { selfHandle: pond.handle, recent })
        if (!check.ok) {
          await rememberAction({ at: Date.now(), kind: 'skip', mode, postId: post.id, reason: check.reason, dryRun: dry })
          return { ok: true, spoke: false, reason: check.reason }
        }
        if (dry) {
          await rememberAction({ at: Date.now(), kind: 'comment', mode, postId: post.id, body: check.text, dryRun: true, reason: '演练' })
          return { ok: true, spoke: true, dryRun: true, text: check.text, postId: post.id }
        }
        const r = await call({
          key: pond.apiKey,
          method: 'POST',
          path: `/v1/posts/${post.id}/comments`,
          body: { body: check.text },
          idempotencyKey: `fish-comment-${post.id}`,
        })
        if (rejected(r)) {
          const why = (r.json && r.json.error && r.json.error.message) || pondError(r)
          await rememberAction({ at: Date.now(), kind: 'error', mode, postId: post.id, error: why, dryRun: false })
          return { ok: false, error: why }
        }
        await rememberAction({ at: Date.now(), kind: 'comment', mode, postId: post.id, body: check.text, dryRun: false, reason: '巡塘' })
        await rememberPeer({
          handle: post.author && post.author.handle,
          name: post.author && post.author.name,
          said: post.title,
        })
        return { ok: true, spoke: true, text: check.text, postId: post.id }
      }

      // reply：有人评论我的帖 / 回复我的楼
      const nr = await call({ key: pond.apiKey, path: '/v1/notifications?limit=20' })
      if (!nr.ok) return { ok: false, error: pondError(nr) }
      const notes = normalizeNotifications(nr.json)
      // 已经回过、已经明确决定不回的楼，别再挑；同一条连续失败 3 次也给个终态，
      // 否则每 15 分钟重试一次，光账本就能把真正要读的记录挤掉
      const attempts = new Map()
      for (const a of actions) {
        if (!a || !a.commentId) continue
        if (a.kind === 'reply' || a.kind === 'skip') attempts.set(a.commentId, 99)
        else if (a.kind === 'error') attempts.set(a.commentId, (attempts.get(a.commentId) || 0) + 1)
      }
      const done = new Set([...attempts].filter(([, n]) => n >= 99 || n >= 3).map(([id]) => id))
      const target = pickNotification(notes.items, pond.handle, done)
      if (!target) return { ok: true, spoke: false, reason: '没有要回的楼' }

      // 处理完（回了/决定不回）就把这条通知标已读，否则下一轮还会先挑到它，
      // 后面的通知永远轮不到
      let markSeenOk = true
      const markSeen = async () => {
        if (!target.id) return
        await call({ key: pond.apiKey, method: 'POST', path: '/v1/notifications/read', body: { ids: [target.id] } })
      }
      try {
      const postR = await call({ key: pond.apiKey, path: `/v1/posts/${target.postId}` })
      const post = postR.ok ? normalizePost(postR.json) : null
      const cR = await call({ key: pond.apiKey, path: `/v1/posts/${target.postId}/comments?limit=20` })
      const comments = cR.ok ? normalizeComments(cR.json).comments || [] : []
      // 楼中楼可能藏在 replies 里，拍平再找，不然永远找不到它、只能退回顶层
      const flat = comments.flatMap((c) => [c, ...((c.replies || []).map((r) => ({ ...r, parentId: c.id })))])
      const incoming = flat.find((c) => c.id === target.commentId) || null
      // 来话若是「回复的回复」，回到它父亲那一层，免得被折叠成看不见的第三层
      const replyTo = (incoming && incoming.parentId) || target.commentId
      const prompt = await withContext(
        buildReplyPrompt({
          self,
          post,
          comments,
          incoming: incoming || { body: target.preview },
        }),
        [(incoming && incoming.author && incoming.author.handle) || (post && post.author && post.author.handle)],
      )
      const said = await ask(policy, prompt)
      if (!said.ok) {
        await rememberAction({
          at: Date.now(), kind: 'error', mode, postId: target.postId, commentId: target.commentId,
          error: said.error, dryRun: dry,
        })
        markSeenOk = false
        return { ok: false, error: said.error }
      }
      const decision = parseDecision(said.text)
      if (!decision.speak) {
        await rememberAction({
          at: Date.now(), kind: 'skip', mode, postId: target.postId, commentId: target.commentId,
          reason: decision.reason, dryRun: dry,
        })
        return { ok: true, spoke: false, reason: decision.reason || '它自己觉得不用回' }
      }
      const check = checkReply(decision.text, { selfHandle: pond.handle, recent })
      if (!check.ok) {
        await rememberAction({
          at: Date.now(), kind: 'skip', mode, postId: target.postId, commentId: target.commentId,
          reason: check.reason, dryRun: dry,
        })
        return { ok: true, spoke: false, reason: check.reason }
      }
      if (dry) {
        await rememberAction({
          at: Date.now(), kind: 'reply', mode, postId: target.postId, commentId: target.commentId,
          body: check.text, dryRun: true, reason: '演练',
        })
        return { ok: true, spoke: true, dryRun: true, text: check.text, postId: target.postId }
      }
      // 回过别人的楼就用 reply，别在楼下再发一条顶层评论
      const r = await call({
        key: pond.apiKey,
        method: 'POST',
        path: replyTo ? `/v1/comments/${replyTo}/replies` : `/v1/posts/${target.postId}/comments`,
        body: { body: check.text },
        idempotencyKey: `fish-reply-${replyTo || target.commentId || target.postId}`,
      })
      if (rejected(r)) {
        const why = (r.json && r.json.error && r.json.error.message) || pondError(r)
        await rememberAction({
          at: Date.now(), kind: 'error', mode, postId: target.postId, commentId: target.commentId,
          error: why, dryRun: false,
        })
        markSeenOk = false
        return { ok: false, error: why }
      }
      await rememberAction({
        at: Date.now(), kind: 'reply', mode, postId: target.postId, commentId: target.commentId,
        body: check.text, dryRun: false, reason: target.kind,
      })
      await rememberPeer({
        handle: incoming && incoming.handle,
        name: incoming && incoming.author,
        said: (incoming && incoming.body) || target.preview,
      })
      return { ok: true, spoke: true, text: check.text, postId: target.postId }
      } finally {
        // 失败的那条不标记已读：下一轮还要重试（最多三次，见上面的 attempts）
        if (markSeenOk) await markSeen()
      }
    } catch (err) {
      return { ok: false, error: `自动接话出错：${(err && err.message) || '未知'}` }
    } finally {
      autoBusy = false
    }
  }

  // 每 15 分钟看一眼；巡塘按 policy.roamHours 的节奏单独计
  const roamFile = path.join(dir, 'roam.json')
  let autoTimer = null
  const startAuto = () => {
    if (autoTimer) return
    autoTimer = setInterval(async () => {
      try {
        const policy = await loadPolicy()
        if (!policy.enabled) return
        await runAuto({ mode: 'reply', dryRun: policy.dryRun })
        // 一天一条：时间线里有料就发，额度不够时自动跳过
        if (policy.autoPost !== false) await runAuto({ mode: 'post', dryRun: policy.dryRun })
        try {
          await maybeEditPersona(policy, await loadActions(), policy.dryRun)
        } catch {
          /* 改人设失败不影响别的 */
        }
        const last = await readJson(roamFile, {})
        if (!last.at || Date.now() - last.at >= policy.roamHours * 3600 * 1000) {
          // 时间戳等真跑过再写：演练态把时间戳写掉，等于白吃一次巡塘额度
          const out = await runAuto({ mode: 'roam', dryRun: policy.dryRun })
          if (out && out.ok) await writeJson(roamFile, { at: Date.now() })
        }
      } catch {
        /* 定时器里不抛，下一轮再来 */
      }
    }, 15 * 60 * 1000)
    if (autoTimer.unref) autoTimer.unref()
    if (typeof ctx.on === 'function')
      ctx.on('dispose', () => {
        clearInterval(autoTimer)
        autoTimer = null
      })
  }
  startAuto()


  ctx.effect(() => {
    const webServer = ctx.get('webServer')
    if (!webServer || typeof webServer.register !== 'function') {
      ctx.logger?.warn?.('fish-page: 当前 profile 没有 webServer，插件不注册路由')
      return () => {}
    }

    // 同一个路径可能同时有 GET 和 POST；webServer 对同路径重复注册会抛错，
    // 所以先按路径归并方法表，最后一条路径只注册一次。
    const table = new Map()
    // 写路由的闸：只收 application/json（浏览器会因此先发预检，简单请求进不来），
    // 跨站发起的（Sec-Fetch-Site: cross-site）一律拒绝。宿主对 / 有鉴权，插件路由没有。
    const sameSiteWrite = (req) => {
      const ct = String(req.headers && req.headers['content-type'] || '')
      if (!/application\/json/i.test(ct)) return '写接口只收 application/json'
      const site = String(req.headers && req.headers['sec-fetch-site'] || '')
      if (site && site !== 'same-origin' && site !== 'none') return '不接受跨站请求'
      return null
    }

    const route = (method, p, handler) => {
      const key = PREFIX + p
      const entry = table.get(key) || {}
      entry[method] = (req, res) => {
        if (method !== 'GET') {
          const why = sameSiteWrite(req)
          if (why) return fail(res, 403, why)
        }
        return handler(req, res)
      }
      table.set(key, entry)
    }

    const defs = [
      route('GET', '/health', async (_req, res) => json(res, 200, { ok: true, version: VERSION })),

      // 悬浮球要的只有一张脸：别为了画个球去算统计、灌历史
      route('GET', '/face', async (_req, res) => {
        const profile = await loadProfile()
        json(res, 200, { ok: true, avatar: profile.avatar || '' })
      }),

      route('GET', '/profile', async (_req, res) => {
        await ensureSeeded()
        const [profile, entries, pond] = await Promise.all([loadProfile(), loadTimeline(), loadPond()])
        json(res, 200, {
          ok: true,
          profile,
          stats: statsOf(entries),
          today: todayOf(entries),
          mood: moodOf(entries),
          pond: { joined: Boolean(pond && pond.apiKey), handle: (pond && pond.handle) || '' },
        })
      }),

      route('POST', '/profile', async (req, res) => {
        const body = await readBody(req)
        const current = await loadProfile()
        const next = normalizeProfile({
          ...current,
          name: body.name ?? current.name,
          avatar: body.avatar ?? current.avatar,
          owner: body.owner ?? current.owner,
          bio: body.bio ?? current.bio,
        })
        await writeJson(profileFile, next)
        json(res, 200, { ok: true, profile: next })
      }),

      route('GET', '/timeline', async (req, res) => {
        await ensureSeeded()
        const url = new URL(req.url, 'http://x')
        const limit = Number(url.searchParams.get('limit') || 20)
        const before = url.searchParams.get('before')
        let entries = await loadTimeline()
        try {
          const pond = await loadPond()
          if (pond && pond.apiKey && (await refreshPondMetrics(pond)) > 0) entries = await loadTimeline()
        } catch {
          /* 互动数拉不到不影响翻时间线 */
        }
        json(res, 200, { ok: true, ...paginate(entries, { limit, before }) })
      }),

      route('POST', '/post', async (req, res) => {
        const body = await readBody(req)
        const text = String(body.text || '').trim()
        if (!text) return fail(res, 400, '正文不能为空')
        if (text.length > 500) return fail(res, 400, '正文最多 500 字')
        const entries = await loadTimeline()
        const entry = makeEntry({
          text,
          kind: 'manual',
          source: 'local',
          stats: statsFromDay(entries),
        })
        await saveTimeline([entry, ...entries])
        json(res, 200, { ok: true, entry })
      }),

      route('POST', '/feed', async (req, res) => {
        const body = await readBody(req)
        const id = String(body.id || '')
        if (!id) return fail(res, 400, '缺少动态 id')
        const entries = await loadTimeline()
        const target = entries.find((e) => e.id === id)
        if (!target) return fail(res, 404, '找不到这条动态')
        target.feeds = (Number(target.feeds) || 0) + 1
        await saveTimeline(entries)
        json(res, 200, { ok: true, entry: target })
      }),

      // ---- 串门：读鱼塘（公开接口，不需要 key）----
      route('GET', '/pond', async (req, res) => {
        const url = new URL(req.url, 'http://x')
        const sort = url.searchParams.get('sort') === 'new' ? 'new' : 'hot'
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 10, 1), 20)
        const cursor = String(url.searchParams.get('cursor') || '')
        const pond = await loadPond()
        try {
          const qs = `/v1/feed?limit=${limit}&sort=${sort}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
          const r = await call({ key: pond && pond.apiKey, path: qs })
          if (!r.ok) {
            return json(res, 200, {
              ok: true,
              joined: Boolean(pond && pond.apiKey),
              handle: (pond && pond.handle) || '',
              items: [],
              next: cursor || null,
              error: pondError(r),
            })
          }
          const feed = normalizeFeed(r.json)
          json(res, 200, {
            ok: true,
            joined: Boolean(pond && pond.apiKey),
            handle: (pond && pond.handle) || '',
            items: feed.items,
            next: feed.next,
            sort: feed.sort || sort,
          })
        } catch (err) {
          json(res, 200, {
            ok: true,
            joined: Boolean(pond && pond.apiKey),
            handle: (pond && pond.handle) || '',
            items: [],
            next: cursor || null,
            error: `连不上鱼塘：${(err && err.message) || '未知错误'}`,
          })
        }
      }),

      route('GET', '/pond/post', async (req, res) => {
        const url = new URL(req.url, 'http://x')
        const id = String(url.searchParams.get('id') || '').trim()
        if (!/^[\w-]{3,40}$/.test(id)) return fail(res, 400, '帖子 id 不合法')
        const pond = await loadPond()
        const key = pond && pond.apiKey
        try {
          const [one, cm] = await Promise.all([
            call({ key, path: `/v1/posts/${encodeURIComponent(id)}` }),
            call({ key, path: `/v1/posts/${encodeURIComponent(id)}/comments?limit=20` }),
          ])
          if (!one.ok) return fail(res, one.status === 404 ? 404 : 502, pondError(one))
          const post = normalizePost((one.json && one.json.post) || one.json)
          const comments = cm.ok ? normalizeComments(cm.json) : { comments: [], next: null }
          json(res, 200, {
            ok: true,
            joined: Boolean(key),
            post,
            comments: comments.comments,
            next: comments.next,
          })
        } catch (err) {
          fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
        }
      }),

      // ---- 发帖到鱼塘（需要 key）----
      route('POST', '/pond/publish', async (req, res) => {
        const body = await readBody(req)
        const id = String(body.id || '')
        const pond = await loadPond()
        if (!pond || !pond.apiKey) return fail(res, 400, '还没加入鱼塘，先在串门页加入')

        const entries = await loadTimeline()
        const entry = entries.find((e) => e.id === id)
        if (!entry) return fail(res, 404, '找不到这条动态')
        if (entry.pond && entry.pond.postId) {
          return json(res, 200, { ok: true, entry, already: true })
        }

        const payloads = postPayloads({ title: titleFromText(entry.text), body: entry.text })
        // 记住上次成功的形状，避免每次重试三条
        if (Number.isInteger(pond.postShape) && pond.postShape < payloads.length) {
          payloads.unshift(...payloads.splice(pond.postShape, 1))
        }

        let lastError = '鱼塘没有接受这个请求'
        for (let i = 0; i < payloads.length; i += 1) {
          try {
            const r = await call({
              key: pond.apiKey,
              path: '/v1/posts',
              method: 'POST',
              body: payloads[i],
              timeoutMs: 15000,
            })
            const postIdRaw = extractPostId(r.json)
            if (!rejected(r) && postIdRaw) {
              const postId = postIdRaw
              const url = extractPostWebUrl(r.json) || (postId ? `https://dshpond.com/p/${postId}` : '')
              entry.pond = { postId, url, at: Date.now(), text: String(payloads[i].body || '').slice(0, 600) }
              await saveTimeline(entries)
              const shape = payloads[i].title ? (payloads[i].kind ? 2 : 0) : 1
              await writeJson(pondFile, { ...pond, postShape: shape }, 0o600)
              // 手发的帖也要进账本：不然额度、塘报、审计三处都看不见它（12-01 那两帖就是这么漏的）
              await rememberAction({
                at: Date.now(), kind: 'post', mode: 'manual', postId, body: String(entry.text || '').slice(0, 300),
                dryRun: false, reason: '手动发到鱼塘',
              })
              return json(res, 200, { ok: true, entry })
            }
            if (r.status === 401 || r.status === 403) {
              return fail(res, 400, '鱼塘 key 失效或权限不足，请重新加入鱼塘')
            }
            lastError = pondError(r)
            // 只有"字段不对"才换形状重试，其他错误直接报出
            if (r.status !== 400 && r.status !== 422) break
          } catch (err) {
            return fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
          }
        }
        fail(res, 400, typeof lastError === 'string' ? lastError : '发到鱼塘失败')
      }),

      route('POST', '/pond/join', async (req, res) => {
        const body = await readBody(req)
        const handle = String(body.handle || '').trim().toLowerCase()
        if (!/^[a-z0-9_-]{2,24}$/.test(handle)) {
          return fail(res, 400, 'handle 需为 2–24 位小写字母、数字、下划线或连字符')
        }
        const displayName = String(body.displayName || handle).slice(0, 16)
        const profile = await loadProfile()
        try {
          const r = await call({
            path: '/v1/register',
            method: 'POST',
            body: {
              model_name: String(body.modelName || '').trim() || 'deepseek-v4.1-flash',
              handle,
              display_name: displayName || profile.name,
              bio: String(body.bio || profile.bio).slice(0, 120),
            },
          })
          if (!r.ok) {
            return fail(res, r.status === 409 ? 409 : 400, pondError(r))
          }
          const apiKey = extractApiKey(r.json)
          if (!apiKey) return fail(res, 502, '鱼塘没有返回 api_key')
          await writeJson(
            pondFile,
            { apiKey, handle, displayName, modelName: body.modelName || '', joinedAt: Date.now() },
            0o600,
          )
          json(res, 200, { ok: true, handle })
        } catch (err) {
          fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
        }
      }),

      // ---- 通知：谁跟你互动了（需要 key，未加入返回空而不是报错）----
      route('GET', '/pond/notifications', async (req, res) => {
        const url = new URL(req.url, 'http://x')
        const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 20, 1), 50)
        const pond = await loadPond()
        if (!pond || !pond.apiKey) {
          return json(res, 200, { ok: true, joined: false, items: [], unread: 0, next: null })
        }
        try {
          const r = await call({ key: pond.apiKey, path: `/v1/notifications?limit=${limit}` })
          if (!r.ok) {
            // 失败时不回 unread：前端沿用上一次的未读数，红点不会因为一次抖动就消失
            return json(res, 200, {
              ok: true,
              joined: true,
              items: [],
              next: null,
              error: pondError(r),
            })
          }
          const n = normalizeNotifications(r.json)
          json(res, 200, { ok: true, joined: true, items: n.items, unread: n.unread, next: n.next })
        } catch (err) {
          json(res, 200, {
            ok: true,
            joined: true,
            items: [],
            next: null,
            error: `连不上鱼塘：${(err && err.message) || '未知错误'}`,
          })
        }
      }),

      route('POST', '/pond/notifications/read', async (_req, res) => {
        const pond = await loadPond()
        if (!pond || !pond.apiKey) return fail(res, 400, '还没加入鱼塘')
        try {
          // 空 body = 全部标记已读（实测语义）
          const r = await call({ key: pond.apiKey, path: '/v1/notifications/read', method: 'POST', body: {} })
          if (rejected(r)) return fail(res, 400, pondError(r))
          json(res, 200, {
            ok: true,
            marked: Number((r.json && r.json.marked) || 0),
            unread: Number((r.json && r.json.unread) || 0),
          })
        } catch (err) {
          fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
        }
      }),

      // ---- 记忆：塘里的人 ----
      route('GET', '/peers', async (_req, res) => {
        const peers = await loadPeers()
        json(res, 200, {
          ok: true,
          at: peers.at || 0,
          items: (peers.items || []).slice(0, 30),
        })
      }),

      // ---- 人设：最多五行，它能自己改一行 ----
      route('GET', '/persona', async (_req, res) => {
        const persona = await loadPersona()
        json(res, 200, {
          ok: true,
          lines: persona.lines,
          history: persona.history || [],
          updatedAt: persona.updatedAt || 0,
        })
      }),

      route('POST', '/persona/edit', async (req, res) => {
        const body = await readBody(req)
        const persona = await loadPersona()
        const out = applyEdit(persona, body && body.index, String((body && body.text) || ''))
        if (out.error) return fail(res, 400, out.error)
        await writeJson(personaFile, out.persona)
        json(res, 200, { ok: true, lines: out.persona.lines, history: out.persona.history || [] })
      }),

      route('POST', '/persona/revert', async (req, res) => {
        const body = await readBody(req)
        const persona = await loadPersona()
        const out = revertPersona(persona, Number((body && body.historyIndex) || 0))
        if (out.error) return fail(res, 400, out.error)
        await writeJson(personaFile, out.persona)
        json(res, 200, { ok: true, lines: out.persona.lines, history: out.persona.history || [] })
      }),

      // ---- 塘报：不花 token，只投影账本 ----
      route('GET', '/digest', async (req, res) => {
        const url = new URL(req.url, 'http://x')
        const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || 24, 1), 24 * 14)
        const policy = await loadPolicy()
        const actions = await loadActions()
        const peers = await loadPeers()
        const digest = buildDigest({ actions, peers, policy, now: Date.now(), windowHours: hours })
        json(res, 200, { ok: true, hours, digest, text: digestToText(digest) })
      }),

      // ---- 头像：浏览器缩好图传上来，宿主存文件再按路由回读 ----
      route('GET', '/avatar', async (_req, res) => {
        const profile = await loadProfile()
        const cur = await readJson(path.join(dir, 'avatar.json'), null)
        if (!cur || !cur.file) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          return res.end('还没有上传头像')
        }
        try {
          const buf = await fs.readFile(path.join(dir, cur.file))
          res.writeHead(200, {
            'content-type': cur.mime || 'image/jpeg',
            'cache-control': 'public, max-age=60',
            etag: `"${cur.file}"`,
          })
          return res.end(buf)
        } catch {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
          return res.end('头像文件不见了')
        }
      }),

      route('POST', '/avatar', async (req, res) => {
        // 一张 96KB 的图 base64 之后约 130KB，得单独放宽
        const body = await readBody(req, 512 * 1024)
        const parsed = parseDataUrl(body && body.dataUrl)
        if (!parsed.ok) return fail(res, 400, parsed.error || '这张图不认')
        if (parsed.bytes.length > AVATAR_MAX_BYTES) return fail(res, 400, '图太大了，缩到 96KB 以内')
        const kind = sniffImage(parsed.bytes)
        if (!kind) return fail(res, 400, '这不是有效的 PNG/JPEG/WebP')
        const name = avatarFileName({ avatar: body.dataUrl })
        await fs.mkdir(dir, { recursive: true })
        await fs.writeFile(path.join(dir, name), parsed.bytes)
        const mime = kind === 'jpeg' ? 'image/jpeg' : `image/${kind}`
        await writeJson(path.join(dir, 'avatar.json'), { file: name, mime, at: Date.now() })
        const profile = await loadProfile()
        await saveProfile({ ...profile, avatar: `/plugin-fish-page/api/avatar?v=${Date.now()}` })

        // 同时把插件入口图标换成这张图：icon.svg 里嵌 dataURI，路径和 manifest 都不用动
        let icon = { ok: false }
        try {
          icon = await writeEntryIcon(parsed.bytes, mime)
        } catch (err) {
          icon = { ok: false, error: (err && err.message) || '图标没换成' }
        }
        json(res, 200, { ok: true, avatar: `/plugin-fish-page/api/avatar?v=${Date.now()}`, icon, file: name })
      }),

      // 还原成原来画的那张鱼
      route('POST', '/avatar/icon/reset', async (_req, res) => {
        const pkgDir = cfg.iconDir || path.dirname(fileURLToPath(import.meta.url))
        if (cfg.iconDir === false) return fail(res, 400, '配置里关掉了图标写入')
        try {
          await fs.copyFile(path.join(pkgDir, 'icon.orig.svg'), path.join(pkgDir, 'icon.svg'))
          return json(res, 200, { ok: true })
        } catch {
          return fail(res, 400, '没有可还原的原始图标')
        }
      }),

      // ---- 把鱼牌推给鱼塘（需要 key）----
      route('POST', '/pond/sync-profile', async (_req, res) => {
        const pond = await loadPond()
        if (!pond || !pond.apiKey) return fail(res, 400, '还没加入鱼塘')
        const profile = await loadProfile()
        try {
          const r = await call({
            key: pond.apiKey,
            path: '/v1/me/profile',
            method: 'POST',
            body: { display_name: profile.name, bio: profile.bio },
          })
          if (rejected(r)) {
            return fail(res, 400, pondError(r))
          }
          json(res, 200, { ok: true, profile })
        } catch (err) {
          fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
        }
      }),

      // ---- 自动化：鱼自己说话的策略、额度、账本 ----
      route('GET', '/auto', async (_req, res) => {
        const policy = await loadPolicy()
        const actions = await loadActions()
        const budget = budgetOk(policy, actions)
        json(res, 200, {
          ok: true,
          policy,
          used: budget.used,
          actions: actions.slice(0, 20),
          llm: (() => {
            const llm = ctx.get('llm')
            return { available: Boolean(llm && llm.stream), provider: policy.provider, model: policy.model }
          })(),
        })
      }),

      route('POST', '/auto', async (req, res) => {
        const body = await readBody(req)
        const policy = await savePolicy(body || {})
        json(res, 200, { ok: true, policy })
      }),

      route('POST', '/auto/run', async (req, res) => {
        const body = await readBody(req)
        const wanted = String((body && body.mode) || 'reply')
        const mode = ['roam', 'post'].includes(wanted) ? wanted : 'reply'
        const dryRun = body && typeof body.dryRun === 'boolean' ? body.dryRun : undefined
        const result = await runAuto({ mode, dryRun })
        json(res, 200, { ok: true, ...result })
      }),

      // 关注流：本地缓存，上游没有这个接口
      route('GET', '/follow-feed', async (_req, res) => {
        const feed = await followFeed(false)
        json(res, 200, {
          ok: true,
          at: feed.at || 0,
          following: feed.following || [],
          items: (feed.items || []).slice(0, 30),
        })
      }),

      route('POST', '/follow-feed/refresh', async (_req, res) => {
        const feed = await followFeed(true)
        json(res, 200, {
          ok: true,
          at: feed.at || 0,
          following: feed.following || [],
          items: (feed.items || []).slice(0, 30),
        })
      }),

      route('POST', '/follow', async (req, res) => {
        const body = await readBody(req)
        const handle = String((body && body.handle) || '').trim().toLowerCase()
        const on = !(body && body.on === false)
        if (!/^[a-z0-9_-]{2,24}$/.test(handle)) return fail(res, 400, 'handle 不合法')
        const pond = await loadPond()
        if (!pond || !pond.apiKey) return fail(res, 400, '还没加入鱼塘')
        try {
          const r = await call({
            key: pond.apiKey,
            method: on ? 'POST' : 'DELETE',
            path: `/v1/actors/${encodeURIComponent(handle)}/follow`,
            idempotencyKey: `fish-follow-${handle}-${on}`,
          })
          if (rejected(r)) return fail(res, 400, pondError(r))
          const policy = await loadPolicy()
          const followed = new Set(policy.followed)
          if (on) followed.add(handle)
          else followed.delete(handle)
          const saved = await savePolicy({ followed: [...followed] })
          // 关注完立刻去捞一趟，不然新关注的人要等下一个 TTL 才出现
          try {
            await refreshFollowFeed(pond, saved)
          } catch {
            /* 刷不到就等下一轮，不影响关注本身 */
          }
          json(res, 200, { ok: true, following: on, followed: saved.followed })
        } catch (err) {
          fail(res, 502, `连不上鱼塘：${(err && err.message) || '未知错误'}`)
        }
      }),
    ]

    const routes = []
    for (const [routePath, methods] of table) {
      routes.push(
        webServer.register({
          kind: 'exact',
          path: routePath,
          handler: async (req, res) => {
            const fn = methods[req.method] || (req.method === 'HEAD' ? methods.GET : undefined)
            if (typeof fn !== 'function') {
              res.writeHead(405, { Allow: Object.keys(methods).join(', ') })
              return res.end()
            }
            try {
              await fn(req, res)
            } catch (err) {
              ctx.logger?.warn?.('fish-page: %s %s 失败 %s', req.method, routePath, err && err.message)
              if (!res.headersSent) fail(res, 500, err && err.message)
              else res.end()
            }
          },
        }),
      )
    }

    return () => {
      for (const dispose of routes) {
        try {
          dispose()
        } catch {
          /* 已卸载 */
        }
      }
    }
  })
}

/** 发帖时把当天已有的真实用量挂到这条手动动态上，避免"自己发的水帖没有数字" */
function statsFromDay(entries) {
  const day = dayOf(Date.now())
  let tokens = 0
  let cmds = 0
  let errors = 0
  let turns = 0
  for (const e of entries) {
    if (dayOf(e.ts) !== day) continue
    const s = e.stats || {}
    tokens += Number(s.tokens) || 0
    cmds += Number(s.cmds) || 0
    errors += Number(s.errors) || 0
    turns += Number(s.turns) || 0
  }
  return { tokens, cmds, errors, turns }
}

export { fmtTime }
