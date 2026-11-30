/** POSIX 单引号转义，用于拼接远程 shell 命令时防注入 */
export function q(s: string): string {
  return `'` + s.replace(/'/g, `'\\''`) + `'`
}

export function posixDirname(p: string): string {
  const i = p.lastIndexOf('/')
  if (i <= 0) return '/'
  return p.slice(0, i)
}

export function posixBasename(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}

/** 规范成绝对 POSIX 路径：合并重复斜杠、去掉结尾斜杠 */
export function posixNorm(p: string): string {
  const t = '/' + p.split('/').filter(Boolean).join('/')
  return t
}

/** etime 形如 3-02:11:05 / 02:11:05 / 11:05 / 05 → 中文短格式 */
export function fmtEtime(e: string): string {
  if (!e) return '-'
  let days = 0
  let rest = e.trim()
  const dm = rest.match(/^(\d+)-(.*)$/)
  if (dm) {
    days = Number(dm[1])
    rest = dm[2]
  }
  const parts = rest.split(':').map((n) => Number(n) || 0)
  let h = 0
  let m = 0
  let s = 0
  if (parts.length >= 3) {
    ;[h, m, s] = parts
  } else if (parts.length === 2) {
    ;[m, s] = parts
  } else {
    s = parts[0] ?? 0
  }

  const seg: string[] = []
  if (days > 0) seg.push(`${days}天`)
  if (days > 0 || h > 0) seg.push(`${h}小时`)
  if (days === 0 && (h > 0 || m > 0)) seg.push(`${m}分`)
  if (days === 0 && h === 0) seg.push(`${s}秒`)
  return seg.slice(0, 2).join(' ') || '-'
}
