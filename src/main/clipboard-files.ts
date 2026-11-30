import { clipboard } from 'electron'
import fs from 'node:fs'
import nodePath from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 读取系统剪贴板里「在资源管理器里复制的文件 / 文件夹」。
 *
 * 注意 Electron 45 起主进程的 clipboard 换成了异步 API：
 * 只有 `read() / write() / readText() / writeText() / has() / clear()`，
 * 老的 `readBuffer('FileNameW')` 已经不存在（调用会直接报 not a function）。
 * `read()` 返回 ClipboardItem[]，每项用 `types` 列出格式、`getType(fmt)` 取 Blob。
 *
 * 资源管理器复制文件时，Chromium 侧能看到的是 `text/uri-list`：
 *   file:///C:/Users/9/Desktop/a.txt\r\nfile:///C:/Users/9/Desktop/b
 * 这是最稳的一条路（跨平台也是同一格式）。同时还存在 Windows 原生的
 * `FileName` / `FileNameW`（DROPFILES 结构），作为兜底一起解析。
 */

/** `file:///C:/x/a.txt` → `C:/x/a.txt`；`file:///Users/a.txt` → `/Users/a.txt` */
function uriToPath(line: string): string {
  const s = line.trim()
  if (!s) return ''
  if (!/^file:\/\//i.test(s)) return s

  let p: string
  try {
    p = fileURLToPath(s)
  } catch {
    // 含 # 或 % 等非法转义时 fileURLToPath 会抛，退回手工解码
    try {
      p = decodeURIComponent(s.replace(/^file:\/\//i, ''))
    } catch {
      p = s.replace(/^file:\/\//i, '')
    }
  }
  // Windows：`/C:/Users/...` 去掉盘符前的斜杠，后续 fs 调用才认
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1)
  return p
}

/** DROPFILES（CF_HDROP）或「双 \0 结尾的宽字符串列表」→ 路径数组 */
function parseNativeList(buf: Buffer): string[] {
  if (!buf || buf.length === 0) return []

  // 有 DROPFILES 头：前 4 字节是 pFiles 偏移，之后才是宽字符串
  if (buf.length >= 20) {
    const pFiles = buf.readUInt32LE(0)
    if (pFiles > 0 && pFiles < buf.length && (buf.length - pFiles) % 2 === 0) {
      const list = splitWide(buf.subarray(pFiles))
      if (list.length > 0) return list
    }
  }

  // 没有头：直接是 ANSI 或 UTF-16 的路径串
  const wide = splitWide(buf)
  if (wide.length > 0) return wide
  return buf
    .toString('utf8')
    .split('\u0000')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

function splitWide(buf: Buffer): string[] {
  if (buf.length < 4) return []
  const text = buf.toString('ucs2')
  const parts = text.split('\u0000').map((s) => s.replace(/[\u0001-\u0008\u000b-\u001f]/g, '').trim())
  // 全是可打印字符、且看起来像路径的才算数，避免把二进制垃圾当文件名
  const paths = parts.filter((s) => s.length > 1 && /^[A-Za-z]:[\\/]|^\//.test(s))
  return paths
}

/** 去重 + 只保留真实存在的路径（剪贴板里的路径可能已被删除/移动） */
function keepExisting(paths: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of paths) {
    const p = raw.trim().replace(/[\\/]+$/, '')
    if (!p) continue
    if (!nodePath.isAbsolute(p)) continue
    const key = process.platform === 'win32' ? p.toLowerCase() : p
    if (seen.has(key)) continue
    try {
      if (!fs.existsSync(p)) continue
    } catch {
      continue
    }
    seen.add(key)
    out.push(p)
  }
  return out
}

/** 读剪贴板里的文件列表；没有文件时返回空数组 */
export async function readClipboardFiles(): Promise<string[]> {
  let items: Electron.ClipboardItem[]
  try {
    items = await clipboard.read()
  } catch {
    return []
  }

  const uriList: string[] = []
  const native: string[] = []

  for (const item of items) {
    const types = item.types ?? []
    for (const t of types) {
      const lower = t.toLowerCase()
      const isUri = lower === 'text/uri-list'
      const isNative = /format="(filenamew?|cf_hdrop)"/i.test(t)
      if (!isUri && !isNative) continue
      let buf: Buffer
      try {
        // 二进制格式拿到的是 Blob；书签类格式拿到的是 ClipboardBookmark，取不到字节
        const got = (await item.getType(t)) as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> }
        if (typeof got?.arrayBuffer !== 'function') continue
        buf = Buffer.from(await got.arrayBuffer())
      } catch {
        continue
      }
      if (isUri) {
        for (const line of buf.toString('utf8').split(/\r?\n/)) {
          const p = uriToPath(line)
          if (p) uriList.push(p)
        }
      } else {
        native.push(...parseNativeList(buf))
      }
    }
  }

  // uri-list 优先（编码规范、跨平台一致）；为空时再用原生格式兜底
  const first = keepExisting(uriList)
  return first.length > 0 ? first : keepExisting(native)
}
