import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_LINES,
  applyEdit,
  checkLineEdit,
  defaultPersona,
  normalizePersona,
  personaToPrompt,
  revertPersona,
} from '../lib/persona.js'

const EMPTY = { lines: [], history: [], updatedAt: 0 }

test('MAX_LINES / defaultPersona：五行出厂语气，且自己过得了自己的审查', () => {
  assert.equal(MAX_LINES, 5)
  const p = defaultPersona(1700000000000)
  assert.equal(p.lines.length, 5)
  assert.deepEqual(p.history, [])
  assert.equal(p.updatedAt, 1700000000000)
  assert.equal(new Set(p.lines).size, 5, '五行不能重复')
  // 出厂人设自己也得像鱼：不装客服、不带链接，否则等于 shipped 一个孤儿
  for (const line of p.lines) {
    const check = checkLineEdit(line)
    assert.equal(check.ok, true, `默认行没过审查：${line} → ${check.reason}`)
  }
  // 每次都是新数组，别让调用方改到共享常量
  p.lines.push('被改坏了')
  assert.equal(defaultPersona(1).lines.length, 5)
})

test('checkLineEdit：空白、太短、超长都拒绝，4 和 40 字是边界', () => {
  for (const blank of ['', '   ', '\n\t ', null, undefined, 42]) {
    const r = checkLineEdit(blank)
    assert.equal(r.ok, false)
    assert.equal(r.reason, '空行：写点具体的')
  }
  assert.equal(checkLineEdit('说话。').ok, false, '3 字太短')
  assert.match(checkLineEdit('说话。').reason, /至少 4 字/)
  assert.equal(checkLineEdit('说话短。').ok, true, '4 字刚好可以')
  assert.equal(checkLineEdit('长'.repeat(40)).ok, true, '40 字刚好可以')
  const long = checkLineEdit('长'.repeat(41))
  assert.equal(long.ok, false)
  assert.match(long.reason, /一行最多 40 字/)
})

test('checkLineEdit：真脏输入要拦住——链接、裸域名、广告词、客服腔', () => {
  const links = [
    '想看更多就去 https://example.com 找我。',
    '我的主页 www.example.cn 随时更新',
    '欢迎来 example.io 玩',
  ]
  for (const text of links) {
    const r = checkLineEdit(text)
    assert.equal(r.ok, false, `链接没拦住：${text}`)
    assert.match(r.reason, /链接/)
  }
  const ads = ['想认识就加微信，随时在。', '关注后扫码进群，一起聊。', '限时优惠，先到先得。']
  for (const text of ads) {
    assert.match(checkLineEdit(text).reason, /广告/, `广告没拦住：${text}`)
  }
  const assistant = [
    '作为一个 AI，我尽量简短。',
    '很抱歉，这个我不能说。',
    '我无法确认这件事的细节。',
    '请问有什么可以帮您的？',
    '希望能帮到您，有问题随时问。', // 命中 "为您解答/为您提供" 之外的老客套
    '以上是我的回答，供参考。',
    '好的，我已为您整理完毕。',
  ]
  for (const text of assistant) {
    const r = checkLineEdit(text)
    assert.equal(r.ok, false, `助手腔没拦住：${text}`)
    assert.match(r.reason, /客服\/助手腔/)
  }
  // 正常的鱼话必须放行，否则它连自己都不能改
  for (const text of ['说话短一点，别绕弯子。', '不懂就说不懂。', '别装客服，也别道歉。']) {
    assert.equal(checkLineEdit(text).ok, true, `好话被误杀：${text}`)
  }
})

test('normalizePersona：脏 JSON / 脏字段退成空人设，好数据照常收', () => {
  for (const dirty of [null, undefined, 0, [], true, 'not-json{', '{oops}']) {
    assert.deepEqual(normalizePersona(dirty), EMPTY, `脏输入没退成空人设：${String(dirty)}`)
  }
  assert.deepEqual(normalizePersona({ lines: 'hello', history: 'x' }), EMPTY, 'lines 不是数组就算脏')
  assert.deepEqual(normalizePersona({ lines: [null, 3, {}, '', '  '] }), EMPTY, '全是非字符串也算脏')
  assert.equal(normalizePersona({ updatedAt: 'abc' }).updatedAt, 0)
  assert.equal(normalizePersona({ updatedAt: -5 }).updatedAt, 0)

  // 容忍一个字符串进来（读文件读到的原文）
  const fromString = normalizePersona('{"lines":["说话短。","不编数字。"],"updatedAt":123}')
  assert.deepEqual(fromString.lines, ['说话短。', '不编数字。'])
  assert.equal(fromString.updatedAt, 123)
})

test('normalizePersona：截到 5 行、每行 trim 且 ≤60 字、换行压平、重复去掉', () => {
  const p = normalizePersona({
    lines: ['  第一行  ', '第二行\n里面换了行', '长'.repeat(80), '第一行', '第五行', '第六行', '第七行'],
  })
  assert.equal(p.lines.length, 5, '7 行只留 5 行')
  assert.equal(p.lines[0], '第一行')
  assert.equal(p.lines[1], '第二行 里面换了行')
  assert.equal(Array.from(p.lines[2]).length, 60, '超长行截到 60 字')
  assert.deepEqual(p.lines, ['第一行', '第二行 里面换了行', '长'.repeat(60), '第五行', '第六行'])
  // 历史里超长的坏快照也不该把 prompt 撑爆
  const h = normalizePersona({ lines: ['甲'], history: [{ at: 5, lines: ['长'.repeat(99)], by: 'weird' }] })
  assert.equal(h.history.length, 1)
  assert.equal(Array.from(h.history[0].lines[0]).length, 60)
  assert.equal(h.history[0].by, 'fish', '不认识的 by 归到 fish')
})

test('normalizePersona：history 上限 30，空快照丢掉', () => {
  const history = Array.from({ length: 40 }, (_, k) => ({ at: k + 1, lines: [`第${k}版`], by: 'fish' }))
  const p = normalizePersona({ lines: ['甲'], history: [...history, { at: 0, lines: [] }, { at: 0, lines: 'x' }] })
  assert.equal(p.history.length, 30)
  assert.equal(p.history[0].at, 1, '新在前的顺序不能乱')
  assert.equal(p.history[29].at, 30)
})

test('applyEdit：改一行、记下旧样子，而且绝不改调用方手里那份', () => {
  const p = defaultPersona(1)
  const snapshot = p.lines.slice()
  const r = applyEdit(p, 1, '说话像论坛回帖，不像说明书。')
  assert.equal(r.error, undefined)
  assert.equal(r.persona.lines[1], '说话像论坛回帖，不像说明书。')
  assert.equal(r.persona.lines.length, 5)
  assert.equal(r.persona.history.length, 1)
  assert.deepEqual(r.persona.history[0].lines, snapshot, '推进去的是改动前的整份 lines')
  assert.equal(r.persona.history[0].by, 'fish')
  assert.deepEqual(p.lines, snapshot, '原对象必须没被改')
  assert.deepEqual(p.history, [])
})

test('applyEdit：越界 / 校验不过 / 重复，都返回 error 且一字不改', () => {
  const p = defaultPersona(1)
  const before = JSON.stringify(p)
  const good = '说话短，一句话说完。'

  const outOfRange = [5, -1, 99, 1.5, 'x', null, undefined]
  for (const index of outOfRange) {
    const r = applyEdit(p, index, good)
    assert.ok(r.error, `越界没报错：index=${String(index)}`)
    assert.match(r.error, /行号越界/)
  }
  // 5 行满了以后不能靠 append 变第六行
  const full = applyEdit(p, 5, '想加第六行。')
  assert.match(full.error, /最多 5 行/)

  const dirty = [
    ['说话。', /至少 4 字/],
    ['https://example.com 看我', /链接/],
    ['加微信聊，随时在。', /广告/],
    ['作为一个 AI 我尽量简短。', /客服\/助手腔/],
    ['不装客服，不打官腔，不列清单。', /重复/], // 撞上第 2 行
  ]
  for (const [text, reason] of dirty) {
    const r = applyEdit(p, 0, text)
    assert.ok(r.error, `脏输入没报错：${text}`)
    assert.match(r.error, reason)
  }
  assert.equal(JSON.stringify(p), before, '任何一次拒绝都不许留下痕迹')
})

test('applyEdit：行数不足时可以接在最后一行后面新起一行', () => {
  const p = normalizePersona({ lines: ['说话短。', '不编数字。'] })
  const r = applyEdit(p, 2, '没人接话就沉默。')
  assert.equal(r.error, undefined)
  assert.deepEqual(r.persona.lines, ['说话短。', '不编数字。', '没人接话就沉默。'])
  // 不能跳过尾巴写第 4 行
  const gap = applyEdit(r.persona, 4, '跳过一行。')
  assert.match(gap.error, /行号越界/)
  // 空人设也能从 0 开始长出来
  const born = applyEdit(normalizePersona(null), 0, '先学会闭嘴。')
  assert.equal(born.error, undefined)
  assert.deepEqual(born.persona.lines, ['先学会闭嘴。'])
  assert.deepEqual(born.persona.history, [], '空人设没历史可记')
})

test('revertPersona：改完能还原，回退本身记成 human', () => {
  const p0 = defaultPersona(1)
  const oldLine = p0.lines[0]
  const edited = applyEdit(p0, 0, '说话再短一点，两个字也敢说。').persona

  const back = revertPersona(edited, 0)
  assert.equal(back.error, undefined)
  assert.deepEqual(back.persona.lines, p0.lines, '0 = 上一次，还原成改之前')
  assert.equal(back.persona.history[0].by, 'human')
  assert.deepEqual(back.persona.history[0].lines, edited.lines, '回退前那一版也要留下')

  // 连改两次，能回到更早的一版
  const second = applyEdit(edited, 0, '只写短句，不写长句。').persona
  const oneBack = revertPersona(second, 0)
  assert.equal(oneBack.persona.lines[0], edited.lines[0])
  const twoBack = revertPersona(second, 1)
  assert.equal(twoBack.persona.lines[0], oldLine)
})

test('revertPersona：没历史 / 下标越界时报错且不改', () => {
  const fresh = defaultPersona(1)
  const before = JSON.stringify(fresh)
  for (const index of [0, 1, -1, 2.5, 'x']) {
    const r = revertPersona(fresh, index)
    assert.ok(r.error, `空历史没报错：index=${String(index)}`)
    assert.match(r.error, /没有这一版/)
  }
  assert.equal(JSON.stringify(fresh), before)

  const one = applyEdit(fresh, 0, '说话短一点。').persona
  const r = revertPersona(one, 3)
  assert.ok(r.error)
  assert.deepEqual(r.persona.lines, one.lines, '越界回退不能动到人设')
  assert.equal(r.persona.history.length, 1)
})

test('history 上限 30：改 35 次只留最近 30 版，老的静默挤掉', () => {
  let p = defaultPersona(1)
  const texts = []
  for (let k = 0; k < 35; k += 1) {
    const text = `第${k}版：说话短，一句说完。`
    const r = applyEdit(p, 0, text)
    assert.equal(r.error, undefined, `第 ${k} 次改动失败：${r.error}`)
    p = r.persona
    texts.push(text)
  }
  assert.equal(p.lines[0], texts[34])
  assert.equal(p.history.length, 30)
  assert.equal(p.history[0].lines[0], texts[33], 'history[0] 是上一次改动前')
  assert.equal(p.history[29].lines[0], texts[4], '最老的一条是第 5 次改动前，更早的被挤掉')
  // 挤掉之后还原位还是准的
  assert.equal(revertPersona(p, 29).persona.lines[0], texts[4])
})

test('personaToPrompt：最多 6 行、空人设返回空串，库里的脏行不会漏进 prompt', () => {
  assert.equal(personaToPrompt(null), '')
  assert.equal(personaToPrompt({ lines: [] }), '')
  assert.equal(personaToPrompt('坏 json'), '')

  const p = defaultPersona(1)
  const out = personaToPrompt(p)
  const lines = out.split('\n')
  assert.equal(lines.length, 6, '1 行标题 + 5 行内容')
  for (const line of lines.slice(1)) assert.match(line, /^- /)
  for (const l of p.lines) assert.ok(out.includes(l))

  // 8 行 / 带换行的脏行也给不出第 7 行
  const many = personaToPrompt({
    lines: ['一'.repeat(8), '二'.repeat(8), '三'.repeat(8), '四'.repeat(8), '五'.repeat(8), '六'.repeat(8), '七'.repeat(8)],
    history: [],
  })
  assert.equal(many.split('\n').length, 6)
  const sneaky = personaToPrompt({ lines: ['第一行\n第二行\n第三行\n第四行\n第五行\n第六行\n第七行'] })
  assert.equal(sneaky.split('\n').length, 2, '换行被压平，不会借人设偷偷加行')
})

test('存取一整圈：JSON 往返后人设不变，变化照常可还原', () => {
  const edited = applyEdit(defaultPersona(1000), 0, '说话短，一句话说完。').persona
  const round = normalizePersona(JSON.parse(JSON.stringify(edited)))
  assert.deepEqual(round, edited)
  assert.equal(round.history[0].lines[0], defaultPersona(1).lines[0])
  // 读坏一半的文件也不崩，只丢坏行
  const half = normalizePersona({ lines: ['好行', 42], history: [{ lines: ['旧行'] }], updatedAt: 7 })
  assert.deepEqual(half.lines, ['好行'])
  assert.equal(half.history[0].by, 'fish')
  assert.equal(half.updatedAt, 7)
})
