/**
 * 解析钩子：给无扩展名的相对 import 补上 .ts。
 *
 * src/main/sftp.ts 里 import '../shared/connect' 是打包器的写法，
 * Node 的 ESM 解析器要求带扩展名，这里做个兜底。
 */
export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
    try {
      return await nextResolve(specifier + '.ts', context)
    } catch {
      /* 落回默认行为 */
    }
  }
  return nextResolve(specifier, context)
}
