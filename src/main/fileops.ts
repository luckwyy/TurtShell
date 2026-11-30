import { SftpService, joinRemote } from './sftp'
import type { RemoteShell } from './remote-exec'
import { posixBasename, posixDirname, posixNorm, q } from './util'

/** 复制/移动时服务端 cp 的超时（大目录可能很久） */
const CP_TIMEOUT = 10 * 60 * 1000

/**
 * 校验并算出目标路径。
 * 这里把常见的坑提前拦掉，避免执行完才发现「什么也没变」或「把目录塞进了自己里面」。
 */
async function planTarget(
  svc: SftpService,
  from: string,
  destDir: string
): Promise<{ src: string; dir: string; target: string; isDir: boolean }> {
  const src = posixNorm(from)
  const dir = posixNorm(destDir)
  if (src === '/' || src === '') throw new Error('不能对根目录执行该操作')

  const name = posixBasename(src)
  if (!name) throw new Error('源路径无效')
  if (posixDirname(src) === dir) throw new Error('目标目录就是当前所在目录，无需操作')

  const isDir = await svc.isDirectory(src)
  if (isDir && (dir === src || dir.startsWith(src + '/'))) {
    throw new Error('不能把文件夹移动或复制到它自己的子目录里')
  }

  const target = joinRemote(dir, name)
  if (await svc.exists(target)) {
    throw new Error(`目标目录里已存在同名「${name}」，请先在目标位置改名或删除后再试`)
  }
  return { src, dir, target, isDir }
}

/**
 * 复制。优先用服务端 `cp -a`（一条命令搞定，速度与本地复制相同），
 * 服务器没有 shell 或 cp 不可用时退回 SFTP 逐文件复制。
 */
async function copyTree(
  svc: SftpService,
  shell: RemoteShell | null,
  from: string,
  to: string
): Promise<void> {
  if (shell) {
    const r = await shell
      .exec(`cp -a ${q(from)} ${q(to)}`, CP_TIMEOUT)
      .catch(() => null)
    if (r && r.code === 0) return
    if (r && r.stderr.trim() && !/not found|No such file or directory/i.test(r.stderr)) {
      throw new Error(`服务端复制失败：${r.stderr.trim().split('\n')[0]}`)
    }
  }
  await svc.copyDeep(from, to)
}

/** 复制到指定目录，返回最终路径 */
export async function copyEntry(
  svc: SftpService,
  shell: RemoteShell | null,
  from: string,
  destDir: string
): Promise<string> {
  const { src, target } = await planTarget(svc, from, destDir)
  await copyTree(svc, shell, src, target)
  return target
}

/**
 * 移动到指定目录。
 * 同分区用 SFTP rename（瞬间完成、不搬数据）；跨分区 rename 会失败，
 * 此时退化成「复制 + 删除源」，语义与本地资源管理器的移动一致。
 */
export async function moveEntry(
  svc: SftpService,
  shell: RemoteShell | null,
  from: string,
  destDir: string
): Promise<string> {
  const { src, target, isDir } = await planTarget(svc, from, destDir)
  try {
    await svc.rename(src, target)
    return target
  } catch {
    // rename 跨文件系统会返回 FAILURE；也可能是权限问题，那样复制同样会失败并抛出
    await copyTree(svc, shell, src, target)
    await svc.remove(src, isDir)
    return target
  }
}
