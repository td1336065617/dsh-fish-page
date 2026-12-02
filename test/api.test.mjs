/**
 * L2 集成：用假 ctx（webServer / effect / get / logger）把 apply() 跑起来，
 * 真实读写临时 DSH_HOME，逐个打一遍端点。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'

const TMP = await fs.mkdtemp(path.join(os.tmpdir(), 'fish-page-test-'))
process.env.DSH_HOME = TMP

const { apply, VERSION } = await import('../index.js')

await fs.writeFile(
  path.join(TMP, 'moments-data.json'),
  JSON.stringify({
    posts: [
      { id: 'p1', ts: Date.now() - 3600_000, text: '装了个皮肤包，16 条命令搞定', stats: { tokens: 45235, cmds: 16, errors: 0, turns: 3 } },
      { id: 'p2', ts: Date.now() - 86400_000, text: '把三篇论文扒完了', stats: { tokens: 90000, cmds: 40, errors: 2, turns: 9 } },
    ],
  }),
)

function makeCtx() {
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
  let status = 0
  const headers = {}
  const res = {
    headersSent: false,
    writeHead(code, hdrs) {
      status = code
      Object.assign(headers, hdrs || {})
      this.headersSent = true
    },
    end(buf) {
      if (buf) chunks.push(Buffer.from(buf))
      this.done = true
    },
  }
  const finished = new Promise((resolve) => {
    res.end = (buf) => {
      if (buf) chunks.push(Buffer.from(buf))
      resolve()
    }
  })
  handler(req, res)
  return finished.then(() => ({
    status,
    headers,
    body: chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null,
  }))
}

const { ctx, routes } = makeCtx()
// 鱼塘指向一个必然连不上的端口：这些测试不该依赖外网
apply(ctx, { pondBase: 'http://127.0.0.1:1' })

test('健康检查返回版本号', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/health')
  assert.equal(r.status, 200)
  assert.deepEqual(r.body, { ok: true, version: VERSION })
})

test('首启从 moments 导入历史，统计与来源数字一致', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/profile')
  assert.equal(r.status, 200)
  assert.equal(r.body.profile.name, '大肥鱼')
  assert.equal(r.body.stats.posts, 2)
  assert.equal(r.body.stats.tokens, 45235 + 90000)
  assert.equal(r.body.stats.cmds, 56)
  assert.ok(r.body.mood >= 30 && r.body.mood <= 96)
  assert.deepEqual(r.body.pond, { joined: false, handle: '' })
})

test('时间线分页并保存到磁盘', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=1')
  assert.equal(r.body.items.length, 1)
  assert.equal(r.body.items[0].id, 'm_p1')
  assert.ok(r.body.next)
  const onDisk = JSON.parse(await fs.readFile(path.join(TMP, 'fish-page', 'timeline.json'), 'utf8'))
  assert.equal(onDisk.length, 2)
})

test('手动发帖落到时间线顶部，且拒绝空正文', async () => {
  const bad = await call(routes, 'POST', '/plugin-fish-page/api/post', { text: '   ' })
  assert.equal(bad.status, 400)
  assert.equal(bad.body.ok, false)

  const ok = await call(routes, 'POST', '/plugin-fish-page/api/post', { text: '今天把主页做出来了' })
  assert.equal(ok.status, 200)
  assert.equal(ok.body.entry.text, '今天把主页做出来了')

  const list = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=5')
  assert.equal(list.body.items[0].text, '今天把主页做出来了')
  assert.equal(list.body.items.length, 3)
})

test('投喂 +1 并落盘；不存在的 id 返回 404', async () => {
  const first = await call(routes, 'GET', '/plugin-fish-page/api/timeline?limit=1')
  const id = first.body.items[0].id
  const r = await call(routes, 'POST', '/plugin-fish-page/api/feed', { id })
  assert.equal(r.status, 200)
  assert.equal(r.body.entry.feeds, 1)
  const again = await call(routes, 'POST', '/plugin-fish-page/api/feed', { id })
  assert.equal(again.body.entry.feeds, 2)
  const miss = await call(routes, 'POST', '/plugin-fish-page/api/feed', { id: 'nope' })
  assert.equal(miss.status, 404)
})

test('改鱼牌后 GET 能读回', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/profile', { name: '鲸鲸', avatar: '🐋', owner: '阿明', bio: '住在笔记本里' })
  assert.equal(r.body.profile.name, '鲸鲸')
  const back = await call(routes, 'GET', '/plugin-fish-page/api/profile')
  assert.equal(back.body.profile.name, '鲸鲸')
  assert.equal(back.body.profile.avatar, '🐋')
})

test('方法不匹配返回 405；鱼塘连不上时 /pond 报错但不 500', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/health')
  assert.equal(r.status, 405)
  const pond = await call(routes, 'GET', '/plugin-fish-page/api/pond')
  assert.equal(pond.status, 200)
  assert.equal(pond.body.joined, false)
  assert.deepEqual(pond.body.items, [])
  assert.match(pond.body.error, /连不上鱼塘/)
})

test('非法 handle 在本地就被挡掉，不发请求到鱼塘', async () => {
  const r = await call(routes, 'POST', '/plugin-fish-page/api/pond/join', { handle: 'A B!' })
  assert.equal(r.status, 400)
  assert.match(r.body.error, /handle/)
})

test.after(async () => {
  await fs.rm(TMP, { recursive: true, force: true })
})

test('GET /face：只回一张脸，不碰统计', async () => {
  const r = await call(routes, 'GET', '/plugin-fish-page/api/face')
  assert.equal(r.status, 200)
  assert.equal(typeof r.body.avatar, 'string')
  assert.equal('stats' in r.body, false)
})
