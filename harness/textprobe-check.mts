/**
 * textprobe 单元验证（0.6.0）
 *
 * 这一层决定「双击一个文件是打开编辑器还是下载」，以及「保存时用什么编码写回」，
 * 判错了后果都很重：文本当二进制 → 用户打不开；二进制当文本 → 存一次就把文件毁了；
 * 编码判错 → 中文全变问号。所以单独拎出来按字节测，不掺杂界面。
 */
import { Buffer } from 'node:buffer'
import { sniffText, decodeText, encodeText, detectEol } from '../src/main/textprobe.ts'

let pass = 0
let all = 0
const check = (name: string, cond: boolean, detail?: unknown): void => {
  all++
  if (cond) {
    pass++
    console.log('OK   ' + name)
  } else {
    console.log('FAIL ' + name + '  ' + JSON.stringify(detail))
  }
}

const utf8 = (s: string): Buffer => Buffer.from(s, 'utf8')

/* ---------- 1. 判断是不是文本 ---------- */

const plain = sniffText(utf8('listen 80;\nserver_name a;\n'))
check('普通 ASCII 配置识别为 UTF-8 文本', plain.text && plain.encoding === 'utf-8', plain)
check('LF 换行被认出来', plain.eol === 'lf', plain.eol)

const crlf = sniffText(utf8('a=1\r\nb=2\r\n'))
check('CRLF 换行被认出来', crlf.text && crlf.eol === 'crlf', crlf)

const utf8cn = sniffText(utf8('# 配置\n端口 = 8080\n'))
check('含中文的 UTF-8 不会被误判成二进制', utf8cn.text && utf8cn.encoding === 'utf-8', utf8cn)

// PNG 头 + 一堆 0x00：最典型的二进制
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52])
const pngMeta = sniffText(png)
check('PNG 被判定为二进制', pngMeta.text === false, pngMeta)
check('二进制给出原因', !!pngMeta.reason, pngMeta.reason)

// ELF：没有 NUL 段但控制字符密集
const elf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08])
check('ELF 头被判定为二进制', sniffText(elf).text === false, sniffText(elf))

// 二进制里夹着可打印字符（.so 常见），不能因为「有字母」就当文本
const mixed = Buffer.concat([Buffer.from('abcdefgh'), Buffer.from([0x00, 0x01, 0x02, 0x03])])
check('夹了可打印字符的二进制仍是二进制', sniffText(mixed).text === false, sniffText(mixed))

/* ---------- 2. 编码识别 ---------- */

const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('带 BOM 的中文')])
const bomMeta = sniffText(bom)
check('UTF-8 BOM 被单独识别', bomMeta.text && bomMeta.encoding === 'utf-8-bom', bomMeta)
check('BOM 不进正文', decodeText(bom, bomMeta) === '带 BOM 的中文', decodeText(bom, bomMeta))

// GBK「中文配置」= D6 D0 CE C4 C5 E4 D6 C3
const gbk = Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xc5, 0xe4, 0xd6, 0xc3])
const gbkMeta = sniffText(gbk)
check('GBK 被识别为 GB18030', gbkMeta.text && gbkMeta.encoding === 'gb18030', gbkMeta)
check('GBK 能正确解码出中文', decodeText(gbk, gbkMeta) === '中文配置', decodeText(gbk, gbkMeta))

// 'café'：主体是 ASCII，只有一个高位字节 —— 既不是合法 UTF-8 也不是合法 GB18030，
// 但高位占比低，应当按 latin1 当文本处理，而不是粗暴判成二进制
const latin = Buffer.from([0x63, 0x61, 0x66, 0xe9])
const latMeta = sniffText(latin)
check('高位字节少时按 latin1 处理而不是二进制', latMeta.text && latMeta.encoding === 'latin1', latMeta)
check('latin1 能解出原文', latMeta.text && decodeText(latin, latMeta) === 'café', decodeText(latin, latMeta))

/* ---------- 3. 保存必须原样写回 ---------- */

const sMeta = { text: true, encoding: 'utf-8' as const, eol: 'lf' as const }
check('UTF-8 + LF 原样写回', encodeText('a\nb\n', sMeta).toString('utf8') === 'a\nb\n')

const cMeta = { text: true, encoding: 'utf-8' as const, eol: 'crlf' as const }
check(
  '原 CRLF 的文件，保存后仍是 CRLF',
  encodeText('a\nb\n', cMeta).toString('utf8') === 'a\r\nb\r\n',
  encodeText('a\nb\n', cMeta).toString('utf8')
)
check(
  '原本就是 CRLF 的内容不会变成 CRCRLF',
  encodeText('a\r\nb\r\n', cMeta).toString('utf8') === 'a\r\nb\r\n',
  encodeText('a\r\nb\r\n', cMeta).toString('utf8')
)

const gMeta = { text: true, encoding: 'gb18030' as const, eol: 'lf' as const }
check(
  'GBK 文件保存后仍是 GBK（中文不乱码）',
  encodeText('中文配置', gMeta).equals(Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0xc5, 0xe4, 0xd6, 0xc3])),
  encodeText('中文配置', gMeta).toString('hex')
)

const bMeta = { text: true, encoding: 'utf-8-bom' as const, eol: 'lf' as const }
const back = encodeText('带 BOM 的中文', bMeta)
check('带 BOM 的文件保存后仍有 BOM', back[0] === 0xef && back[1] === 0xbb && back[2] === 0xbf, [...back.slice(0, 3)])

/* ---------- 4. 往返一致 ---------- */

const roundTrip = (raw: Buffer): boolean => {
  const m = sniffText(raw)
  if (!m.text) return false
  return encodeText(decodeText(raw, m), m).equals(raw)
}
check('UTF-8 往返字节完全一致', roundTrip(utf8('# 注释\nkey = 值\n')))
check('CRLF 往返字节完全一致', roundTrip(utf8('a=1\r\nb=2\r\n')))
check('GBK 往返字节完全一致', roundTrip(Buffer.from([0xd6, 0xd0, 0xce, 0xc4])))
check('带 BOM 往返字节完全一致', roundTrip(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), utf8('x=1\n')])))

/* ---------- 5. 边界 ---------- */

check('空文件当文本处理', sniffText(Buffer.alloc(0)).text === true)
check('detectEol 对纯 LF 返回 lf', detectEol('a\nb\n') === 'lf')
check('detectEol 对混合以 CRLF 为主返回 crlf', detectEol('a\r\nb\r\nc\n') === 'crlf')

console.log('==== ' + pass + '/' + all + ' 通过')
process.exit(pass === all ? 0 : 1)
