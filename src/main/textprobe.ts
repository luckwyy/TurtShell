/**
 * 文本文件探测与编解码。
 *
 * 为什么要单独一层：
 * - 双击文件时要先判断「这是不是文本」才能决定是打开编辑器还是下载，
 *   这个判断不能靠扩展名（.conf / .ini / .sh / .env 都是文本，.bin 也可能是文本）。
 * - 编辑保存**必须原样写回**：原来 UTF-8 就存 UTF-8，原来 GBK 就存 GBK，
 *   原来 CRLF 就还是 CRLF。统一转成 UTF-8 会把配置文件改坏 ——
 *   很多服务读配置时按字节比较，换行符变了也会出问题。
 *
 * 这里的函数都是纯函数（只吃 Buffer、不碰网络），便于直接跑断言。
 */

import iconv from 'iconv-lite'

/**
 * 支持的文本编码。
 *
 * 为什么需要 iconv-lite：Node 的 Buffer/TextDecoder **只能解码** GB18030/GBK，
 * 没有任何内置办法把字符串**编码回** GBK。少了这一半能力，「保持原编码」就做不到——
 * 服务器上相当多的 .conf 是 GBK 的，存成 UTF-8 之后服务读进去全是乱码。
 */
export type TextEncoding = 'utf-8' | 'utf-8-bom' | 'gb18030' | 'latin1'

/** 换行风格 */
export type Eol = 'lf' | 'crlf'

export interface TextMeta {
  /** 能不能当文本编辑 */
  text: boolean
  /** 不能编辑的原因（给用户看） */
  reason?: string
  encoding: TextEncoding
  eol: Eol
}

/** 控制字符占比超过这个比例就按二进制处理（\t \n \r 不算） */
const CTRL_RATIO = 0.02

/**
 * 是不是「看起来像二进制」。
 *
 * 判据按可靠度排序：
 * 1. 出现 0x00 —— 文本文件里不会有 NUL，这是最强信号（png/jpg/zip/elf 都有）；
 * 2. 控制字符（除 \t \n \r 与 0x7F）占比过高 —— 抓那些没有 NUL 的二进制；
 * 3. 既不是合法 UTF-8 也不是合法 GB18030 —— 说明字节流根本不是任何一种常见文本编码。
 */
function looksBinary(buf: Buffer): boolean {
  if (buf.length === 0) return false
  if (buf.includes(0)) return true

  let ctrl = 0
  for (const b of buf) {
    // 0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F, 0x7F
    if ((b < 0x09 || (b > 0x0d && b < 0x20) || b === 0x7f)) ctrl++
  }
  if (ctrl / buf.length > CTRL_RATIO) return true
  return false
}

/** 严格解码：能解出来才算，解不出返回 null */
function tryDecode(buf: Buffer, enc: string): string | null {
  try {
    return new TextDecoder(enc, { fatal: true }).decode(buf)
  } catch {
    return null
  }
}

/** 统计换行风格：有 CRLF 且不少于独占的 LF 就算 CRLF */
export function detectEol(text: string): Eol {
  let crlf = 0
  let loneLf = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue
    if (i > 0 && text[i - 1] === '\r') crlf++
    else loneLf++
  }
  return crlf > 0 && crlf >= loneLf ? 'crlf' : 'lf'
}

const BOM = [0xef, 0xbb, 0xbf]

function hasBom(buf: Buffer): boolean {
  return buf.length >= 3 && buf[0] === BOM[0] && buf[1] === BOM[1] && buf[2] === BOM[2]
}

/**
 * 判断这段字节是不是可编辑文本，并给出编码与换行风格。
 *
 * 编码判定顺序：BOM → 严格 UTF-8 → 严格 GB18030 → latin1。
 * GB18030 放在 latin1 前面，是因为 latin1 对任何字节串都能「成功」解码，
 * 放前面会把所有 GBK 文件误判成 latin1，保存时就把中文写坏了。
 */
export function sniffText(buf: Buffer): TextMeta {
  if (looksBinary(buf)) {
    return { text: false, reason: '文件内容不是文本（按二进制处理）', encoding: 'utf-8', eol: 'lf' }
  }
  if (buf.length === 0) {
    return { text: true, encoding: 'utf-8', eol: 'lf' }
  }

  if (hasBom(buf)) {
    const body = buf.subarray(3)
    const s = tryDecode(body, 'utf-8')
    // 有 BOM 却解不出 UTF-8，只能当二进制，硬编辑只会毁文件
    if (s === null) {
      return { text: false, reason: '文件带有 BOM 但内容不是合法 UTF-8', encoding: 'utf-8', eol: 'lf' }
    }
    return { text: true, encoding: 'utf-8-bom', eol: detectEol(s) }
  }

  const u = tryDecode(buf, 'utf-8')
  if (u !== null) return { text: true, encoding: 'utf-8', eol: detectEol(u) }

  const g = tryDecode(buf, 'gb18030')
  if (g !== null) return { text: true, encoding: 'gb18030', eol: detectEol(g) }

  // 走到这里说明字节流既不是 UTF-8 也不是 GB18030。
  // ASCII 之外的字节可能只是 latin1 的欧洲字符，也可能是二进制；
  // looksBinary 已经筛过控制字符，这里再要求「高位字节占比不高」才敢当文本。
  let high = 0
  for (const b of buf) if (b >= 0x80) high++
  if (high / buf.length > 0.3) {
    return { text: false, reason: '文件内容不是文本（按二进制处理）', encoding: 'utf-8', eol: 'lf' }
  }
  const l = tryDecode(buf, 'latin1')
  if (l === null) {
    return { text: false, reason: '无法识别文本编码', encoding: 'utf-8', eol: 'lf' }
  }
  return { text: true, encoding: 'latin1', eol: detectEol(l) }
}

/** 按探测结果把字节解成字符串（BOM 不进入内容） */
export function decodeText(buf: Buffer, meta: TextMeta): string {
  const body = meta.encoding === 'utf-8-bom' ? buf.subarray(3) : buf
  const enc = meta.encoding === 'gb18030' ? 'gb18030' : meta.encoding === 'latin1' ? 'latin1' : 'utf-8'
  // 已经 sniff 过是文本，这里解不出就退回 utf-8 宽松解码，不让界面直接报错
  return tryDecode(body, enc) ?? new TextDecoder(enc).decode(body)
}

/**
 * 按探测结果把字符串写回字节。
 *
 * 换行要还原成文件原本的风格：浏览器里的 textarea 一律给 `\n`，
 * 直接写回去会把原来的 CRLF 文件整体改成 LF —— 对 .conf、.sh 这类文件
 * 属于「改了格式」，不是用户想要的。
 */
export function encodeText(content: string, meta: TextMeta): Buffer {
  const lf = content.replace(/\r\n/g, '\n')
  const body = meta.eol === 'crlf' ? lf.replace(/\n/g, '\r\n') : lf
  // Buffer.from 只认 utf8 / latin1 之类的单字节与 UTF 系列，GBK 必须走 iconv
  const bytes =
    meta.encoding === 'gb18030' ? iconv.encode(body, 'gb18030') : Buffer.from(body, 'utf8')
  if (meta.encoding === 'utf-8-bom') {
    return Buffer.concat([Buffer.from(BOM), bytes])
  }
  return bytes
}

/** 给用户看的编码名 */
export function encodingLabel(meta: TextMeta): string {
  switch (meta.encoding) {
    case 'utf-8-bom':
      return 'UTF-8（带 BOM）'
    case 'gb18030':
      return 'GB18030 / GBK'
    case 'latin1':
      return 'Latin-1'
    default:
      return 'UTF-8'
  }
}
