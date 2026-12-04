const now = Date.now()
const at = (s: string): number => new Date(s.replace(/-/g, '/')).getTime()
/** 时间与名称顺序故意错开，并让目录的时间夹在文件之间——复现「看起来乱序」的场景 */
const entries = [
  { name: 'logs', type: 'd', size: 0, modifyTime: at('2025-09-19 16:22'), modifyText: '2025-09-19 16:22', isDir: true, rights: 'drwxr-xr-x' },
  { name: 'archive', type: 'd', size: 0, modifyTime: at('2026-11-29 21:51'), modifyText: '2026-11-29 21:51', isDir: true, rights: 'drwxr-xr-x' },
  { name: 'kernel.bin', type: '-', size: 76650000, modifyTime: at('2025-09-17 19:01'), modifyText: '2025-09-17 19:01', isDir: false, rights: '-rw-r--r--' },
  { name: 'b.txt', type: '-', size: 26000, modifyTime: at('2026-09-27 23:32'), modifyText: '2026-09-27 23:32', isDir: false, rights: '-rw-r--r--' },
  { name: 'a.txt', type: '-', size: 1200, modifyTime: at('2026-01-05 08:10'), modifyText: '2026-01-05 08:10', isDir: false, rights: '-rw-r--r--' },
  { name: 'c.sh', type: '-', size: 512, modifyTime: at('2026-11-30 09:40'), modifyText: '2026-11-30 09:40', isDir: false, rights: '-rwxr-xr-x' },
  { name: 'e.pl', type: '-', size: 800, modifyTime: at('2026-11-28 10:05'), modifyText: '2026-11-28 10:05', isDir: false, rights: '-rw-r--r--' },
  // 隐藏项（. 开头）：默认不显示，用「显示隐藏文件」菜单项切换
  { name: '.bashrc', type: '-', size: 3771, modifyTime: at('2026-10-02 08:00'), modifyText: '2026-10-02 08:00', isDir: false, rights: '-rw-r--r--' },
  { name: '.ssh', type: 'd', size: 0, modifyTime: at('2026-11-01 12:00'), modifyText: '2026-11-01 12:00', isDir: true, rights: 'drwx------' },
  { name: '.env', type: '-', size: 210, modifyTime: at('2026-11-20 22:10'), modifyText: '2026-11-20 22:10', isDir: false, rights: '-rw-------' }
]

const LOG_NAME = '78759843-80ef-4a9d-95f7-acceec1034f7.txt'
const LOG_LINES = [
  '#RFM-LOG v1 | 78759843-80ef-4a9d-95f7-acceec1034f7 | 2026-11-29 19:19:11 | host=203.0.113.10 |',
  'USERNAME=root | SESSION=ssh-1',
  '19:19:11 CONNECT 203.0.113.10:22 ok',
  '19:19:12 LIST /',
  '19:19:20 LIST /root',
  '19:20:02 DOWNLOAD /root/kernel.bin',
  '19:21:44 UPLOAD /root/a.txt',
  '19:22:10 MKDIR /root/logs',
  '19:23:31 RENAME /root/b.txt -> /root/b.txt.bak',
  '19:25:02 DELETE /root/c.sh',
  '19:26:40 PERL_RUN /root/e.pl port=9527',
  '19:27:05 DISCONNECT'
]

const logs = [
  {
    name: LOG_NAME,
    path: '/var/log/remote-file-manager/78759843-80ef-4a9d-95f7-acceec1034f7.txt',
    uuid: '78759843-80ef-4a9d-95f7-acceec1034f7',
    startedAt: '2026-11-29 19:19:11',
    user: 'root',
    host: '203.0.113.10',
    lines: LOG_LINES.length,
    size: 9342
  },
  {
    name: '2c9c1d55-6ba4-4f47-8f1e-8b5e1b1f90ab.txt',
    path: '/var/log/remote-file-manager/2c9c1d55-6ba4-4f47-8f1e-8b5e1b1f90ab.txt',
    uuid: '2c9c1d55-6ba4-4f47-8f1e-8b5e1b1f90ab',
    startedAt: '2026-11-29 18:02:47',
    user: 'root',
    host: '203.0.113.10',
    lines: 4,
    size: 512
  }
]

const ok = (data: unknown) => Promise.resolve({ ok: true, data })

/**
 * 造一条 Perl 进程记录（字段与主进程 listPerl 对齐：九列要用的都在）。
 * 显式列出来而不是随便给几个字段，是为了在字段改名时能立刻发现漏改。
 */
/** 一份最小但合法的 PDF，用来验证预览链路（真内核能渲染出 "PDF PREVIEW OK"） */
const MIN_PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA4NiA+PgpzdHJlYW0KQlQgL0YxIDM2IFRmIDYwIDcwMCBUZCAoUERGIFBSRVZJRVcgT0spIFRqIEVUCkJUIC9GMSAxOCBUZiA2MCA2NTAgVGQgKGxpbmUgdHdvKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM3NiAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQ0NgolJUVPRgo='

function proc(o: {
  pid: number
  ppid: number
  file: string
  ports: string
  uptime?: string
}): Record<string, unknown> {
  const dir = o.file.includes('lottery') ? '/root/lottery' : o.file.includes('expend') ? '/root/expend' : '/root/chat'
  return {
    pid: o.pid,
    ppid: o.ppid,
    file: o.file,
    path: `${dir}/${o.file}`,
    proc: o.file,
    cmd: `perl ${o.file}`,
    ports: o.ports,
    proto: 'TCP',
    addr: '0.0.0.0',
    user: 'root',
    daemon: true,
    uptime: o.uptime ?? '66天 11小时',
    tty: '?'
  }
}

const impl: Record<string, (...a: unknown[]) => unknown> = {
  list: (sid: unknown, dir: unknown) => {
    // 可变目录内容：window.__dirs 存着「路径 → 条目」，
    // 验收脚本改它就能模拟服务器上目录内容变了（比如右边新建了文件夹）。
    const w = window as unknown as {
      __dirs?: Record<string, unknown[]>
      __listCalls?: string[]
    }
    const d = String(dir ?? '/')
    w.__listCalls = (w.__listCalls ?? []).concat(d)
    // 必须返回副本：真实 IPC 每次拿到的都是新对象，
    // 直接返回同一引用的话 Vue 认为数据没变，列表不会重渲染。
    if (w.__dirs && w.__dirs[d]) return ok(w.__dirs[d].slice())
    return ok(entries)
  },  /** 新建文件夹：往可变目录里塞一项 */
  mkdir: (sid: unknown, path: unknown) => {
    const w = window as unknown as { __dirs?: Record<string, unknown[]> }
    const full = String(path ?? '')
    const i = full.lastIndexOf('/')
    const parent = i <= 0 ? '/' : full.slice(0, i)
    const name = full.slice(i + 1)
    if (w.__dirs) {
      const arr = w.__dirs[parent] ?? (w.__dirs[parent] = [])
      arr.push({
        name,
        type: 'd',
        size: 0,
        modifyTime: Date.now(),
        modifyText: '2026-11-30 00:00',
        isDir: true,
        rights: 'drwxr-xr-x'
      })
    }
    return ok(null)
  },
  appVersion: () => ok({ version: '0.2.3', electron: '45.5.0' }),
  logList: () =>
    ok({
      files: logs,
      dir: '/var/log/remote-file-manager',
      degraded: false,
      current: LOG_NAME,
      error: ''
    }),
  logRead: () =>
    ok({ content: LOG_LINES.join('\n') + '\n', size: logs[0].size, truncated: false }),
  perlList: () =>
    ok([
      proc({ pid: 252253, ppid: 1, file: 'lottery.pl', ports: '10068' }),
      proc({ pid: 252254, ppid: 252253, file: 'lottery.pl', ports: '10068' }),
      proc({ pid: 2568511, ppid: 1, file: 'expend4_client.pl', ports: '9098' }),
      proc({ pid: 2593052, ppid: 1, file: 'expend4_client.pl', ports: '9098' }),
      proc({ pid: 3066831, ppid: 1, file: 'chat_server.pl', ports: '9009', uptime: '8分 23秒' })
    ]),
  /* ---------- 取消传输 ---------- */
  cancelTransfer: (sid: unknown, taskId: unknown) => {
    const w = window as unknown as { __cancels?: unknown[] }
    w.__cancels = (w.__cancels ?? []).concat([{ sid, taskId: String(taskId) }])
    return ok({ cancelled: true, wasQueued: false })
  },
  /* ---------- 删除 / 移动 / 复制（批量操作用例要能数出调了几次） ---------- */
  remove: (sid: unknown, p: unknown, isDir: unknown) => {
    const w = window as unknown as { __removes?: unknown[] }
    w.__removes = (w.__removes ?? []).concat([{ sid, path: String(p), isDir }])
    return ok(null)
  },
  moveEntry: (sid: unknown, from: unknown, destDir: unknown) => {
    const w = window as unknown as { __moves?: unknown[] }
    w.__moves = (w.__moves ?? []).concat([{ sid, from: String(from), destDir: String(destDir) }])
    return ok(String(destDir))
  },
  copyEntry: (sid: unknown, from: unknown, destDir: unknown) => {
    const w = window as unknown as { __copies?: unknown[] }
    w.__copies = (w.__copies ?? []).concat([{ sid, from: String(from), destDir: String(destDir) }])
    return ok(String(destDir))
  },
  /* ---------- PDF 预览窗口 ---------- */
  openPdfWindow: (sid: unknown, p: unknown, name: unknown) => {
    const w = window as unknown as {
      __previews?: Record<string, { tooLarge?: boolean; size?: number }>
      __previewOpens?: unknown[]
    }
    w.__previewOpens = (w.__previewOpens ?? []).concat([{ sid, path: String(p), name: String(name) }])
    const f = (w.__previews ?? {})[String(p)]
    if (f?.tooLarge) {
      return ok({ tooLarge: true, size: f.size ?? 31 * 1024 * 1024, limit: 20 * 1024 * 1024 })
    }
    return ok({ tooLarge: false, size: f?.size ?? 629, limit: 20 * 1024 * 1024 })
  },
  /* ---------- 预览：读取原始字节 ---------- */
  readBinary: (sid: unknown, p: unknown) => {
    const w = window as unknown as {
      __binaries?: Record<string, { b64?: string; tooLarge?: boolean; size?: number }>
      __binaryReads?: string[]
    }
    const path = String(p ?? '')
    w.__binaryReads = (w.__binaryReads ?? []).concat(path)
    const f = (w.__binaries ?? {})[path]
    if (f?.tooLarge) {
      return ok({ tooLarge: true, size: f.size ?? 30 * 1024 * 1024, limit: 20 * 1024 * 1024, data: null })
    }
    const b64 = f?.b64 ?? MIN_PDF_B64
    const bin = atob(b64)
    const arr = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i)
    return ok({ tooLarge: false, size: arr.length, limit: 20 * 1024 * 1024, data: arr })
  },
  /* ---------- 在线编辑：打开（判断文本 + 编码）、保存 ---------- */
  openText: (sid: unknown, p: unknown) => {
    const w = window as unknown as {
      __texts?: Record<string, { content: string; encoding?: string; eol?: string; binary?: boolean }>
      __openTexts?: string[]
    }
    const path = String(p ?? '')
    w.__openTexts = (w.__openTexts ?? []).concat(path)
    const f = (w.__texts ?? {})[path]
    if (!f) return ok({ text: true, size: 12, encoding: 'utf-8', eol: 'lf', content: 'default\n' })
    if (f.binary) {
      return ok({ text: false, reason: '文件内容不是文本（按二进制处理）', size: 99, encoding: 'utf-8', eol: 'lf', content: '' })
    }
    return ok({
      text: true,
      size: f.content.length,
      encoding: f.encoding ?? 'utf-8',
      eol: f.eol ?? 'lf',
      content: f.content
    })
  },
  writeText: (sid: unknown, p: unknown, content: unknown, meta: unknown) => {
    const w = window as unknown as { __writes?: unknown[] }
    w.__writes = (w.__writes ?? []).concat([{ sid, path: String(p), content: String(content), meta }])
    return ok(null)
  },
  /* ---------- 关闭进程（传输层） ---------- */
  netKill: (sid: unknown, pid: unknown) => {
    const w = window as unknown as { __netKills?: unknown[] }
    w.__netKills = (w.__netKills ?? []).concat([{ sid, pid }])
    return ok({
      ok: true,
      killed: [Number(pid)],
      children: [],
      survivors: [],
      record: {
        id: 'r1',
        at: Date.now(),
        pid: Number(pid),
        sockets: [{ port: 9098, proto: 'TCP', addr: '0.0.0.0' }],
        file: '/root/expend/expend4_client.pl',
        cmd: 'expend4_client.pl',
        cwd: '/root/expend',
        runCommand: "cd '/root/expend' && { nohup 'expend4_client.pl' > '/tmp/rfm-restart-r1.log' 2>&1 < /dev/null & echo \"__PID__:$!\"; }",
        relaunchable: true
      }
    })
  },
  /* ---------- 已关闭运行的进程 ---------- */
  closedList: () => {
    const w = window as unknown as {
      __closed?: unknown[]
      __closedRecovered?: unknown[]
    }
    // recovered 只返回一次：与主进程一致（报完就把这些记录删掉了）
    const recovered = w.__closedRecovered ?? []
    w.__closedRecovered = []
    return ok({ records: w.__closed ?? [], recovered })
  },
  closedRun: (sid: unknown, id: unknown) => {
    const w = window as unknown as { __closed?: { id: string }[]; __closedRuns?: unknown[] }
    w.__closedRuns = (w.__closedRuns ?? []).concat([{ sid, id }])
    // 与真实行为一致：起来之后记录被删掉
    w.__closed = (w.__closed ?? []).filter((r) => r.id !== String(id))
    return ok({ pid: 4001234, alive: true, output: '' })
  },
  closedRemove: (sid: unknown, id: unknown) => {
    const w = window as unknown as { __closed?: { id: string }[] }
    const before = (w.__closed ?? []).length
    w.__closed = (w.__closed ?? []).filter((r) => r.id !== String(id))
    return ok({ removed: before !== (w.__closed ?? []).length })
  },
  closedClear: () => {
    const w = window as unknown as { __closed?: unknown[] }
    const n = (w.__closed ?? []).length
    w.__closed = []
    return ok({ removed: n })
  },
  netList: () =>
    ok({
      source: 'ss -tlnp + ss -ulnp',
      restricted: false,
      // 刻意造出三种容易出错的情形：同端口 TCP+UDP 并存（53）、同 socket 双进程（10068）、IPv6 的 UDP（546）
      rows: [
        { port: 22, addr: '0.0.0.0', proto: 'TCP', pid: 901, ppid: 1, proc: 'sshd', file: '/usr/sbin/sshd', user: 'root', uptime: '400天', daemon: true, cmd: 'sshd -D' },
        { port: 53, addr: '0.0.0.0', proto: 'TCP', pid: 1201, ppid: 1, proc: 'dnsmasq', file: '/usr/sbin/dnsmasq', user: 'nobody', uptime: '12天', daemon: true, cmd: 'dnsmasq -k' },
        { port: 53, addr: '0.0.0.0', proto: 'UDP', pid: 1201, ppid: 1, proc: 'dnsmasq', file: '/usr/sbin/dnsmasq', user: 'nobody', uptime: '12天', daemon: true, cmd: 'dnsmasq -k' },
        { port: 68, addr: '0.0.0.0', proto: 'UDP', pid: 702, ppid: 1, proc: 'dhclient', file: '/sbin/dhclient', user: 'root', uptime: '31天', daemon: true, cmd: 'dhclient -4 eth0' },
        { port: 546, addr: '[::]', proto: 'UDP6', pid: 703, ppid: 1, proc: 'dhclient', file: '/sbin/dhclient', user: 'root', uptime: '31天', daemon: true, cmd: 'dhclient -6 eth0' },
        { port: 9098, addr: '0.0.0.0', proto: 'TCP', pid: 2568511, ppid: 1, proc: 'expend4_client.pl', file: '/root/expend/expend4_client.pl', user: 'root', uptime: '66天', daemon: true, cmd: 'expend4_client.pl' },
        { port: 10068, addr: '0.0.0.0', proto: 'TCP', pid: 252253, ppid: 1, proc: 'lottery.pl', file: '/root/lottery/lottery.pl', user: 'root', uptime: '354天', daemon: true, cmd: 'lottery.pl' },
        { port: 10068, addr: '0.0.0.0', proto: 'TCP', pid: 252254, ppid: 252253, proc: 'lottery.pl', file: '/root/lottery/lottery.pl', user: 'root', uptime: '354天', daemon: true, cmd: 'lottery.pl' }
      ]
    }),
  pathForFile: () => '/tmp/x',
  /* ---------- 服务器状态（内存 / CPU / 存储） ---------- */
  sysStatus: (sid: unknown) => {
    const w = window as unknown as { __sysCalls?: unknown[] }
    w.__sysCalls = (w.__sysCalls ?? []).concat([sid])
    // 数值贴近一台 4GB / 40GB 的云主机，方便肉眼确认百分比与 MB 是否对得上
    return ok({
      memTotalMB: 3866,
      memUsedMB: 2130,
      cpuPercent: 23.7,
      diskTotalMB: 40960,
      diskUsedMB: 24780,
      diskMount: '/',
      at: Date.now()
    })
  },
  clipboardFiles: () => ok(((window as unknown as { __clipFiles?: string[] }).__clipFiles ?? [])),
  /* ---------- 剪贴板文本（终端右键复制/粘贴用） ---------- */
  clipboardText: () => ok((window as unknown as { __clipText?: string }).__clipText ?? ''),
  clipboardWriteText: (text: string) => {
    const w = window as unknown as { __clipText?: string }
    w.__clipText = String(text ?? '')
    return ok(null)
  },
  upload: (sid: unknown, paths: unknown, dir: unknown) => {
    const w = window as unknown as { __uploads?: unknown[] }
    w.__uploads = (w.__uploads ?? []).concat([{ sid, paths, dir }])
    return ok(null)
  },
  /* ---------- 连接弹窗（双击直连验收用） ---------- */
  listConnections: () =>
    ok(
      (window as unknown as { __conns?: unknown[] }).__conns ?? [
        { id: 'c1', label: '测试', host: '203.0.113.10', port: 22, username: 'root' },
        { id: 'c2', label: '没存密码', host: '203.0.113.20', port: 2222, username: 'admin' }
      ]
    ),
  getPassword: (id: unknown) => ok(id === 'c2' ? '' : 'test-only-password'),
  connect: (sid: unknown, opts: unknown) => {
    const w = window as unknown as { __connects?: unknown[] }
    w.__connects = (w.__connects ?? []).concat([{ sid, ...(opts as object) }])
    const label = (opts as { label?: string } | undefined)?.label ?? '模拟服务器'
    // window.__connectHang 为真时，模拟「连不上」：
    // connect 一直挂着不返回，直到渲染层发来撤销指令。
    const w2 = window as unknown as { __connectHang?: boolean; __connectWaiters?: { reject: (e: unknown) => void }[] }
    if (w2.__connectHang) {
      return new Promise((resolve) => {
        w2.__connectWaiters = w2.__connectWaiters ?? []
        w2.__connectWaiters.push({ resolve })
      })
    }
    return ok({ label })
  },
  /** 撤销正在进行的连接：让挂起的 connect 返回一个失败结果 */
  cancelConnect: (sid: unknown, reason: unknown) => {
    const w = window as unknown as {
      __cancels?: { sid: unknown; reason: unknown }[]
      __connectWaiters?: { resolve: (v: unknown) => void }[]
    }
    w.__cancels = (w.__cancels ?? []).concat([{ sid, reason }])
    const waiters = w.__connectWaiters ?? []
    w.__connectWaiters = []
    for (const it of waiters) {
      // 和真实 IPC 一致：返回失败信封，不是抛异常
      it.resolve({ ok: false, error: String(reason ?? '') })
    }
    return ok(null)
  },
  /** 连接策略：倒计时秒数与提示文案 */
  connectPolicy: () => {
    // window.__timeoutSec 可覆盖倒计时秒数：验收脚本不用真等 30 秒
    const w = window as unknown as { __timeoutSec?: number }
    const sec = typeof w.__timeoutSec === 'number' ? w.__timeoutSec : 30
    return ok({
      timeoutSec: sec,
      timeoutMsg: `连接超时：${sec} 秒内没有连上服务器，本次连接已撤销`,
      cancelMsg: '已取消本次连接'
    })
  },
  saveConnection: (conn: unknown) => {
    const w = window as unknown as { __saved?: unknown[] }
    w.__saved = (w.__saved ?? []).concat([conn])
    return ok('c1')
  },
  onTransfer: (cb: (p: unknown) => void) => on('transfer:progress', (p) => cb(p)),
  onLogReady: () => () => {},
  /* ---------- 交互式终端 ---------- */
  termOpen: (sid: unknown, termId: unknown, size: unknown) => {
    const w = window as unknown as { __terms?: unknown[]; __termIds?: string[] }
    w.__terms = (w.__terms ?? []).concat([{ sid, termId, size }])
    w.__termIds = (w.__termIds ?? []).concat([String(termId)])
    // 模拟服务端发一段欢迎语
    setTimeout(() => {
      emitTermData(String(sid), String(termId), '欢迎使用远程文件管家终端\r\n$ ')
    }, 30)
    return ok({ reused: false })
  },
  termWrite: (sid: unknown, termId: unknown, data: unknown) => {
    const w = window as unknown as { __termWrites?: unknown[] }
    w.__termWrites = (w.__termWrites ?? []).concat([{ sid, termId, data }])
    return ok(null)
  },
  termResize: () => ok(null),
  termClose: (sid: unknown, termId: unknown) => {
    const w = window as unknown as { __termCloses?: unknown[]; __termIds?: string[] }
    w.__termCloses = (w.__termCloses ?? []).concat([{ sid, termId }])
    // 关掉之后这个 id 就不再「活着」，退出模拟要挑一个还活着的
    w.__termIds = (w.__termIds ?? []).filter((x) => x !== String(termId))
    return ok(null)
  },
  onTermData: (cb: (p: { sid: string; termId: string; data: string }) => void) =>
    on('term:data', (p) => cb(p as { sid: string; termId: string; data: string })),
  onTermExit: (
    cb: (p: { sid: string; termId: string; code: number | null; reason: string }) => void
  ) =>
    on('term:exit', (p) =>
      cb(p as { sid: string; termId: string; code: number | null; reason: string })
    ),
  onTermError: () => () => {}
}

/**
 * 本地事件总线。
 *
 * 不能从 'electron' 导入 ipcRenderer：harness 的页面跑在浏览器环境里，
 * 打包器会把整个 electron 包（含 install.js）打进页面，
 * 它在浏览器里执行时会去读 __dirname 下的 path.txt，直接抛
 * 「i.join is not a function」，页面整个挂掉。
 */
const bus = new Map<string, Set<(payload: unknown) => void>>()

function on(channel: string, cb: (payload: unknown) => void): () => void {
  let set = bus.get(channel)
  if (!set) {
    set = new Set()
    bus.set(channel, set)
  }
  set.add(cb)
  return () => {
    set?.delete(cb)
  }
}

function emit(channel: string, payload: unknown): void {
  for (const cb of bus.get(channel) ?? []) cb(payload)
}

/** 模拟主进程往终端推数据 */
function emitTermData(sid: string, termId: string, data: string): void {
  emit('term:data', { sid, termId, data })
}

/**
 * 模拟服务端 shell 退出（用户敲 exit / quit）。
 * 用例通过 window.api.__emitTermExit() 触发，验证列表项同步删除。
 */
;(window as unknown as { api: unknown }).api = undefined

const apiProxy = new Proxy(impl, {
  get(target, key: string) {
    if (key in target) return target[key]
    return () => ok(null)
  }
})

;(window as unknown as { api: unknown }).api = apiProxy

/** 测试钩子：让用例能模拟服务端 shell 退出 */
;(apiProxy as unknown as { __emitTermExit: () => void }).__emitTermExit = (): void => {
  const w = window as unknown as { __termIds?: string[]; __terms?: { sid: unknown; termId: unknown }[] }
  const ids = w.__termIds ?? []
  const last = ids[ids.length - 1]
  if (!last) return
  // sid 必须用真实会话 id：渲染层按 sid 过滤事件，
  // 写死 'harness' 的话事件会被当成别的会话而丢弃
  const rec = (w.__terms ?? []).find((t) => String(t.termId) === last)
  const sid = rec ? String(rec.sid) : 'harness'
  emit('term:exit', { sid, termId: last, code: 0, reason: 'shell' })
}

/**
 * 模拟主进程推一条传输进度（用例用来造「进行中 / 排队 / 已取消」各种行）。
 */
;(apiProxy as unknown as { __emitTransfer: (p: unknown) => void }).__emitTransfer = (
  p: unknown
): void => {
  emit('transfer:progress', p)
}

