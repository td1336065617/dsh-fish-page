/**
 * 纯函数层：只解析 dataURL、按魔数认图片、算存盘文件名；不碰 IO，写盘留给 index.js。
 * 链路：浏览器 canvas 缩到 256×256 → dataURL → POST 宿主 → 这里解码校验 → 宿主写文件。
 */
import { createHash } from 'node:crypto'

/** 解码后允许的最大图片字节数：256×256 的 PNG/WebP 通常 30~60 KiB，96 KiB 够用又不至于放过原图。 */
export const AVATAR_MAX_BYTES = 96 * 1024

/** 只认声明这三种 mime：浏览器 toDataURL 在 Web 上就产出它们。 */
const DATA_URL_RE = /^data:(image\/(?:png|jpeg|webp));base64,([\s\S]*)$/i
/** 前端判断是不是图片时只看前缀，不解码、不判大小。 */
const DATA_URL_PREFIX_RE = /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i
const HTTP_URL_RE = /^https?:\/\/[^\s]+$/i
const EXT = { png: 'png', jpeg: 'jpg', webp: 'webp' }

/**
 * 严格 base64 解码：Buffer.from(...,'base64') 遇到脏字符是静默丢字节，这里先验字符集、长度和往返。
 * @returns {{bytes?: Buffer, error?: string}}
 */
function decodeBase64(body) {
  const raw = body.replace(/\s+/g, '')
  if (!raw) return { error: 'empty image payload' }
  if (raw.length % 4 === 1) return { error: 'invalid base64 length' }
  const padded = raw.padEnd(Math.ceil(raw.length / 4) * 4, '=')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(padded)) return { error: 'invalid base64 characters' }
  const bytes = Buffer.from(padded, 'base64')
  // 往返比对：非规范尾比特（如 "AB==" 里多出来的位）会被 Buffer 悄悄抹掉，这里当场抓住。
  if (bytes.toString('base64') !== padded) return { error: 'invalid base64 encoding' }
  return { bytes }
}

/** 解析图片 dataURL：成功 { ok:true, mime, bytes }，失败 { ok:false, error }，任何输入都不抛；只看声明的 mime，不验魔数。 */
export function parseDataUrl(str) {
  if (typeof str !== 'string') return { ok: false, error: 'dataURL must be a string' }
  const m = DATA_URL_RE.exec(str.trim())
  if (!m) return { ok: false, error: 'only data:image/(png|jpeg|webp);base64 is accepted' }
  const mime = m[1].toLowerCase()
  const decoded = decodeBase64(m[2])
  if (decoded.error) return { ok: false, mime, error: decoded.error }
  const { bytes } = decoded
  if (bytes.length === 0) return { ok: false, mime, error: 'empty image payload' }
  if (bytes.length > AVATAR_MAX_BYTES) {
    return { ok: false, mime, bytes, error: `image exceeds ${AVATAR_MAX_BYTES} bytes` }
  }
  return { ok: true, mime, bytes }
}

/** 按魔数认图片：'png' | 'jpeg' | 'webp' | null；PNG 看 8 字节签名、JPEG 看 FF D8 FF、WebP 看 RIFF????WEBP。 */
export function sniffImage(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : null
  if (!b || b.length < 3) return null
  if (
    b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a
  ) return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (
    b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  ) return 'webp'
  return null
}

/** 图片格式 → 扩展名（jpeg 落成 jpg）；不认识返回空串，由调用方兜底。 */
export function extFor(kind) {
  return EXT[kind] ?? ''
}

/** 算存盘文件名 `avatar-<hash8>.<ext>`（sha256 前 8 位）：换头像就换名，绕开浏览器和 HTTP 缓存。 */
export function avatarFileName(profile) {
  const p = profile && typeof profile === 'object' ? profile : {}
  const avatar = typeof p.avatar === 'string' ? p.avatar.trim() : ''
  const seed = avatar || String(p.id ?? p.name ?? '')
  const parsed = parseDataUrl(avatar)
  const ext = extFor(parsed.ok ? sniffImage(parsed.bytes) : null) || 'png'
  const hash = createHash('sha256').update(seed).digest('hex').slice(0, 8)
  return `avatar-${hash}.${ext}`
}

/** 前端判断该画 <img> 还是画 emoji：dataURL（png/jpeg/webp）或 http(s) 地址算图片，根相对路径不算。 */
export function isImageAvatar(value) {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v) return false
  return HTTP_URL_RE.test(v) || DATA_URL_PREFIX_RE.test(v)
}
