/**
 * 仅用于本地实测的桥接入口：把主进程模块打包成 node 可直接 require 的 cjs。
 * 不参与应用构建。
 */
export { RemoteShell } from '../src/main/remote-exec'
export { killPerl, listPerl } from '../src/main/perl'
export { listPorts } from '../src/main/net'
