/**
 * 进程动作单元验证（0.6.0）
 *
 * 「一键重新运行」能不能成立，全看关闭前那一下抓得对不对：
 *   - argv 必须精确（带空格的路径不能被切开）
 *   - cwd 必须拿到（脚本里的相对路径都相对它）
 *   - 重建出来的命令必须能原样执行
 * 这些都在 procs.ts 里，用一个假 shell 喂固定输出来测，不连真服务器。
 */
import { captureLaunch, buildRunCommand, isProtectedProc, canRelaunch } from '../src/main/procs.ts'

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

/**
 * 假 shell：只认 captureLaunch 会发的那两条命令，按真实格式返回。
 * 注意 cmdline 用 \n 分隔 —— 这正是「参数里有空格也不会被切开」的关键。
 */
function fakeShell(
  cmdline: string[],
  cwd: string,
  exe: string,
  socketLine: string | null,
  localExists = true
): unknown {
  return {
    async exec(cmd: string): Promise<{ stdout: string; stderr: string; code: number }> {
      // 「cwd 下有没有这个可执行文件」的探测
      if (cmd.startsWith('[ -x ')) {
        return { stdout: localExists ? 'RFM_LOCAL\n' : '', stderr: '', code: 0 }
      }
      if (cmd.includes('cmdline')) {
        return { stdout: cmdline.join('\n') + "\n__RFM_END__\nCWD:" + cwd + '\nEXE:' + exe + '\n', stderr: '', code: 0 }
      }
      if (cmd.includes('ss -tlnp')) {
        return { stdout: socketLine ? socketLine + '\n' : '', stderr: '', code: 0 }
      }
      return { stdout: '', stderr: '', code: 0 }
    }
  }
}

const main = async (): Promise<void> => {
  /* ---------- 1. 抓取：参数里的空格必须保住 ---------- */
  const info = await captureLaunch(
    fakeShell(
      ['/usr/bin/perl', '/opt/my app/server.pl', 'daemon', '-l', 'http://*:9527'],
      '/opt/my app',
      '/usr/bin/perl',
      'LISTEN 0 128 0.0.0.0:9527 0.0.0.0:* users:(("perl",pid=4242,fd=4))'
    ) as never,
    4242
  )
  check('argv 个数正确', info.argv.length === 5, info.argv)
  check('带空格的路径没被切开', info.argv[1] === '/opt/my app/server.pl', info.argv[1])
  check('cwd 抓到了', info.cwd === '/opt/my app', info.cwd)
  check('运行文件是脚本而不是解释器', info.file === '/opt/my app/server.pl', info.file)
  check('监听 socket 抓到了', info.sockets.length === 1 && info.sockets[0].port === 9527, info.sockets)

  /* ---------- 2. 重建命令 ---------- */
  const cmd = buildRunCommand(info, '/tmp/rfm-restart-x.log')
  check('命令以 cd 到工作目录开头', cmd.startsWith("cd '/opt/my app' && "), cmd.slice(0, 40))
  check('带空格的路径被单引号包住', cmd.includes("'/opt/my app/server.pl'"), cmd)
  check('端口参数原样保留', cmd.includes("'http://*:9527'"), cmd)
  check('用 nohup 脱离会话并回显 pid', cmd.includes('nohup') && cmd.includes('__PID__:$!'), cmd)

  /* ---------- 3. 单引号要转义（路径里有 ' 时不至于把命令拼坏） ---------- */
  const tricky = await captureLaunch(
    fakeShell(["/opt/it's/run.sh"], "/opt/it's", '/bin/sh', null) as never,
    7
  )
  const trickyCmd = buildRunCommand(tricky, '/tmp/x.log')
  check(
    "路径里的单引号被正确转义",
    trickyCmd.includes(`'/opt/it'\\''s/run.sh'`),
    trickyCmd.slice(0, 80)
  )

  /* ---------- 4. 读不到 cmdline 时退回 exe ---------- */
  const fallback = await captureLaunch(
    fakeShell([], '/srv', '/usr/local/bin/app', null) as never,
    99
  )
  check('没有 argv 时用 exe 兜底', fallback.argv.length === 1 && fallback.argv[0] === '/usr/local/bin/app', fallback.argv)
  check('兜底记录仍然可以重跑', canRelaunch(fallback) === true)
  check(
    '运行文件退回 exe',
    fallback.file === '/usr/local/bin/app',
    fallback.file
  )

  /* ---------- 5. sshd 保护 ---------- */
  check('sshd 受保护', isProtectedProc('sshd', 901) === true)
  check('sshd-session 受保护', isProtectedProc('sshd-session', 902) === true)
  check('systemd-ssh 受保护', isProtectedProc('systemd-ssh', 903) === true)
  check('dropbear 受保护', isProtectedProc('dropbear', 904) === true)
  check('pid 1 受保护', isProtectedProc('systemd', 1) === true)
  check('普通进程不受保护', isProtectedProc('nginx', 1200) === false)
  check('只是包含 sshd 的自定义程序放行', isProtectedProc('mysshd', 1201) === false)
  check('sshd 改写过 argv[0] 的形态也受保护', isProtectedProc('sshd: root@pts/0', 905) === true)

  /* ---------- 6. 解释器 + 相对脚本：按 cwd 补全 ---------- */
  const rel = await captureLaunch(
    fakeShell(['perl', 'lottery.pl', '8080'], '/root/lottery', '/usr/bin/perl', null) as never,
    555
  )
  check('相对脚本被补成绝对路径', rel.file === '/root/lottery/lottery.pl', rel.file)

  /* ---------- 7. Perl 改写过的 argv[0] 要补回 ./ 才能重跑 ---------- */
  const rewritten = await captureLaunch(
    fakeShell(['lottery.pl', '8080'], '/root/lottery', '/usr/bin/perl', null, true) as never,
    556
  )
  check(
    'argv[0] 丢了 ./ 时补回来',
    rewritten.argv[0] === './lottery.pl',
    rewritten.argv
  )
  check(
    '重建的命令里也带 ./（否则重跑会 command not found）',
    buildRunCommand(rewritten, '/tmp/x.log').includes("'./lottery.pl'"),
    buildRunCommand(rewritten, '/tmp/x.log')
  )

  // 文件其实不在 cwd 里（在 PATH 里）时不要乱加 ./
  const inPath = await captureLaunch(
    fakeShell(['mytool', '--serve'], '/srv', '/usr/bin/mytool', null, false) as never,
    557
  )
  check(
    'cwd 下没有该文件时不加 ./（避免破坏走 PATH 的命令）',
    inPath.argv[0] === 'mytool',
    inPath.argv
  )

  console.log('==== ' + pass + '/' + all + ' 通过')
  process.exit(pass === all ? 0 : 1)
}

void main()
