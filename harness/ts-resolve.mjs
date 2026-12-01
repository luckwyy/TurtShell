/**
 * 让 node --experimental-strip-types 能直接跑 src/main/sftp.ts。
 *
 * 那一行 import 写的是 '../shared/connect'（不带扩展名）——
 * 这是打包器（vite/rollup）的写法，Node 的 ESM 解析器不认。
 * 这里用一个解析钩子给它补上 .ts。
 *
 * 用法：node --experimental-strip-types --import ./harness/ts-resolve.mjs harness/sftp-timeout-check.mts
 */
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'

register('./ts-resolve-hooks.mjs', pathToFileURL('./harness/'))
