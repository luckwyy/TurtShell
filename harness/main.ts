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
