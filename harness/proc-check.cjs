/**
 * 实测：①killPerl 是否连 fork 子进程一起结束、端口是否释放
 *      ②listTcp 是否给出「运行文件」绝对路径
 * 用完即删临时脚本与连接文件。
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { RemoteShell, killPerl, listPerl, listPorts } = require('../harness-dist/bridge.cjs')

const connFile = path.join(os.tmpdir(), '.sm_test_conn.json')
const conn = JSON.parse(fs.readFileSync(connFile, 'utf8'))
const shell = new RemoteShell(conn)

const PORT = 9753
const SCRIPT = '/tmp/sm_tree_test.pl'
const PERL = `use IO::Socket::INET;
$SIG{CHLD} = 'IGNORE';
my $s = IO::Socket::INET->new(LocalAddr => '0.0.0.0', LocalPort => ${PORT}, Listen => 5, ReuseAddr => 1)
  or die "listen failed: $!\\n";
# 子进程故意忽略 TERM：父进程被 TERM 杀掉后它们会被 init 收养（ppid 变 1），
# 用来验证「已知集合」策略不会漏掉这些孤儿
for (1 .. 2) {
  my $pid = fork();
  if ($pid == 0) { $SIG{TERM} = 'IGNORE'; sleep 300; exit 0 }
}
sleep 300;
`
const sh = (cmd, t = 20000) => shell.exec(cmd, t)

const step = (name, data) => console.log(`\n=== ${name} ===\n` + (typeof data === 'string' ? data : JSON.stringify(data, null, 1)))

;(async () => {
  try {
    // 0. 清理可能残留
    await sh('pkill -f sm_tree_test.pl 2>/dev/null; rm -f /tmp/sm_tree_test.log; echo ok')

    // 1. 写入并启动测试脚本（父进程监听 9753，fork 出 2 个子进程）
    await sh(`cat > ${SCRIPT} <<'PLEOF'\n${PERL}PLEOF\necho written`)
    const start = await sh(
      `cd /tmp && { nohup perl ${SCRIPT} > /tmp/sm_tree_test.log 2>&1 < /dev/null & echo "__PID__:$!"; }`,
      20000
    )
    const pid = Number((start.stdout.split('__PID__:')[1] || '0').trim())
    step('启动', { pid, out: start.stdout.trim() })
    if (!pid) throw new Error('没拿到 pid：' + start.stdout + start.stderr)

    await new Promise((r) => setTimeout(r, 1500))

    // 2. 看 ps 里的父子关系
    const ps = await sh(`ps -eo pid=,ppid=,args= | grep sm_tree_test | grep -v grep`)
    step('ps 中的进程树', ps.stdout.trim() || '(空)')

    // 3. 端口 + 运行文件
    const tcp = await listPorts(shell)
    const mine = tcp.rows.filter((r) => r.port === PORT)
    step('listPorts 中该端口', mine)

    const perl = await listPerl(shell)
    const tree = perl.filter((p) => p.file.includes('sm_tree_test'))
    step(
      'listPerl 中该脚本',
      tree.map((p) => ({ pid: p.pid, ppid: p.ppid, file: p.file, ports: p.ports }))
    )

    // 4. 结束父进程——应连带 2 个子进程
    const kill = await killPerl(shell, pid)
    step('killPerl 结果', kill)

    await new Promise((r) => setTimeout(r, 600))
    const after = await sh(`ps -eo pid=,args= | grep sm_tree_test | grep -v grep; echo "---"; ss -tln 2>/dev/null | grep ':${PORT}\\s'`)
    step('结束后检查（应为空）', after.stdout.trim() || '(空)')

    // 5. 场景二：子进程被 init 收养后仍要清掉
    await sh(`pkill -f sm_tree_test.pl 2>/dev/null; echo ok`)
    console.log('\nDONE')
  } catch (e) {
    console.log('TEST_ERROR ' + (e && e.message))
  } finally {
    await sh('pkill -f sm_tree_test.pl 2>/dev/null; rm -f /tmp/sm_tree_test.pl /tmp/sm_tree_test.log; echo cleaned').catch(() => null)
    try {
      fs.unlinkSync(connFile)
    } catch {
      /* ignore */
    }
    process.exit(0)
  }
})()
