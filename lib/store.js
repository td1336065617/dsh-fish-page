/**
 * 本地存储：只读写 $DSH_HOME/fish-page/ 下的三个文件。
 * 写入一律"临时文件 + rename"，避免半截 JSON 把主页读崩。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

export function dshHome(env = process.env) {
  return env.DSH_HOME || path.join(env.HOME || os.homedir(), '.dsh')
}

export function dataDir(env = process.env) {
  return path.join(dshHome(env), 'fish-page')
}

export async function readJson(file, fallback = null) {
  try {
    const text = await fs.readFile(file, 'utf8')
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

export async function writeJson(file, value, mode = 0o644) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, JSON.stringify(value, null, 2), { mode })
  await fs.rename(tmp, file)
  try {
    await fs.chmod(file, mode)
  } catch {
    /* 某些文件系统不支持 chmod，忽略 */
  }
}

export async function exists(file) {
  try {
    await fs.access(file)
    return true
  } catch {
    return false
  }
}

export async function removeFile(file) {
  try {
    await fs.unlink(file)
  } catch {
    /* 不存在即视为已删除 */
  }
}
