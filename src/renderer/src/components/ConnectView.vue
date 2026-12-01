<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { SavedConnection, SessionInfo } from '../types'

const props = defineProps<{
  /** 从切换器点某条已保存连接进来时预填表单（省得再找一遍） */
  preset?: SavedConnection | null
}>()

const emit = defineEmits<{
  connected: [info: SessionInfo]
  close: []
}>()

const form = reactive({
  id: '',
  label: '',
  host: '',
  port: 22,
  username: '',
  password: '',
  remember: true
})

const saved = ref<SavedConnection[]>([])
const err = ref('')
const busy = ref(false)

/**
 * 连接倒计时。
 *
 * 点「连接」后界面开始数秒：秒数没走完就连上了，正常建标签页；
 * 数完了还没连上，这次连接就作废——不建标签页、不保存连接记录，
 * 界面回到点「连接」之前的样子，用户改个参数就能重试。
 */
const policy = ref<{ timeoutSec: number; timeoutMsg: string; cancelMsg: string }>({
  timeoutSec: 30,
  timeoutMsg: '连接超时：30 秒内没有连上服务器，本次连接已撤销',
  cancelMsg: '已取消本次连接'
})
/** 剩余秒数；null 表示当前没有在倒计时 */
const remain = ref<number | null>(null)
/** 倒计时归零的定时器句柄 */
let tick: ReturnType<typeof setInterval> | null = null
/** 本次连接对应的会话 id：撤销时要拿它去找主进程喊停 */
let currentSid = ''
/**
 * 本次连接已被撤销。
 *
 * 撤销后主进程那边 connect() 仍会回来（带失败结果），
 * 用这个标记拦住它，别让它再走「保存连接记录 + 建标签页」的分支。
 */
let revoked = false

/** 倒计时进度（0 - 1），用来画进度条 */
const progress = computed(() => {
  if (remain.value === null) return 0
  return Math.max(0, Math.min(1, remain.value / policy.value.timeoutSec))
})

async function loadSaved(): Promise<void> {
  const res = await window.api.listConnections()
  if (res.ok) saved.value = res.data
}

onMounted(async () => {
  await loadSaved()
  // 倒计时秒数和提示文案统一从主进程拿，两边不会各写一份慢慢对不上
  const p = await window.api.connectPolicy()
  if (p.ok) policy.value = p.data
  if (props.preset) await pick(props.preset)
})

function stopCountdown(): void {
  if (tick !== null) {
    clearInterval(tick)
    tick = null
  }
  remain.value = null
}

/**
 * 撤销本次连接。
 *
 * 通知主进程掐掉正在握手的 socket，让这次连接真的作废；
 * 不保存连接记录、不建标签页，界面恢复成可以重试的样子。
 */
async function revoke(reason: string): Promise<void> {
  if (revoked) return
  revoked = true
  stopCountdown()
  const sid = currentSid
  currentSid = ''
  if (sid) await window.api.cancelConnect(sid, reason)
  busy.value = false
  err.value = reason
}

/**
 * 关掉弹窗。
 *
 * 正在连接时要先把连接撤掉：不然主进程那边会把连接建起来，
 * 而标签页已经没人接收了，等于多出一条谁也看不见的僵尸会话。
 */
function closeView(): void {
  if (busy.value) void revoke(policy.value.cancelMsg)
  emit('close')
}

onBeforeUnmount(() => {
  // 组件被销毁（父组件切走）时同样要把连接收干净
  if (busy.value) void revoke(policy.value.cancelMsg)
  stopCountdown()
})

async function pick(c: SavedConnection): Promise<void> {
  form.id = c.id
  form.label = c.label
  form.host = c.host
  form.port = c.port
  form.username = c.username
  err.value = ''
  const pwd = await window.api.getPassword(c.id)
  form.password = pwd.ok ? pwd.data : ''
}

/**
 * 双击已保存的连接 = 选中 + 直接连。
 * 单击只是把信息填进右侧表单（可能要改端口再连），双击才是「这条我确定要用」，
 * 所以这里不再要求用户去点右下角的「连接」。
 */
async function pickAndConnect(c: SavedConnection): Promise<void> {
  if (busy.value) return
  await pick(c)
  if (!form.password) {
    err.value = `「${c.label}」没有保存密码，请在右侧输入密码后点「连接」`
    return
  }
  await submit()
}

function newForm(): void {
  form.id = ''
  form.label = ''
  form.host = ''
  form.port = 22
  form.username = ''
  form.password = ''
  err.value = ''
}

async function removeSaved(id: string): Promise<void> {
  await window.api.deleteConnection(id)
  if (form.id === id) form.id = ''
  await loadSaved()
}

const delTarget = ref<SavedConnection | null>(null)

function askDelete(c: SavedConnection): void {
  delTarget.value = c
}

async function doDelete(): Promise<void> {
  const c = delTarget.value
  delTarget.value = null
  if (c) await removeSaved(c.id)
}

async function submit(): Promise<void> {
  err.value = ''
  const host = form.host.trim()
  const username = form.username.trim()
  const port = Number(form.port)

  if (!host) return void (err.value = '请填写服务器 IP 地址')
  if (!port || port < 1 || port > 65535) return void (err.value = '端口需在 1 - 65535 之间')
  if (!username) return void (err.value = '请填写用户名')
  if (!form.password) return void (err.value = '请填写密码')

  busy.value = true
  revoked = false
  // 会话 id 在渲染层生成：主进程按它建一条独立会话，之后所有 IPC 都带着它。
  // 前缀只为可读，真正的唯一性靠时间戳 + 随机段。
  const sid = `s${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  currentSid = sid

  // 倒计时开始：每秒减一，归零就撤销这次连接
  stopCountdown()
  remain.value = policy.value.timeoutSec
  tick = setInterval(() => {
    const left = (remain.value ?? 0) - 1
    if (left <= 0) {
      // 归零：撤销这次连接。主进程那边会掐掉 socket，
      // connect 的 promise 随后以失败告终，这里不会再往下走成功分支。
      void revoke(policy.value.timeoutMsg)
      return
    }
    remain.value = left
  }, 1000)

  const res = await window.api.connect(sid, {
    host,
    port,
    username,
    password: form.password,
    label: form.label.trim() || `${username}@${host}`
  })

  // 倒计时归零已经把连接撤销了：那边已经报过错，这里别再画蛇添足
  if (revoked) return

  stopCountdown()
  currentSid = ''
  busy.value = false

  if (!res.ok) {
    err.value = res.error
    return
  }

  const saved = await window.api.saveConnection({
    id: form.id,
    label: form.label.trim() || `${username}@${host}`,
    host,
    port,
    username,
    password: form.password,
    remember: form.remember
  })

  emit('connected', {
    sid,
    label: res.data.label,
    host,
    port,
    username,
    connId: saved.ok ? saved.data : form.id
  })
}
</script>

<template>
  <div class="mask">
    <div class="modal">
      <div class="modal-head">
        <h2>连接到服务器</h2>
        <button class="btn ghost sm" @click="closeView">关闭</button>
      </div>

      <div class="modal-body">
        <aside class="saved-col">
          <h3>已保存的连接</h3>
          <p v-if="saved.length > 0" class="saved-tip">单击填入右侧表单，双击直接连接</p>
          <div
            v-for="c in saved"
            :key="c.id"
            class="saved-item"
            :class="{ active: form.id === c.id }"
            :title="`双击直接连接 ${c.host}:${c.port}`"
            @click="pick(c)"
            @dblclick="pickAndConnect(c)"
          >
            <div class="s-label">{{ c.label }}</div>
            <div class="s-row">
              <span class="s-host" style="flex: 1">{{ c.host }}:{{ c.port }}</span>
              <button class="del-btn" @click.stop="askDelete(c)">删除</button>
            </div>
          </div>
          <div v-if="saved.length === 0" class="saved-empty">
            还没有保存过连接。<br />填好右侧信息并连接成功后会自动保存。
          </div>
        </aside>

        <div class="form-col">
          <div class="field">
            <label>备注名称（可选）</label>
            <input v-model="form.label" type="text" placeholder="例如：教学服务器" />
          </div>

          <div class="row2">
            <div class="field">
              <label>服务器 IP</label>
              <input v-model="form.host" type="text" placeholder="例如 192.168.1.100" />
            </div>
            <div class="field">
              <label>端口</label>
              <input v-model.number="form.port" type="number" min="1" max="65535" />
            </div>
          </div>

          <div class="field">
            <label>用户名</label>
            <input v-model="form.username" type="text" placeholder="例如 root" />
          </div>

          <div class="field">
            <label>密码</label>
            <input
              v-model="form.password"
              type="password"
              placeholder="登录密码"
              @keyup.enter="submit"
            />
          </div>

          <label class="check">
            <input v-model="form.remember" type="checkbox" />
            记住密码（使用 Windows 本机加密存储）
          </label>

          <div v-if="err" class="error-line" style="margin: 12px 0 0">{{ err }}</div>

          <!-- 倒计时：秒数走完还没连上，这次连接就撤销 -->
          <div v-if="remain !== null" class="cd-block">
            <div class="cd-row">
              <span class="cd-label">正在连接…</span>
              <span class="cd-sec">{{ remain }} 秒后撤销</span>
              <button class="cd-cancel" @click="revoke(policy.cancelMsg)">立即取消</button>
            </div>
            <div class="cd-track">
              <div class="cd-fill" :style="{ width: (progress * 100).toFixed(1) + '%' }" />
            </div>
          </div>

          <p class="hint" style="margin: 12px 0 0">
            连接使用 SFTP（SSH 文件传输）。端口填 SSH 服务实际监听的端口，没改过配置就是 22。若提示超时，请确认服务器防火墙和云安全组已放行该端口。
          </p>
        </div>
      </div>

      <div class="modal-foot">
        <button class="btn" @click="newForm">清空表单</button>
        <div class="spacer" />
        <button class="btn" @click="closeView">取消</button>
        <button class="btn primary" :disabled="busy" @click="submit">
          {{ busy ? '连接中…' : '连接' }}
        </button>
      </div>
      </div>

    <div v-if="delTarget" class="mask" style="z-index: 400" @click.self="delTarget = null">
      <div class="modal" style="width: 390px">
        <div class="modal-head">
          <h2>删除已保存的连接</h2>
        </div>
        <div style="padding: 18px 20px; line-height: 1.9">
          确定删除「{{ delTarget.label }}」（{{ delTarget.host }}:{{ delTarget.port }}）吗？<br />
          仅移除本机保存的这条记录，不会删除服务器上的任何文件。
        </div>
        <div class="modal-foot">
          <div class="spacer" />
          <button class="btn" @click="delTarget = null">取消</button>
          <button
            class="btn primary"
            style="background: #dc2626; border-color: #dc2626"
            @click="doDelete"
          >
            确定删除
          </button>
        </div>
      </div>
    </div>
  </div>
</template>
