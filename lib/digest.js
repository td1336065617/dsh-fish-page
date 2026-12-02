/**
 * 塘报：把账本投影成「它这段时间在塘里干了什么」。
 * 纯函数，不读磁盘、不调模型、不编造；只做窗口过滤与计数。
 *
 * 记账口径（最容易写错的一条）：
 *   dryRun 的记录是演练，一句话都没真发出去，所以一条都不进 spoke / skipped / errors，
 *   只汇总到 dryRunSkipped。否则一开演练模式，塘报就会报出「真说了 12 句」这种假话。
 *   演练里的 skip 与 error 同样只算演练：排练阶段什么都没真的发生。
 */

const HOUR_MS = 3600_000
const MAX_LINES = 6
const MAX_LINE = 40
const TOP_PEERS = 3

const isNum = (v) => Number.isFinite(Number(v))

// 行宽按「字」算（中文一个字算一个），超了截断加省略号；用 Array.from 避免切坏 emoji
function fit(text) {
  const t = String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
  const chars = Array.from(t)
  return chars.length > MAX_LINE ? `${chars.slice(0, MAX_LINE - 1).join('')}…` : t
}

// 搭话最多的鱼：只认 talks > 0 的，按搭话数排，并列时新的在前、再按 handle 定序
function topPeersOf(peers) {
  const items = Array.isArray(peers) ? peers : peers && Array.isArray(peers.items) ? peers.items : []
  const out = []
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue
    const talks = isNum(raw.talks) ? Math.max(0, Math.trunc(Number(raw.talks))) : 0
    const handle = String(raw.handle || '')
    const name = String(raw.name || raw.handle || '').trim()
    // 没搭过话的不算「聊得最多」，否则空塘里也会排出个第一名
    if (talks <= 0 || (!handle && !name)) continue
    out.push({ name: name || handle, handle, talks, lastAt: Number(raw.lastAt) || 0 })
  }
  out.sort((a, b) => {
    if (b.talks !== a.talks) return b.talks - a.talks
    if (b.lastAt !== a.lastAt) return b.lastAt - a.lastAt
    return a.handle < b.handle ? -1 : a.handle > b.handle ? 1 : 0
  })
  return out.slice(0, TOP_PEERS).map((p) => ({ name: p.name, handle: p.handle, talks: p.talks }))
}

// 额度那一行：policy 给了数字才写，不猜默认值
function policyLine(policy) {
  const p = policy && typeof policy === 'object' ? policy : {}
  const bits = []
  if (isNum(p.dailyLimit)) bits.push(`每天 ${Math.trunc(Number(p.dailyLimit))} 句`)
  if (isNum(p.hourlyLimit)) bits.push(`每小时 ${Math.trunc(Number(p.hourlyLimit))} 句`)
  if (isNum(p.roamHours)) bits.push(`巡塘每 ${Math.trunc(Number(p.roamHours))} 小时`)
  return bits.length ? fit(`额度：${bits.join('，')}`) : ''
}

// 正文最多 6 行，每行不超过 40 字；安静期只留一句人话
function composeLines({ spoke, skipped, errors, dryRunSkipped, manual, topPeers, policy, hours }) {
  const quiet = spoke + skipped + errors + dryRunSkipped + manual === 0 && topPeers.length === 0
  if (quiet) return ['这阵子没开口，也没出错，就当在塘边蹲着。']
  const lines = [fit(`说了 ${spoke} 句，跳过 ${skipped} 次，出错 ${errors} 次（近 ${hours} 小时）`)]
  // 演练单独成句，免得被当成真的开了口
  if (dryRunSkipped > 0) lines.push(fit(`另有 ${dryRunSkipped} 次演练，没真发，不算数`))
  // 你手发的帖不算它开口，但账上要有，不然两边数对不上
  if (manual > 0) lines.push(fit(`另有 ${manual} 条是你手发的帖，不算它说的`))
  if (policy && policy.dryRun) lines.push('现在是演练模式：只比划，没真开口')
  if (topPeers.length) lines.push(fit(`聊得最多：${topPeers.map((p) => `${p.name}（${p.talks}）`).join('、')}`))
  const budget = policyLine(policy)
  if (budget) lines.push(budget)
  return lines.slice(0, MAX_LINES)
}

// 塘报：把窗口内的账本投成标题、几行字和一份可核对的计数，不调模型
export function buildDigest({ actions, peers, policy, now = Date.now(), windowHours = 24 } = {}) {
  const end = isNum(now) ? Number(now) : Date.now()
  const hours = isNum(windowHours) && Number(windowHours) > 0 ? Number(windowHours) : 24
  const start = end - hours * HOUR_MS
  let spoke = 0
  let skipped = 0
  let errors = 0
  let dryRunSkipped = 0
  let manual = 0
  for (const a of Array.isArray(actions) ? actions : []) {
    if (!a || typeof a !== 'object' || !isNum(a.at)) continue
    const at = Number(a.at)
    if (at < start || at > end) continue // 只看窗口内，未来时间戳也不记
    // 演练的账一条都不算真动作，先落进 dryRunSkipped 就结束
    if (a.dryRun) {
      dryRunSkipped += 1
      continue
    }
    // 自己发的帖也是开口：不然「只发了帖」的那天，塘报会印「没开口」
    if (a.kind === 'post' && a.mode === 'manual') manual += 1
    else if (a.kind === 'reply' || a.kind === 'comment' || a.kind === 'post') spoke += 1
    else if (a.kind === 'skip') skipped += 1
    else if (a.kind === 'error') errors += 1
  }
  const topPeers = topPeersOf(peers)
  const d = new Date(end)
  return {
    title: `塘报 · ${d.getMonth() + 1} 月 ${d.getDate()} 日`,
    lines: composeLines({ spoke, skipped, errors, dryRunSkipped, manual, topPeers, policy, hours }),
    stats: { spoke, skipped, errors, dryRunSkipped, manual, topPeers },
  }
}

// 塘报转纯文本：标题 + 正文（≤6 行）+ 一句口径说明，行数稳定，给会话推送用
export function digestToText(digest) {
  const d = digest && typeof digest === 'object' ? digest : {}
  const title = String(d.title || '塘报')
  const body = (Array.isArray(d.lines) ? d.lines : []).map(fit).filter(Boolean)
  // 就算传进来的塘报没正文，也留一句人话，别推个空壳出去
  const rows = body.length ? body : ['这阵子没开口，也没出错，就当在塘边蹲着。']
  return [title, ...rows.slice(0, MAX_LINES), '（只数真发出去的；演练不算数）'].join('\n')
}
