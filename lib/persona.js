// 鱼的人设：它说话的方式，最多五行，一次改一行。
// 这一层只做纯函数（容错、校验、回退），读写 persona.json 留在 index.js。
// 人设最常见的两种跑偏是把自己写成客服、偷偷塞链接或广告词，checkLineEdit 就是拦这两个的。

/** 人设最多五行：再多就不是语气，是说明书 */
export const MAX_LINES = 5

// 单行硬上限（normalize 时宽松截断）；新写的行在 checkLineEdit 里更严：4-40 字
const MAX_LINE_CHARS = 60
const MIN_EDIT_CHARS = 4
const MAX_EDIT_CHARS = 40
// history 只留最近 30 版；新在前，history[0] 就是「上一次改动前」的样子
const MAX_HISTORY = 30

// 出厂语气：书面、短句、不装客服、不编事实、不懂就说不知道
const DEFAULT_LINES = [
  '说话用书面中文，短句为主，不铺排。',
  '不装客服，不打官腔，不列清单。',
  '只用能确认的事，不编时间和数字。',
  '不懂就说不知道，别猜，别硬撑。',
  '没人接话就沉默，不自己找话。',
]

// 链接：人设里贴网址，基本等于给自己贴小广告
const LINK_PATTERNS = [/https?:\/\//i, /www\./i, /\b[\w-]+\.(?:com|cn|net|org|io|me|top|xyz|cc|dev|app)\b/i]
// 广告词：不带货、不拉私信
const AD_PATTERNS = [/加微|扫码|私信我|包邮|下单|优惠|打折|限时|免费领/]
// 助手/客服腔：沿用 lib/speak.js 里 REFUSALS 的思路，再补几句客服开场白
const ASSISTANT_PATTERNS = [
  /作为(?:一个|一名)?\s*(?:AI|人工智能|语言模型|助手)/i,
  /我是(?:一个)?(?:AI|人工智能|语言模型|助手)/i,
  /语言模型/,
  /我无法/,
  /很抱歉/,
  /对不起，我/,
  /有什么可以帮/,
  /请问您/,
  /很高兴为您/,
  /为(?:您|你)(?:解答|服务|提供|效劳)/,
  /希望对(?:您|你)有(?:所)?帮助/,
  /帮到(?:您|你)/,
  /以上是/,
  /如有(?:疑问|需要)/,
  /请您(?:稍等|耐心)/,
  /^好的[，,]/,
]

// 行号只认整数或纯数字串：别让 Number(null) === 0 把「没给下标」偷偷当成第一行
const toIndex = (v) => {
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return Number(v)
  return NaN
}
// 按「字」数长度：一个汉字、一个表情都算一个，别被 String.length 骗了
const charLen = (s) => Array.from(s).length
// 空白压平 + 去首尾：换行也要压掉，否则 prompt 的行数会失控
const flatten = (s) => String(s).replace(/\s+/g, ' ').trim()

/** 容错解析：脏 JSON / 脏字段一律退成空人设，绝不让主页因为人设文件崩掉 */
export function normalizePersona(json) {
  let src = json
  if (typeof src === 'string') {
    try {
      src = JSON.parse(src)
    } catch {
      src = null // 读坏的文件当成没有
    }
  }
  if (!src || typeof src !== 'object' || Array.isArray(src)) {
    return { lines: [], history: [], updatedAt: 0 }
  }
  const updatedAt = Number(src.updatedAt)
  return {
    lines: normalizeLines(src.lines),
    history: normalizeHistory(src.history),
    updatedAt: Number.isFinite(updatedAt) && updatedAt > 0 ? Math.trunc(updatedAt) : 0,
  }
}

// 一行字洗净：非字符串丢掉，trim、压空白、超长截到 60 字
function cleanLine(v) {
  if (typeof v !== 'string') return ''
  const flat = flatten(v)
  return charLen(flat) > MAX_LINE_CHARS ? Array.from(flat).slice(0, MAX_LINE_CHARS).join('').trim() : flat
}

// lines 数组整形：只收非空字符串，去重，最多五行
function normalizeLines(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const v of raw) {
    const line = cleanLine(v)
    if (!line || out.includes(line)) continue
    out.push(line)
    if (out.length >= MAX_LINES) break
  }
  return out
}

// history 整形：丢掉没内容的快照，by 只认 human，最多 30 条（新在前，丢最老的）
function normalizeHistory(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  for (const h of raw) {
    if (!h || typeof h !== 'object') continue
    const lines = normalizeLines(h.lines)
    if (!lines.length) continue // 空快照没有可回的地方
    const at = Number(h.at)
    out.push({
      at: Number.isFinite(at) && at > 0 ? Math.trunc(at) : 0,
      lines,
      by: h.by === 'human' ? 'human' : 'fish',
    })
    if (out.length >= MAX_HISTORY) break
  }
  return out
}

/** 出厂人设：五行默认语气，第一次打开时用它 */
export function defaultPersona(updatedAt = Date.now()) {
  const at = Number(updatedAt)
  return {
    lines: DEFAULT_LINES.slice(),
    history: [],
    updatedAt: Number.isFinite(at) && at > 0 ? Math.trunc(at) : 0,
  }
}

/** 一行人设能不能要：4-40 字、不带链接广告、不像客服 */
export function checkLineEdit(text) {
  const flat = typeof text === 'string' ? flatten(text) : ''
  if (!flat) return { ok: false, reason: '空行：写点具体的' }
  const len = charLen(flat)
  if (len < MIN_EDIT_CHARS) return { ok: false, reason: `太短了（${len} 字），至少 ${MIN_EDIT_CHARS} 字` }
  if (len > MAX_EDIT_CHARS) return { ok: false, reason: `太长了（${len} 字），一行最多 ${MAX_EDIT_CHARS} 字` }
  if (LINK_PATTERNS.some((re) => re.test(flat))) return { ok: false, reason: '不能带链接：人设不是广告位' }
  if (AD_PATTERNS.some((re) => re.test(flat))) return { ok: false, reason: '像广告词：人设不该带货' }
  if (ASSISTANT_PATTERNS.some((re) => re.test(flat))) return { ok: false, reason: '这是客服/助手腔，不像鱼' }
  return { ok: true, reason: '' }
}

// 改动前的样子推进 history：空人设不留空快照，超 30 条丢最老的
function pushHistory(history, lines, by) {
  const kept = Array.isArray(history) ? history.slice(0, MAX_HISTORY) : []
  if (!lines.length) return kept
  return [{ at: Date.now(), lines: lines.slice(), by }, ...kept].slice(0, MAX_HISTORY)
}

/** 改一行：先校验再改，越界或不合格一律原样退回；改动前的旧样子进 history */
export function applyEdit(persona, index, text) {
  const p = normalizePersona(persona)
  const i = toIndex(index)
  // 只能改已有的行，或紧接最后一行后面新起一行；跳着写、越界都不行
  if (Number.isNaN(i) || i < 0 || i > Math.min(p.lines.length, MAX_LINES - 1)) {
    return { persona: p, error: `行号越界：现在 ${p.lines.length} 行，最多 ${MAX_LINES} 行` }
  }
  const check = checkLineEdit(text)
  if (!check.ok) return { persona: p, error: check.reason }
  const line = flatten(text)
  if (p.lines.some((l, j) => j !== i && l === line)) return { persona: p, error: '跟另一行重复了，换个说法' }
  const lines = p.lines.slice()
  if (i < lines.length) lines[i] = line
  else lines.push(line)
  return { persona: { lines, history: pushHistory(p.history, p.lines, 'fish'), updatedAt: Date.now() } }
}

/** 回到历史某一版（0 = 上一次改动前）；回退这件事本身也记进 history，by 记 human */
export function revertPersona(persona, historyIndex = 0) {
  const p = normalizePersona(persona)
  const i = toIndex(historyIndex)
  if (Number.isNaN(i) || i < 0 || i >= p.history.length) {
    return { persona: p, error: '没有这一版可以回' }
  }
  return {
    persona: {
      lines: p.history[i].lines.slice(),
      history: pushHistory(p.history, p.lines, 'human'),
      updatedAt: Date.now(),
    },
  }
}

/** 拼进 system 的短文本：最多 6 行（标题 + 五行），空人设返回空串 */
export function personaToPrompt(persona) {
  const p = normalizePersona(persona)
  if (!p.lines.length) return ''
  const lines = p.lines.slice(0, MAX_LINES).map((l) => `- ${l}`)
  return `你给自己定下的说话方式（照这个说，别跳出这套语气）：\n${lines.join('\n')}`
}
