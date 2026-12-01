/**
 * 连接服务器的超时预算。
 *
 * 用户点「连接」后，界面开始 30 秒倒计时；倒计时归零还没连上，
 * 就撤销这次连接：掐掉底层 socket、不建标签页、不保存连接记录，
 * 界面回到点「连接」之前的样子。
 *
 * 这个值主进程、preload、harness 三处都要用，所以放在共享目录里，
 * 免得各写一份慢慢对不上。
 * 渲染层不直接 import 这个文件（渲染进程的 vite root 是 src/renderer，
 * 跨目录引用在开发模式下会被 fs.allow 拦下），而是从 window.api 上取。
 */

/** 毫秒 */
export const CONNECT_TIMEOUT_MS = 30_000

/** 秒（倒计时显示用） */
export const CONNECT_TIMEOUT_SEC = CONNECT_TIMEOUT_MS / 1000

/**
 * 超时/撤销时给用户看的话。
 * 「已撤销」三个字很关键：光说「连接失败」用户会以为是服务器的问题，
 * 实际上是我们主动放弃的。
 */
export const CONNECT_TIMEOUT_MSG = `连接超时：${CONNECT_TIMEOUT_SEC} 秒内没有连上服务器，本次连接已撤销`

/**
 * 用户主动点「中止连接」时的话。
 * 和超时区分开：超时是等不及了才放弃，主动中止是用户觉得不对、马上收回。
 */
export const CONNECT_CANCEL_MSG = '已取消本次连接'

/**
 * 渲染层要用的连接策略。
 *
 * 打包成对象一次性交给渲染层：倒计时长度和两句话一起传，
 * 免得渲染层自己再抄一份数字，抄错了两边对不上。
 */
export const CONNECT_POLICY = {
  /** 倒计时总秒数 */
  timeoutSec: CONNECT_TIMEOUT_SEC,
  /** 倒计时归零时的提示 */
  timeoutMsg: CONNECT_TIMEOUT_MSG,
  /** 用户主动中止时的提示 */
  cancelMsg: CONNECT_CANCEL_MSG
} as const
