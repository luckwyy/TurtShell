import { ref, type InjectionKey, type Ref } from 'vue'

/**
 * 左侧目录树与右侧文件列表的同步机制。
 *
 * 两者看的是同一份服务器目录，但各自维护着一份数据：
 * 右侧增删改之后如果不通知左侧，左边就一直显示旧内容——
 * 明明两边指着同一个目录，看到的文件夹却对不上。
 *
 * 这里给每个目录维护一个版本号：右侧改动某个目录就把它 +1，
 * 左侧那个目录的树节点 watch 自己版本号，变了就重新拉一次该目录。
 *
 * 粒度是「目录」而不是「整棵树」：改动 `/a/b` 只影响 `/a/b` 这一层，
 * 不会惊动 `/a` 和 `/` —— 否则深树上任何一次改动都会把整棵树重拉一遍。
 */
export interface DirSync {
  /** 取某目录的版本号（ref，节点直接 watch 它） */
  version: (path: string) => Ref<number>
  /** 某目录内容变了：版本号 +1，通知左侧树重画这一层 */
  bump: (path: string) => void
}

export const DirSyncKey: InjectionKey<DirSync> = Symbol('rme-dir-sync')

/**
 * 建一份同步表。
 *
 * 每个会话一份：两台服务器的目录树互不干扰，
 * 在 A 上建文件夹不该让 B 的树跟着重画。
 */
export function createDirSync(): DirSync {
  const versions = new Map<string, Ref<number>>()
  const refOf = (path: string): Ref<number> => {
    let v = versions.get(path)
    if (!v) {
      v = ref(0)
      versions.set(path, v)
    }
    return v
  }
  return {
    version: refOf,
    bump(path: string): void {
      refOf(path).value += 1
    }
  }
}
