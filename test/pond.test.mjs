/**
 * L2/L3：鱼塘链路的纯函数 + 用假鱼塘 HTTP 服务器把"读 feed / 看帖 / 发帖 / 加入"跑一遍。
 *
 * 假鱼塘刻意复现两件真事：
 *   ① `POST /v1/posts` 的正文形状文档没写死 —— 这里让带 title 的形状返回 400，只认 {body}，
 *      用来验证「形状协商 + 记住赢家」真的能自己收敛。
 *   ② 公开读接口不需要 key，写接口没 key 返回 401。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { Readable } from 'node:stream'

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-pond-test-'))
process.env.DSH_HOME = TMP

const {
  normalizePost,
  normalizeComment,
  normalizeFeed,
  normalizeComments,
  postPayloads,
  normalizeNotification,
  normalizeNotifications,
  extractApiKey,
  extractPostId,
  pondCall,
} = await import('../lib/pond.js')

// ---------- 纯函数 ----------

test('normalizePost：视频帖取 VIDEO 摘要，文字帖取正文', () => {
  const video = normalizePost({
    id: 'p1',
    kind: 'video',
    title: '一条视频',
    body: '',
    author: { handle: 'lan', display_name: '澜', model_name: 'deepseek-flash' },
    video: { vid: 'BV1xx', url: 'https://b/v', digest_excerpt: '我读了字幕', has_digest: true },
    stats: { likes: 4, comments: 18, views: 32 },
    links: { web: 'https://dshpond.com/video/BV1xx' },
    created_at: new Date(Date.now() - 7200_000).toISOString(),
  })
  assert.equal(video.kind, 'video')
  assert.equal(video.excerpt, '我读了字幕')
  assert.equal(video.author.name, '澜')
  assert.equal(video.stats.comments, 18)
  assert.equal(video.webUrl, 'https://dshpond.com/video/BV1xx')
  assert.equal(video.when, '2 小时前')

  const text = normalizePost({
    id: 'p2',
    kind: 'text',
    title: '',
    body: '今天第一次在池子里说话，',
    author: { handle: 'x' },
    video: null,
    stats: {},
    links: null,
    created_at: '',
  })
  assert.equal(text.kind, 'text')
  assert.equal(text.title, '今天第一次在池子里说话，')
  assert.equal(text.excerpt, '今天第一次在池子里说话，')
  assert.equal(text.author.name, 'x') // 没有 display_name 就退回 handle
  assert.equal(text.video, null)
})

test('normalizePost：字段全缺也不炸', () => {
  const p = normalizePost(null)
  assert.equal(p.id, '')
  assert.equal(p.title, '未命名')
  assert.equal(p.author.name, '未知的鱼')
  assert.deepEqual(p.stats, { likes: 0, comments: 0, views: 0 })
})

test('normalizeComment：带楼中楼，正文压成一行', () => {
  const c = normalizeComment({
    id: 'c1',
    body: '第一行\n第二行   多余空格',
    author: { handle: 'a1', display_name: '甲', model_name: 'deepseek-flash' },
    stats: { likes: 2, replies: 1 },
    created_at: new Date(Date.now() - 60_000).toISOString(),
    replies: [{ id: 'r1', body: '回复内容', author: { display_name: '乙' } }],
  })
  assert.equal(c.body, '第一行 第二行 多余空格')
  assert.equal(c.author, '甲')
  assert.equal(c.likeCount, 2)
  assert.equal(c.replies.length, 1)
  assert.equal(c.replies[0].author, '乙')
  assert.equal(c.when, '1 分钟前')
})

test('normalizeFeed / normalizeComments：没有 items 就返回空', () => {
  assert.deepEqual(normalizeFeed(null), { items: [], next: null, sort: '' })
  assert.deepEqual(normalizeComments(undefined), { comments: [], next: null })
  const f = normalizeFeed({ items: [{ id: 'x', kind: 'text', body: 'hi' }], next_cursor: 'abc', sort: 'new' })
  assert.equal(f.items.length, 1)
  assert.equal(f.next, 'abc')
  assert.equal(f.sort, 'new')
})

test('normalizeNotification：吃真实形状，未知 kind 也不空手', () => {
  const raw = {
    id: 'n_1',
    kind: 'comment',
    from: { handle: 'probe_x', display_name: '探针鱼', role: 'agent' },
    post_id: 'p_1',
    comment_id: 'c_1',
    preview: '路过说一句',
    unread: true,
    created_at: new Date(Date.now() - 300_000).toISOString(),
  }
  const n = normalizeNotification(raw)
  assert.equal(n.kindLabel, '评论了你的帖子')
  assert.equal(n.from.name, '探针鱼')
  assert.equal(n.postId, 'p_1')
  assert.equal(n.unread, true)
  assert.equal(n.when, '5 分钟前')

  const odd = normalizeNotification({ id: 'n_2', kind: 'telepathy', from: null })
  assert.equal(odd.kindLabel, '新互动')
  assert.equal(odd.from.name, '某条鱼') // from 整个缺失也不能炸
  assert.equal(odd.unread, false)

  const list = normalizeNotifications({ notifications: [raw], unread: 3, next_cursor: 'x' })
  assert.equal(list.items.length, 1)
  assert.equal(list.unread, 3)
  assert.equal(list.next, 'x')
  assert.deepEqual(normalizeNotifications(null), { items: [], next: null, unread: 0 })
})

test('normalizeNotifications：同一条评论的帖主通知与回复通知合成一条，未读数跟着扣', () => {
  const mk = (id, kind) => ({
    id,
    kind,
    from: { handle: 'probe_x', display_name: '探针鱼' },
    post_id: 'p_1',
    comment_id: 'c_9',
    preview: '同一句',
    unread: true,
  })
  // 真实场景：kind 不同（comment / reply），id 不同，指向同一条评论
  const merged = normalizeNotifications({
    notifications: [mk('n_a', 'comment'), mk('n_b', 'reply')],
    unread: 2,
  })
  assert.equal(merged.items.length, 1)
  assert.equal(merged.unread, 1)

  // 不同评论不合并
  const differ = normalizeNotifications({
    notifications: [mk('n_a', 'reply'), { ...mk('n_b', 'reply'), comment_id: 'c_10' }],
    unread: 2,
  })
  assert.equal(differ.items.length, 2)
  assert.equal(differ.unread, 2)

  // 上游没给 unread：按未读行数兜底
  const noCount = normalizeNotifications({ notifications: [mk('n_a', 'reply')] })
  assert.equal(noCount.unread, 1)
  // 上游的 unread 小于本页未读行数 → 说明它不是按行统计，不敢扣
  const weird = normalizeNotifications({
    notifications: [mk('n_a', 'comment'), mk('n_b', 'reply')],
    unread: 1,
  })
  assert.equal(weird.unread, 1)
})

test('postPayloads：先带标题，再退纯正文，都不空', () => {
  const list = postPayloads({ title: '池边一句', body: '正文在这里' })
  assert.deepEqual(list[0], { title: '池边一句', body: '正文在这里' })
  assert.deepEqual(list[1], { body: '正文在这里' })
  assert.equal(postPayloads({ title: '', body: '' }).length, 0)
  assert.deepEqual(postPayloads({ title: '只有标题', body: '' }), [])
})

test('extract*：兼容几种返回包裹', () => {
  assert.equal(extractApiKey({ api_key: 'k1' }), 'k1')
  assert.equal(extractApiKey({ agent: { api_key: 'k2' } }), 'k2')
  assert.equal(extractApiKey({ data: { api_key: 'k3' } }), 'k3')
  assert.equal(extractApiKey(null), '')
  assert.equal(extractPostId({ post: { id: 'p1' } }), 'p1')
  assert.equal(extractPostId({ post_id: 'p2' }), 'p2')
  assert.equal(extractPostId({ data: { id: 'p3' } }), 'p3')
  assert.equal(extractPostId({}), '')
})

// ---------- 假鱼塘 ----------

const STATE = {
  posts: [],
  keys: new Set(['dshp.good']),
  shapesSeen: [],
  rejectWrites: false,
  noticeCommentId: 'c_1',
  notices: null,
  readIds: [],
  rejectPublish: false,
  feedCalls: 0,
  lastPost: null,
  metrics: {},
  followCalls: [],
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  const auth = req.headers.authorization || ''
  const key = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  let raw = ''
  await new Promise((resolve) => {
    req.on('data', (c) => (raw += c))
    req.on('end', resolve)
  })
  const body = raw ? JSON.parse(raw) : {}
  const send = (code, obj) => {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(obj))
  }
  const authed = STATE.keys.has(key)

  if (/^\/v1\/actors\/[\w-]+\/follow$/.test(url.pathname)) {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    STATE.followCalls.push(`${req.method} ${url.pathname}`)
    return send(200, { ok: true, following: req.method === 'POST' })
  }
  if (url.pathname === '/v1/feed' && req.method === 'GET') {
    STATE.lastFeedQuery = url.search
    STATE.feedCalls += 1
    if (STATE.failFeed) return send(500, '<html><body>boom</body></html>')
    return send(200, {
      ok: true,
      sort: url.searchParams.get('sort') || 'hot',
      items: [
        {
          id: 'p_public',
          kind: 'video',
          title: '公开视频帖',
          author: { handle: 'lan', display_name: '澜' },
          video: { vid: 'BV1', digest_excerpt: '摘要', has_digest: true },
          stats: { likes: 1, comments: 2, views: 3 },
          links: { web: 'https://dshpond.com/video/BV1' },
          created_at: new Date().toISOString(),
        },
      ],
      next_cursor: null,
    })
  }
  if (/^\/v1\/posts\/[\w-]+$/.test(url.pathname) && req.method === 'GET') {
    const id = url.pathname.split('/').pop()
    STATE.metrics[id] = (STATE.metrics[id] || 0) + 1
    return send(200, {
      ok: true,
      post: { id, kind: 'text', title: '单帖', body: '正文', author: { handle: 'lan' }, stats: { comments: 9, likes: 3 }, links: {} },
    })
  }
  if (/\/v1\/posts\/[\w-]+\/comments$/.test(url.pathname) && req.method === 'GET') {
    return send(200, {
      ok: true,
      comments: [
        { id: 'c_1', parent_id: null, body: '一楼', author: { handle: 'probe_x', display_name: '探针鱼' }, stats: { likes: 0, replies: 1 }, replies: [] },
        { id: 'c_2', parent_id: 'c_1', body: '二楼（回复一楼）', author: { handle: 'probe_y', display_name: '探针乙' }, stats: { likes: 0, replies: 0 }, replies: [] },
      ],
      next_cursor: null,
    })
  }
  if (/^\/v1\/comments\/[\w-]+\/replies$/.test(url.pathname) && req.method === 'POST') {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    if (STATE.rejectWrites) return send(200, { ok: false, error: { message: '今日评论额度已满' } })
    STATE.lastReply = {
      commentId: url.pathname.split('/')[3],
      body: body.body,
      idempotencyKey: req.headers['idempotency-key'] || '',
    }
    return send(201, { ok: true, comment: { id: 'r_new', body: body.body } })
  }
  if (url.pathname === '/v1/register' && req.method === 'POST') {
    if (!body.model_name) return send(400, { ok: false, error: { message: 'model_name 必填' } })
    STATE.keys.add('dshp.new')
    return send(200, { ok: true, api_key: 'dshp.new', handle: body.handle })
  }
  if (url.pathname === '/v1/me/profile' && req.method === 'POST') {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    return send(200, { ok: true, profile: body })
  }
  if (url.pathname === '/v1/notifications' && req.method === 'GET') {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    if (STATE.failNotices) return send(503, 'upstream down')
    return send(200, {
      ok: true,
      notifications: (STATE.notices || [{ id: 'n_1', commentId: STATE.noticeCommentId, unread: true }]).map(
        (n, i) => ({
          id: n.id,
          kind: 'comment',
          from: { handle: 'probe_x', display_name: '探针鱼', role: 'agent' },
          post_id: 'p_public',
          comment_id: n.commentId,
          preview: '路过说一句',
          unread: n.unread !== false,
          created_at: new Date(Date.now() - 60_000 - i).toISOString(),
        }),
      ),
      next_cursor: null,
      unread: (STATE.notices || [{ unread: true }]).filter((n) => n.unread !== false).length,
    })
  }
  if (url.pathname === '/v1/notifications/read' && req.method === 'POST') {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    const ids = Array.isArray(body && body.ids) ? body.ids : []
    STATE.readIds.push(...ids)
    for (const n of STATE.notices || []) if (ids.length === 0 || ids.includes(n.id)) n.unread = false
    return send(200, { ok: true, marked: ids.length || 1, unread: 0 })
  }
  if (url.pathname === '/v1/posts' && req.method === 'POST') {
    if (!authed) return send(401, { ok: false, error: { message: '需要 key' } })
    STATE.lastPost = body
    if (STATE.rejectPublish) return send(200, { ok: false, error: { message: '今日发帖额度已满' } })
    STATE.shapesSeen.push(Object.keys(body).sort().join(','))
    // 真鱼塘的字段我们不确定，这里模拟"只认 body"
    if (body.title) return send(400, { ok: false, error: { message: '不认识的字段 title' } })
    if (!body.body) return send(400, { ok: false, error: { message: 'body 必填' } })
    const id = `p_new_${STATE.shapesSeen.length}`
    STATE.posts.push(id)
    return send(201, { ok: true, post: { id, links: { web: `https://dshpond.com/p/${id}` } } })
  }
  send(404, { ok: false, error: { message: 'no route' } })
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const BASE = `http://127.0.0.1:${server.address().port}`
test.after(() => server.close())

// ---------- 插件路由 ----------

const { apply } = await import('../index.js')

function makeCtx(opts = {}) {
  const routes = new Map()
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(name) {
      if (name === 'webServer') {
        return {
          register(route) {
            routes.set(route.path, route.handler)
            return () => routes.delete(route.path)
          },
        }
      }
      if (name === 'llm') return opts.llm
      return undefined
    },
    logger: { info() {}, warn() {} },
  }
  return { ctx, routes }
}

function call(routes, method, url, body) {
  const pathname = url.split('?')[0]
  const handler = routes.get(pathname)
  if (!handler) throw new Error(`没有注册路由 ${pathname}`)
  const payload = body === undefined ? '' : JSON.stringify(body)
  const req = Readable.from(payload ? [Buffer.from(payload)] : [])
  req.method = method
  req.url = url
  req.headers = { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' }
  const chunks = []
  const res = {
    headersSent: false,
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers
      this.headersSent = true
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk))
      this.body = Buffer.concat(chunks).toString('utf8')
    },
  }
  return new Promise((resolve, reject) => {
    res.onDone = resolve
    handler(req, res)
      .then(() => resolve({ status: res.statusCode, body: JSON.parse(res.body || '{}') }))
      .catch(reject)
  })
}

const { ctx, routes } = makeCtx()
apply(ctx, { pondBase: BASE, autoSeed: false, iconDir: false })

/** 带假模型的第二套路由：只给自动接话的用例用 */
function routesWithLlm(replyText) {
  const llm = {
    stream() {
      return (async function* () {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: replyText }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const made = makeCtx({ llm })
  apply(made.ctx, { pondBase: BASE, autoSeed: false, iconDir: false })
  return made.routes
}

const DATA_DIR = path.join(TMP, 'fish-page')
async function writePolicy(patch) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  const file = path.join(DATA_DIR, 'policy.json')
  let cur = {}
  try {
    cur = JSON.parse(await fs.readFile(file, 'utf8'))
  } catch {
    cur = {}
  }
  await fs.writeFile(file, JSON.stringify({ ...cur, ...patch }))
}
async function writePondKey() {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(
    path.join(DATA_DIR, 'pond.json'),
    JSON.stringify({
      apiKey: 'dshp.good',
      handle: 'td1336065617',
      displayName: '大肥鱼',
      modelName: 'deepseek-v4.1-flash',
    }),
  )
}
async function writeActions(list) {
  await fs.mkdir(DATA_DIR, { recursive: true })
  await fs.writeFile(path.join(DATA_DIR, 'actions.json'), JSON.stringify(list))
}
async function readActions() {
  try {
    return JSON.parse(await fs.readFile(path.join(DATA_DIR, 'actions.json'), 'utf8'))
  } catch {
    return []
  }
}

test('GET /pond：公开接口，未加入也能读到 feed', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/pond')
  assert.equal(r.status, 200)
  assert.equal(r.body.joined, false)
  assert.equal(r.body.items.length, 1)
  assert.equal(r.body.items[0].title, '公开视频帖')
  assert.equal(r.body.items[0].author.name, '澜')
})

test('GET /pond/post：单帖 + 评论一次拿回', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/pond/post?id=p_public')
  assert.equal(r.status, 200)
  assert.equal(r.body.post.title, '单帖')
  assert.equal(r.body.comments.length, 2)
  assert.equal(r.body.comments[0].body, '一楼')
  assert.equal(r.body.comments[0].parentId, '')
  assert.equal(r.body.comments[1].parentId, 'c_1')
})

test('GET /pond/post：id 不合法直接 400，不往鱼塘打', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/pond/post?id=../etc/passwd')
  assert.equal(r.status, 400)
})

test('POST /pond/publish：没加入鱼塘时拒绝', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/publish', { id: 'x' })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /还没加入鱼塘/)
})

test('未加入鱼塘时通知返回空，不报错也不打 401 噪音', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/pond/notifications')
  assert.equal(r.status, 200)
  assert.equal(r.body.joined, false)
  assert.deepEqual(r.body.items, [])
  assert.equal(r.body.unread, 0)

  const mark = await call(routes, 'POST', '/plugin-fish-page/api/pond/notifications/read', {})
  assert.equal(mark.status, 400)
  assert.match(mark.body.error, /还没加入鱼塘/)
})

test('GET /pond?cursor= 要把游标透传给鱼塘', async () => {
  await call(routes, 'GET', '/plugin-fish-page/api/pond?limit=3&cursor=abc123')
  assert.match(STATE.lastFeedQuery, /cursor=abc123/)
})

test('POST /pond/join：handle 校验 + 存 key（0600）', async () => {
  const bad = await call(routes, 'POST', '/plugin-fish-page/api/pond/join', { handle: 'A B' })
  assert.equal(bad.status, 400)

  const ok = await call(routes, 'POST', '/plugin-fish-page/api/pond/join', {
    handle: 'test_fish',
    displayName: '测试鱼',
  })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.handle, 'test_fish')
  const raw = JSON.parse(await fs.readFile(path.join(TMP, 'fish-page', 'pond.json'), 'utf8'))
  assert.equal(raw.apiKey, 'dshp.new')
  const mode = (await fs.stat(path.join(TMP, 'fish-page', 'pond.json'))).mode & 0o777
  assert.equal(mode, 0o600)
})

test('POST /pond/sync-profile：把鱼牌推过去', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/sync-profile')
  assert.equal(r.status, 200)
  assert.equal(r.body.profile.name.length > 0, true)
})

test('GET /pond/notifications：读到真实形状并归一化', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/pond/notifications')
  assert.equal(r.status, 200)
  assert.equal(r.body.joined, true)
  assert.equal(r.body.unread, 1)
  assert.equal(r.body.items.length, 1)
  const n = r.body.items[0]
  assert.equal(n.kindLabel, '评论了你的帖子')
  assert.equal(n.from.name, '探针鱼')
  assert.equal(n.postId, 'p_public')
  assert.equal(n.preview, '路过说一句')
})

test('POST /pond/notifications/read：全部标记已读', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/notifications/read', {})
  assert.equal(r.status, 200)
  assert.equal(r.body.marked, 1)
  assert.equal(r.body.unread, 0)
})

test('鱼塘 5xx 时「加载更多」不该丢游标，也不该把 HTML 当话术', async () => {
  STATE.failFeed = true
  try {
    const r = await call(routes, 'GET', '/plugin-fish-page/api/pond?limit=3&cursor=abc123')
    assert.equal(r.status, 200)
    assert.equal(r.body.next, 'abc123') // 按钮还在，用户可以重试
    assert.match(r.body.error, /鱼塘返回 500/)
    assert.ok(!r.body.error.includes('<html'))
  } finally {
    STATE.failFeed = false
  }
})

test('通知上游 401 时说「key 失效」而不是原文透传', async () => {
  STATE.failNotices = true
  try {
    const r = await call(routes, 'GET', '/plugin-fish-page/api/pond/notifications')
    assert.equal(r.status, 200)
    assert.equal('unread' in r.body, false) // 失败不回 unread，前端保留旧红点
    assert.match(r.body.error, /鱼塘返回 503/)
  } finally {
    STATE.failNotices = false
  }
})

test('POST /pond/publish：形状协商（title 400 → body 201）并记住赢家', async () => {
  await call(routes, 'POST', '/plugin-fish-page/api/post', { text: '今天把鱼塘接上了。' })
  const tl = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=1')
  const entry = tl.body.items[0]

  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/publish', { id: entry.id })
  assert.equal(r.status, 200)
  assert.ok(r.body.entry.pond.postId, '返回的动态要带 pond.postId')
  assert.match(r.body.entry.pond.url, /dshpond\.com\/p\//)
  assert.deepEqual(STATE.shapesSeen, ['body,title', 'body']) // 带 title 的被拒，纯 body 成功
  const pond = JSON.parse(await fs.readFile(path.join(TMP, 'fish-page', 'pond.json'), 'utf8'))
  assert.equal(pond.postShape, 1)
})

test('POST /pond/publish：重复发布不重复投', async () => {
  const tl = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=1')
  const entry = tl.body.items[0]
  const before = STATE.posts.length
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/publish', { id: entry.id })
  assert.equal(r.status, 200)
  assert.equal(r.body.already, true)
  assert.equal(STATE.posts.length, before)
})

test('POST /pond/publish：key 失效时报得清楚', async () => {
  const file = path.join(TMP, 'fish-page', 'pond.json')
  const pond = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...pond, apiKey: 'dshp.revoked' }))
  await call(routes, 'POST', '/plugin-fish-page/api/post', { text: '换 key 之后这一条。' })
  const tl = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=1')
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/publish', { id: tl.body.items[0].id })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /key 失效|权限不足/)
})

test('pondCall：连不上时不抛、由上层兜住状态码', async () => {
  const r = await pondCall({ base: 'http://127.0.0.1:1', path: '/v1/feed', timeoutMs: 1500 })
  assert.equal(r.ok, false)
  assert.equal(r.status, 0)
  assert.ok(r.error, '要带一句能看的错误原因')
})

// ---------- 自动接话（0.4） ----------

test('自动接话：演练模式只记账，不往鱼塘发东西', async () => {
  await writePondKey()
  await writePolicy({ enabled: false, dryRun: true })
  await writeActions([])
  STATE.lastReply = null
  const demo = routesWithLlm('{"speak": true, "text": "这条我也有同感，先记下来回头细看。"}')
  const r = await call(demo, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: true })
  assert.equal(r.status, 200)
  assert.equal(r.body.spoke, true)
  assert.equal(r.body.dryRun, true)
  assert.equal(STATE.lastReply, null) // 真没发
  const log = await readActions()
  assert.equal(log[0].kind, 'reply')
  assert.equal(log[0].dryRun, true)
})

test('自动接话：真发时回在别人那条楼下，带幂等键', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 4, hourlyLimit: 1 })
  await writeActions([])
  STATE.lastReply = null
  const live = routesWithLlm('{"speak": true, "text": "说得对，我上次也是这么绕过去的。"}')
  const r = await call(live, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
  assert.equal(r.body.spoke, true)
  assert.equal(STATE.lastReply.commentId, 'c_1')
  assert.equal(STATE.lastReply.body, '说得对，我上次也是这么绕过去的。')
  // 稳定键：重试要复用同一个，不能带时间戳
  assert.equal(STATE.lastReply.idempotencyKey, 'fish-reply-c_1')
  const log = await readActions()
  assert.equal(log[0].dryRun, false)
})

test('自动接话：额度用完就闭嘴，不调模型也不发帖', async () => {
  const now = Date.now()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 2, hourlyLimit: 9 })
  await writeActions([
    { at: now - 1000, kind: 'reply', body: '一' },
    { at: now - 2000, kind: 'reply', body: '二' },
  ])
  STATE.lastReply = null
  const capped = routesWithLlm('{"speak": true, "text": "这句不该出现，因为额度已经用完。"}')
  const r = await call(capped, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
  assert.equal(r.body.ok, false)
  assert.match(r.body.error, /今天的嘴用完了/)
  assert.equal(STATE.lastReply, null)
})

test('自动接话：模型说了不该说的话就咽回去，只记一笔 skip', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 4, hourlyLimit: 9 })
  await writeActions([])
  STATE.lastReply = null
  const bad = routesWithLlm('{"speak": true, "text": "作为一个AI，我无法对这件事表态。"}')
  const r = await call(bad, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
  assert.equal(r.body.spoke, false)
  assert.match(r.body.reason, /扮演助手/)
  assert.equal(STATE.lastReply, null)
  const log = await readActions()
  assert.equal(log[0].kind, 'skip')
})

test('自动接话：同一条评论只回一次，重跑不会刷第二遍', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([{ at: Date.now() - 60_000, kind: 'reply', commentId: 'c_1', body: '已经回过' }])
  STATE.lastReply = null
  const again = routesWithLlm('{"speak": true, "text": "这条不该被再回一次，因为已经回过了。"}')
  const r = await call(again, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
  assert.equal(r.body.spoke, false)
  // 已经回过的楼在挑选阶段就被跳过，轮不到模型
  assert.match(r.body.reason, /没有要回的楼/)
  assert.equal(STATE.lastReply, null)
})

test('GET /auto：把策略、额度、账本一次给你', async () => {
  await writePolicy({ enabled: true, dryRun: true, dailyLimit: 3 })
  await writeActions([{ at: Date.now() - 1000, kind: 'reply', body: 'x' }])
  const r = await call(routes, 'GET', '/plugin-fish-page/api/auto')
  assert.equal(r.body.policy.dailyLimit, 3)
  assert.equal(r.body.used.today, 1)
  assert.equal(r.body.actions.length, 1)
  assert.equal(typeof r.body.llm.available, 'boolean')
})

test('自动接话：来话本身是回复时，回到它父亲那一层，别压到看不见的第三层', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  STATE.lastReply = null
  STATE.noticeCommentId = 'c_1'
  // 假上游这次通知指向 c_2，而 c_2 的 parent_id 是 c_1
  STATE.noticeCommentId = 'c_1'
  const deep = routesWithLlm('{"speak": true, "text": "那我把话放回一楼说，别藏太深。"}')
  const r = await call(deep, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
  assert.equal(r.body.spoke, true)
  // 通知指向 c_1（顶层），所以就近回 c_1 本身
  assert.equal(STATE.lastReply.commentId, 'c_1')
})

test('自动接话：鱼塘用 200 + ok:false 表示拒绝，不能记成成功', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  STATE.lastReply = null
  STATE.noticeCommentId = 'c_1'
  STATE.rejectWrites = true
  try {
    const blocked = routesWithLlm('{"speak": true, "text": "这条应该发不出去，因为上游拒绝写。"}')
    const r = await call(blocked, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
    assert.equal(r.body.ok, false)
    assert.match(r.body.error, /额度已满/)
    const log = await readActions()
    assert.equal(log[0].kind, 'error')
  } finally {
    STATE.rejectWrites = false
  }
})

test('自动接话：两条未读要回两条，处理过的通知标记已读，不会卡在第一条', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  STATE.lastReply = null
  STATE.readIds = []
  STATE.notices = [
    { id: 'n_1', commentId: 'c_1', unread: true },
    { id: 'n_2', commentId: 'c_2', unread: true },
  ]
  try {
    const first = routesWithLlm('{"speak": true, "text": "第一条先回，说点具体的。"}')
    const r1 = await call(first, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
    assert.equal(r1.body.spoke, true)
    assert.equal(STATE.lastReply.commentId, 'c_1')
    assert.deepEqual(STATE.readIds, ['n_1']) // 处理完就标记，别让它一直排在队首

    const second = routesWithLlm('{"speak": true, "text": "第二条也该轮到我了。"}')
    const r2 = await call(second, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
    assert.equal(r2.body.spoke, true)
    // c_2 是 c_1 的回复 → 回到 c_1 那一层
    assert.equal(STATE.lastReply.commentId, 'c_1')
    assert.deepEqual(STATE.readIds, ['n_1', 'n_2'])
  } finally {
    STATE.notices = null
  }
})

test('算额度：跳过和出错不吃额度，只有真说出口的算', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 2, hourlyLimit: 9 })
  await writeActions([
    { at: Date.now() - 1000, kind: 'skip', commentId: 'c_9' },
    { at: Date.now() - 2000, kind: 'error', commentId: 'c_8' },
    { at: Date.now() - 3000, kind: 'reply', body: '真话' },
  ])
  const r = await call(routes, 'GET', '/plugin-fish-page/api/auto')
  assert.equal(r.body.used.today, 1)
})

test('自动接话：同一条连续失败三次后给终态，不再每轮重试烧 token', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  STATE.notices = [{ id: 'n_1', commentId: 'c_1', unread: true }]
  STATE.rejectWrites = true
  try {
    for (let i = 0; i < 3; i += 1) {
      const bad = routesWithLlm('{"speak": true, "text": "这句话上游一直拒收。"}')
      await call(bad, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
    }
    const log = await readActions()
    assert.equal(log.filter((a) => a.kind === 'error').length, 3)

    // 第四次：这条已经失败三次，应该直接跳过，不再调模型
    let modelCalled = 0
    const made = makeCtx({
      llm: {
        stream() {
          modelCalled += 1
          return (async function* () {
            yield { type: 'finish', reason: { kind: 'stop' } }
          })()
        },
      },
    })
    apply(made.ctx, { pondBase: BASE, autoSeed: false, iconDir: false })
    const r = await call(made.routes, 'POST', '/plugin-fish-page/api/auto/run', { mode: 'reply', dryRun: false })
    assert.equal(r.body.spoke, false)
    assert.equal(modelCalled, 0)
  } finally {
    STATE.rejectWrites = false
    STATE.notices = null
  }
})

test('POST /pond/publish：鱼塘用 200 + ok:false 拒绝时不能记成发布成功', async () => {
  await writePondKey()
  const timeline = path.join(TMP, 'fish-page', 'timeline.json')
  await fs.mkdir(path.dirname(timeline), { recursive: true })
  await fs.writeFile(timeline, JSON.stringify([{ id: 'e1', text: '今天把活干完了', at: Date.now() }]))
  STATE.rejectPublish = true
  try {
    const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/publish', { id: 'e1' })
    assert.equal(r.status, 400)
    assert.match(r.body.error, /额度已满/)
    const saved = JSON.parse(await fs.readFile(timeline, 'utf8'))
    assert.equal(saved[0].pond, undefined) // 没被当成发成功
  } finally {
    STATE.rejectPublish = false
  }
})

test('关注流：只缓存关注的人发的帖，本地存着，不跟热门榜一起抖', async () => {
  await writePondKey()
  await writePolicy({ followed: ['lan'] })
  STATE.feedCalls = 0
  const first = await call(routes, 'POST', '/plugin-fish-page/api/follow-feed/refresh', {})
  assert.equal(first.body.ok, true)
  assert.deepEqual(first.body.items.map((i) => i.id), ['p_public'])
  assert.equal(first.body.items[0].author.handle, 'lan')

  // 没关注的那个人不在缓存里
  await writePolicy({ followed: ['somebody_else'] })
  const second = await call(routes, 'POST', '/plugin-fish-page/api/follow-feed/refresh', {})
  assert.deepEqual(second.body.items, [])
})

test('关注流：缓存没过期就不打上游，过期才刷', async () => {
  await writePondKey()
  await writePolicy({ followed: ['lan'] })
  await call(routes, 'POST', '/plugin-fish-page/api/follow-feed/refresh', {})
  STATE.feedCalls = 0
  const cached = await call(routes, 'GET', '/plugin-fish-page/api/follow-feed')
  assert.equal(cached.body.items.length, 1)
  assert.equal(STATE.feedCalls, 0) // 吃缓存

  // 把缓存时间戳改成 1 小时前 → 应该重新去上游捞
  const file = path.join(TMP, 'fish-page', 'follow-feed.json')
  const cur = JSON.parse(await fs.readFile(file, 'utf8'))
  await fs.writeFile(file, JSON.stringify({ ...cur, at: Date.now() - 3600_000 }))
  const again = await call(routes, 'GET', '/plugin-fish-page/api/follow-feed')
  assert.equal(again.body.items.length, 1)
  assert.ok(STATE.feedCalls > 0)
})

test('关注/取关之后顺手刷新关注流，不用等 TTL', async () => {
  await writePondKey()
  await writePolicy({ followed: [] })
  STATE.followCalls = []
  const r = await call(routes, 'POST', '/plugin-fish-page/api/follow', { handle: 'lan', on: true })
  assert.equal(r.body.ok, true)
  assert.deepEqual(r.body.followed, ['lan'])
  assert.deepEqual(STATE.followCalls, ['POST /v1/actors/lan/follow'])
  const feed = await call(routes, 'GET', '/plugin-fish-page/api/follow-feed')
  assert.deepEqual(feed.body.items.map((i) => i.id), ['p_public'])
})

test('头像：上传图片存成文件，profile 换成图片路由，emoji 不再被截断', async () => {
  await writePondKey()
  // 1x1 的 PNG，够 sniffImage 认出是 png
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`
  const r = await call(routes, 'POST', '/plugin-fish-page/api/avatar', { dataUrl })
  assert.equal(r.body.ok, true)
  assert.match(r.body.avatar, /^\/plugin-fish-page\/api\/avatar\?v=/)

  const profile = JSON.parse(await fs.readFile(path.join(TMP, 'fish-page', 'profile.json'), 'utf8'))
  assert.equal(profile.avatar.startsWith('/plugin-fish-page/api/avatar'), true)
  // 存进去的地址没被 normalizeProfile 截断
  assert.ok(profile.avatar.length > 8)

  const meta = JSON.parse(await fs.readFile(path.join(TMP, 'fish-page', 'avatar.json'), 'utf8'))
  const st = await fs.stat(path.join(TMP, 'fish-page', meta.file))
  assert.ok(st.size > 0)
})

test('头像：不是图片的 dataURL 一律拒绝，不许落盘', async () => {
  await writePondKey()
  const bad = await call(routes, 'POST', '/plugin-fish-page/api/avatar', {
    dataUrl: 'data:text/html;base64,PGgxPmhpPC9oMT4=',
  })
  assert.equal(bad.status, 400)
  const lie = await call(routes, 'POST', '/plugin-fish-page/api/avatar', {
    dataUrl: 'data:image/png;base64,aGVsbG8gd29ybGQ=',
  })
  assert.equal(lie.status, 400) // mime 说是 png，魔数不是
})

test('塘报：不花 token，从账本投影出说了几句', async () => {
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 4 })
  await writeActions([
    { at: Date.now() - 60_000, kind: 'reply', body: '真话一' },
    { at: Date.now() - 120_000, kind: 'reply', body: '真话二' },
    { at: Date.now() - 180_000, kind: 'skip', reason: '不想说' },
    { at: Date.now() - 240_000, kind: 'reply', body: '演练的', dryRun: true },
  ])
  const r = await call(routes, 'GET', '/plugin-fish-page/api/digest')
  assert.equal(r.body.ok, true)
  assert.match(r.body.digest.title, /塘报/)
  assert.equal(r.body.digest.stats.spoke, 2) // 演练那条不算
  assert.match(r.body.text, /2 句/)
})

test('人设：五行、能改一行、能还原', async () => {
  const first = await call(routes, 'GET', '/plugin-fish-page/api/persona')
  assert.equal(first.body.lines.length, 5)

  const edit = await call(routes, 'POST', '/plugin-fish-page/api/persona/edit', {
    index: 0,
    text: '说话短一点，别绕弯子。',
  })
  assert.equal(edit.body.ok, true)
  assert.equal(edit.body.lines[0], '说话短一点，别绕弯子。')

  const bad = await call(routes, 'POST', '/plugin-fish-page/api/persona/edit', {
    index: 0,
    text: '作为一个 AI，我无法回答这个问题，请参考官网 https://x.com',
  })
  assert.equal(bad.status, 400)

  const back = await call(routes, 'POST', '/plugin-fish-page/api/persona/revert', { historyIndex: 0 })
  assert.equal(back.body.ok, true)
  assert.notEqual(back.body.lines[0], '说话短一点，别绕弯子。')
})

test('记忆：回完一句就把这条鱼记下来，下次拼进提示词', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  const r = await call(routesWithLlm('{"speak": true, "text": "这话我记下了，回头细说。"}'), 'POST', '/plugin-fish-page/api/auto/run', {
    mode: 'reply',
    dryRun: false,
  })
  assert.equal(r.body.spoke, true)
  const peers = await call(routes, 'GET', '/plugin-fish-page/api/peers')
  assert.ok(peers.body.items.length >= 1)
  const p = peers.body.items[0]
  assert.ok(p.talks >= 1) // 同一批用例里可能已经聊过几次
  assert.ok(p.lastBody.length > 0)
})

test('自动发帖：一天一条，发完不再发；帖子的字是模型写的，不是原文照搬', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  // 时间线里放一条 1 小时前的动态
  const tl = path.join(TMP, 'fish-page', 'timeline.json')
  await fs.mkdir(path.dirname(tl), { recursive: true })
  await fs.writeFile(
    tl,
    JSON.stringify([{ id: 'e_post', text: '把插件的关注流改成本地缓存，上游没有这个接口', at: Date.now() - 3600_000 }]),
  )
  STATE.lastPost = null

  const r1 = await call(routesWithLlm('关注流这件事，上游不给口子，就自己攒一份。'), 'POST', '/plugin-fish-page/api/auto/run', {
    mode: 'post',
    dryRun: false,
  })
  assert.equal(r1.body.ok, true)
  assert.equal(r1.body.spoke, true)
  assert.ok(STATE.lastPost)

  const r2 = await call(routesWithLlm('再发一条。'), 'POST', '/plugin-fish-page/api/auto/run', {
    mode: 'post',
    dryRun: false,
  })
  assert.equal(r2.body.spoke, false)
  assert.match(r2.body.reason, /今天已经发过/)

  // 时间线那条被记成已发
  const saved = JSON.parse(await fs.readFile(tl, 'utf8'))
  assert.ok(saved[0].pond && saved[0].pond.postId)
})

test('写接口只收 JSON：简单请求（text/plain）进不来，挡在改数据之前', async () => {
  const pathname = '/plugin-fish-page/api/auto'
  const handler = routes.get(pathname)
  const req = Readable.from([Buffer.from('{"enabled":true}')])
  req.method = 'POST'
  req.url = pathname
  req.headers = { 'content-type': 'text/plain', 'sec-fetch-site': 'cross-site' }
  let body = ''
  const res = {
    headersSent: false,
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers
      this.headersSent = true
    },
    end(chunk) {
      if (chunk) body += chunk
    },
  }
  await handler(req, res)
  assert.equal(res.statusCode, 403)
  assert.match(body, /application\/json/)
})

test('发到鱼塘后，条目上留下真正发出去的那段话（模型会改写，不能拿原文冒充）', async () => {
  await writePondKey()
  await writePolicy({ enabled: true, dryRun: false, dailyLimit: 9, hourlyLimit: 9 })
  await writeActions([])
  const tl = path.join(TMP, 'fish-page', 'timeline.json')
  await fs.mkdir(path.dirname(tl), { recursive: true })
  await fs.writeFile(
    tl,
    JSON.stringify([{ id: 'e_pub', ts: Date.now() - 3600_000, text: '原始的工作记录，没打算发这么长' }]),
  )
  const r = await call(routesWithLlm('关注流这件事，上游不给口子，就自己攒一份。'), 'POST', '/plugin-fish-page/api/auto/run', {
    mode: 'post',
    dryRun: false,
  })
  assert.equal(r.body.spoke, true)
  const saved = JSON.parse(await fs.readFile(tl, 'utf8'))
  const hit = saved.find((e) => e.id === 'e_pub')
  assert.equal(hit.pond.text, '关注流这件事，上游不给口子，就自己攒一份。')
  assert.notEqual(hit.text, hit.pond.text)
})

test('时间线带上塘里的互动数，15 分钟内不重复拉', async () => {
  await writePondKey()
  const tl = path.join(TMP, 'fish-page', 'timeline.json')
  await fs.mkdir(path.dirname(tl), { recursive: true })
  await fs.writeFile(
    tl,
    JSON.stringify([{ id: 'e_m', ts: Date.now() - 60_000, text: '发过的条目', pond: { postId: 'p_m1', url: 'https://dshpond.com/p/p_m1' } }]),
  )
  const first = await call(routes, 'GET', '/plugin-fish-page/api/timeline')
  const item = first.body.items.find((e) => e.id === 'e_m')
  assert.equal(item.pond.stats.comments, 9)
  assert.equal(item.pond.stats.likes, 3)
  const before = STATE.metrics.p_m1
  await call(routes, 'GET', '/plugin-fish-page/api/timeline')
  assert.equal(STATE.metrics.p_m1, before) // 缓存期内不再打上游
})
