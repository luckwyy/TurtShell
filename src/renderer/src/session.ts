import { ref, watch, type InjectionKey, type Ref } from 'vue'

/**
 * 当前文件区所属会话的 id。
 *
 * 多标签并存后，FilePane 内部会同时存在 N 套实例（靠 v-show 各留一份，隐藏的只是不显示），
 * 每一套都必须知道自己在跟哪台服务器说话。逐层传 props 会污染
 * TreeNode / DirPicker 这些深层组件，所以用 provide/inject：
 * FilePane 提供，子组件直接取。
 */
export const SidKey: InjectionKey<string> = Symbol('rme-session-id')

/**
 * 这个文件区当前是不是活动标签。
 *
 * 隐藏的标签只是 display:none，组件本身仍然活着：全局快捷键要摘掉
 * （否则后台标签也会响应 Delete / F2）、Perl 与 TCP 的轮询要暂停
 * （否则每 3 秒对后台服务器发一次命令），所以子组件需要知道这件事。
 */
export const ActiveKey: InjectionKey<Ref<boolean>> = Symbol('rme-session-active')

/**
 * 左侧栏是否展开。
 *
 * 放在模块级而不是组件内：多会话下每个 FilePane 各有一份侧栏，折叠状态必须全局一致，
 * 否则切换标签时一边折叠一边展开，看起来像界面在抽搐。切标签、关标签都不会重置它。
 */
export const sideOpen = ref(true)

/**
 * 是否显示以 `.` 开头的隐藏文件（.bashrc、.git 等）。
 *
 * 放在模块级：所有会话共用一个设置——隐藏文件是账号级偏好，
 * 换台服务器再看到 .config / .ssh 目录会让人以为出了什么问题。
 * 记在 localStorage，下次启动沿用。
 */
const HIDDEN_KEY = 'rme.showHidden'

export const showHidden = ref(localStorage.getItem(HIDDEN_KEY) === '1')

watch(showHidden, (v) => {
  localStorage.setItem(HIDDEN_KEY, v ? '1' : '0')
})
