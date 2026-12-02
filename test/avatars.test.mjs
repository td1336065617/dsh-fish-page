import test from 'node:test'
import assert from 'node:assert/strict'
import {
  AVATAR_MAX_BYTES,
  avatarFileName,
  extFor,
  isImageAvatar,
  parseDataUrl,
  sniffImage,
} from '../lib/avatars.js'

// 真图：1×1 PNG 和 1×1 baseline JPEG，魔数真实，不是拼出来的假头。
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const JPEG_B64 = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='
const PNG_URL = `data:image/png;base64,${PNG_B64}`
const JPEG_URL = `data:image/jpeg;base64,${JPEG_B64}`
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')])
const WEBP_URL = `data:image/webp;base64,${WEBP_BYTES.toString('base64')}`

test('parseDataUrl：合法 png dataURL 解出字节', () => {
  const r = parseDataUrl(PNG_URL)
  assert.equal(r.ok, true)
  assert.equal(r.mime, 'image/png')
  assert.ok(r.bytes instanceof Buffer)
  assert.equal(sniffImage(r.bytes), 'png')
  assert.equal(r.bytes.length, 70)
})

test('parseDataUrl：合法 jpeg / webp dataURL', () => {
  const j = parseDataUrl(JPEG_URL)
  assert.equal(j.ok, true)
  assert.equal(j.mime, 'image/jpeg')
  assert.equal(sniffImage(j.bytes), 'jpeg')

  const w = parseDataUrl(WEBP_URL)
  assert.equal(w.ok, true)
  assert.equal(w.mime, 'image/webp')
  assert.equal(sniffImage(w.bytes), 'webp')
})

test('parseDataUrl：mime 与魔数不符——各验各的，不互相盖章', () => {
  // 声明 png，实际字节是 jpeg：解析放行，靠调用方比对 sniffImage 才发现
  const r = parseDataUrl(`data:image/png;base64,${JPEG_B64}`)
  assert.equal(r.ok, true)
  assert.equal(r.mime, 'image/png')
  assert.equal(sniffImage(r.bytes), 'jpeg')
})

test('parseDataUrl：只认 png/jpeg/webp，gif 等直接拒', () => {
  for (const bad of ['data:image/gif;base64,R0lGODlhAQABAAAAACw=', 'data:text/plain;base64,aGk=', 'data:image/svg+xml;base64,PHN2Zy8+']) {
    const r = parseDataUrl(bad)
    assert.equal(r.ok, false, bad)
    assert.match(r.error, /only data:image/)
  }
})

test('parseDataUrl：base64 坏掉给 error，不抛', () => {
  const dirty = parseDataUrl('data:image/png;base64,!!!not-base64!!!')
  assert.equal(dirty.ok, false)
  assert.match(dirty.error, /base64/)

  const shortLen = parseDataUrl('data:image/png;base64,QUJDR') // 长度 1 mod 4
  assert.equal(shortLen.ok, false)
  assert.match(shortLen.error, /base64/)

  // "AB==" 的尾比特非规范，Buffer 会静默抹掉，必须被往返比对抓住
  const nonCanon = parseDataUrl('data:image/png;base64,AB==')
  assert.equal(nonCanon.ok, false)
  assert.match(nonCanon.error, /base64/)

  const empty = parseDataUrl('data:image/png;base64,')
  assert.equal(empty.ok, false)
  assert.match(empty.error, /empty/)
})

test('parseDataUrl：非字符串输入也不抛', () => {
  for (const v of [null, undefined, 42, {}, Buffer.from([1, 2, 3]), '']) {
    const r = parseDataUrl(v)
    assert.equal(r.ok, false)
    assert.equal(typeof r.error, 'string')
  }
})

test('parseDataUrl：超限报 error，边界刚好等于上限放行', () => {
  const head = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const fit = Buffer.concat([head, Buffer.alloc(AVATAR_MAX_BYTES - head.length)])
  const over = Buffer.concat([head, Buffer.alloc(AVATAR_MAX_BYTES - head.length + 1)])
  assert.equal(fit.length, AVATAR_MAX_BYTES)
  assert.equal(over.length, AVATAR_MAX_BYTES + 1)

  const okEdge = parseDataUrl(`data:image/png;base64,${fit.toString('base64')}`)
  assert.equal(okEdge.ok, true)
  assert.equal(okEdge.bytes.length, AVATAR_MAX_BYTES)

  const tooBig = parseDataUrl(`data:image/png;base64,${over.toString('base64')}`)
  assert.equal(tooBig.ok, false)
  assert.match(tooBig.error, /exceeds/)
  assert.ok(tooBig.bytes.length > AVATAR_MAX_BYTES)
})

test('sniffImage：认魔数，不认扩展名和 mime', () => {
  assert.equal(sniffImage(Buffer.from(PNG_B64, 'base64')), 'png')
  assert.equal(sniffImage(Buffer.from(JPEG_B64, 'base64')), 'jpeg')
  assert.equal(sniffImage(WEBP_BYTES), 'webp')
  assert.equal(sniffImage(Buffer.from('GIF89a')), null)
  assert.equal(sniffImage(Buffer.from([0x89, 0x50])), null)
  assert.equal(sniffImage(Buffer.alloc(0)), null)
  assert.equal(sniffImage('iVBOR'), null)
  assert.equal(sniffImage(null), null)
  // RIFF 但第 8 字节不是 WEBP（比如 WAV）
  assert.equal(sniffImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')])), null)
})

test('extFor：jpeg 落成 jpg，未知格式返回空串', () => {
  assert.equal(extFor('png'), 'png')
  assert.equal(extFor('jpeg'), 'jpg')
  assert.equal(extFor('webp'), 'webp')
  assert.equal(extFor('gif'), '')
  assert.equal(extFor(undefined), '')
})

test('avatarFileName：同一份头像稳定、换了头像就换名、按真实格式给扩展名', () => {
  const a = avatarFileName({ id: 'u1', avatar: PNG_URL })
  assert.match(a, /^avatar-[0-9a-f]{8}\.png$/)
  assert.equal(a, avatarFileName({ id: 'u1', avatar: PNG_URL }))

  const b = avatarFileName({ id: 'u1', avatar: JPEG_URL })
  assert.match(b, /^avatar-[0-9a-f]{8}\.jpg$/)
  assert.notEqual(a.slice(0, 15), b.slice(0, 15))

  const w = avatarFileName({ id: 'u1', avatar: WEBP_URL })
  assert.match(w, /\.webp$/)

  // 没有头像 / 不是对象：退回身份字段，扩展名兜底 png，永不产出非法文件名
  assert.match(avatarFileName({ id: 'u1' }), /^avatar-[0-9a-f]{8}\.png$/)
  assert.match(avatarFileName({ name: '鲸鲸', avatar: '🐋' }), /^avatar-[0-9a-f]{8}\.png$/)
  assert.match(avatarFileName(null), /^avatar-[0-9a-f]{8}\.png$/)
})

test('isImageAvatar：dataURL 与 http(s) 算图片，emoji 和别的协议不算', () => {
  assert.equal(isImageAvatar(PNG_URL), true)
  assert.equal(isImageAvatar(`  ${JPEG_URL}  `), true)
  assert.equal(isImageAvatar(WEBP_URL), true)
  assert.equal(isImageAvatar('https://example.com/a.png'), true)
  assert.equal(isImageAvatar('http://example.com/a.jpg'), true)

  assert.equal(isImageAvatar('🐋'), false)
  assert.equal(isImageAvatar(''), false)
  assert.equal(isImageAvatar('   '), false)
  assert.equal(isImageAvatar(null), false)
  assert.equal(isImageAvatar(undefined), false)
  assert.equal(isImageAvatar({ src: PNG_URL }), false)

  // 非图片：别的 mime、别的协议、根相对路径、javascript 伪协议
  assert.equal(isImageAvatar('data:image/gif;base64,R0lGODlhAQABAAAAACw='), false)
  assert.equal(isImageAvatar('data:image/png;base64,'), false)
  assert.equal(isImageAvatar('ftp://example.com/a.png'), false)
  assert.equal(isImageAvatar('javascript:alert(1)'), false)
  assert.equal(isImageAvatar('/plugin-fish-page/api/avatar/a.png'), false)

  // 前端只判前缀，不判大小：超限的 dataURL 仍该走 <img>，让宿主去拒写
  const huge = `data:image/png;base64,${Buffer.alloc(AVATAR_MAX_BYTES + 1).toString('base64')}`
  assert.equal(isImageAvatar(huge), true)
})
