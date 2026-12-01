import { createApp } from 'vue'
import App from '../src/renderer/src/App.vue'
import FilePane from '../src/renderer/src/components/FilePane.vue'
import ConnectView from '../src/renderer/src/components/ConnectView.vue'
import PerlPanel from '../src/renderer/src/components/PerlPanel.vue'
import PortsPanel from '../src/renderer/src/components/PortsPanel.vue'
import ServerStatusPanel from '../src/renderer/src/components/ServerStatusPanel.vue'
import '../src/renderer/src/styles.css'
import './api'

const root = document.getElementById('app') as HTMLElement
const qs = new URLSearchParams(location.search)
const panel = qs.get('panel')

// 倒计时秒数可由 URL 覆盖（?timeout=3）：验收脚本不用真等 30 秒。
// 必须在组件挂载前设好——ConnectView 只在 onMounted 时读一次 connectPolicy。
if (qs.get('timeout')) {
  ;(window as unknown as { __timeoutSec?: number }).__timeoutSec = Number(qs.get('timeout'))
}

/**
 * 预设目录内容（?dirs=1）。
 *
 * FilePane 挂载时会立刻 list('/')，用例脚本若事后再设就晚了——
 * 首屏拿到的还是默认数据。所以这里在挂载前就把可变目录铺好，
 * 供「目录树与列表同步」那个用例使用。
 */
if (qs.get('dirs')) {
  const dir = (name: string): Record<string, unknown> => ({
    name,
    type: 'd',
    size: 0,
    modifyTime: 0,
    modifyText: '2026-11-30 00:00',
    isDir: true,
    rights: 'drwxr-xr-x'
  })
  ;(window as unknown as { __dirs?: Record<string, unknown[]> }).__dirs = {
    '/': [dir('alpha'), dir('beta')],
    '/alpha': [dir('one'), dir('two')],
    '/alpha/one': [],
    '/alpha/two': [],
    '/beta': []
  }
}

if (panel === 'perl' || panel === 'tcp' || panel === 'status') {
  // 还原左栏真实宽度（.pane.side-wide = 470px），才能看出列宽在真实容器里会不会溢出
  root.style.width = (qs.get('w') || '470') + 'px'
  root.style.height = '620px'
  root.style.borderRight = '1px solid #dcdfe6'
  const comp = panel === 'perl' ? PerlPanel : panel === 'tcp' ? PortsPanel : ServerStatusPanel
  createApp(comp).mount(root)
} else if (panel === 'connect') {
  createApp(ConnectView).mount(root)
} else if (panel === 'app') {
  // 整个应用：多标签切换、右上角切换器的验收都从这里进
  createApp(App).mount(root)
} else {
  // 单文件区：会话 id 用固定值，active 必须为 true，否则全局快捷键与轮询都不启动
  createApp(FilePane, { sid: 'harness', active: true, serverKey: 'root@harness:22' }).mount(root)
}
