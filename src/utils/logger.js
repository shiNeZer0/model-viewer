/**
 * 前端日志与全局错误兜底。
 *
 * 为什么需要它：Rust 侧早已把 `tauri-plugin-log` 配成
 * Stdout + `~/.model-viewer/app/app.log` + Webview 三路输出（见 src-tauri/src/lib.rs），
 * capability 里也有 `log:default`，但前端**一处都没调用过** ——
 * 于是用户反馈"模型打不开 / 白屏"时，app.log 里只有 Rust 的记录，前端发生的异常一点痕迹都没有。
 *
 * 设计取舍：
 * 1. **不替换现有 console 调用**：项目里 30+ 处 `console.warn` 是给开发者看的排障信息，
 *    全部搬进日志文件会让 app.log 噪音翻倍。这里只补上"失败但会静默"的三类入口：
 *    Vue 渲染异常、未捕获异常、未处理的 Promise 拒绝。
 * 2. **Web 端零成本**：`@tauri-apps/plugin-log` 只在 Tauri 运行时动态 import，
 *    浏览器预览下永远是纯 console，不会把 Tauri 依赖拉进首屏。
 * 3. **绝不抛错**：日志失败不能反过来把应用弄崩，所有调用都吞掉自身异常。
 * 4. **不调 attachConsole()**：那会把 Rust 日志再灌回 WebView 控制台，
 *    与本项目"console 只给人看"的用法冲突，也容易形成回环。
 */

import { isTauri } from '../platform/runtime.js'

/** 日志写入后端的动态加载结果（成功后缓存，失败置 null 不再重试） */
let backendPromise = null

function loadLogBackend() {
  if (!isTauri) return Promise.resolve(null)
  if (!backendPromise) {
    backendPromise = import('@tauri-apps/plugin-log')
      .then((mod) => mod)
      .catch(() => null)
  }
  return backendPromise
}

/**
 * 把一段前端日志送进后端日志系统。
 *
 * @param {'debug'|'info'|'warn'|'error'} level
 * @param {string} scope 模块名，形如 `viewer` / `platform`，最终写成 `[scope] message`
 * @param {string} message
 * @param {unknown} [error] 附带异常对象，会拼成 `message（detail）`
 */
export function logFrontend(level, scope, message, error) {
  const detail = error == null ? '' : errorDetail(error)
  const line = detail ? `[${scope}] ${message}（${detail}）` : `[${scope}] ${message}`

  // 控制台始终保留：开发期与 Web 预览下这是唯一的输出通道
  const consoleFn = console[level] ?? console.log
  if (error == null) {
    consoleFn(line)
  } else {
    consoleFn(line, error)
  }

  void loadLogBackend().then((backend) => {
    if (!backend) return
    try {
      const fn = backend[level] ?? backend.info
      void Promise.resolve(fn(line)).catch(() => {})
    } catch {
      // 日志通道本身失败不应影响调用方
    }
  })
}

/** 从任意抛出物里取一段适合写进日志的描述（不追求完整堆栈） */
function errorDetail(error) {
  try {
    if (typeof error === 'string') return error
    if (error instanceof Error) return error.stack || error.message
    if (error && typeof error.message === 'string') return String(error.message)
    return String(error)
  } catch {
    return '无法解析的错误对象'
  }
}

/**
 * 安装全局错误兜底。必须在 `app.mount()` 之前调用。
 *
 * 三类来源分别对应一个真实场景：
 * - `errorHandler`：组件渲染 / 生命周期里抛错 —— Vue 默认只打印到控制台；
 * - `error`：资源加载失败、模块求值异常 —— 白屏时唯一的线索；
 * - `unhandledrejection`：`void someAsync()` 这类浮动 Promise ——
 *   本项目 `Viewer.vue` 的启动参数、双击转交、环境贴图恢复都是这种写法。
 *
 * @param {import('vue').App} app
 */
export function installGlobalErrorHandlers(app) {
  if (typeof window === 'undefined') return

  app.config.errorHandler = (error, _instance, info) => {
    logFrontend('error', 'vue', `渲染或生命周期异常（${info}）`, error)
  }

  window.addEventListener('error', (event) => {
    // 资源加载失败（<img>/<script>）的 event.error 为 null，此时用 target 的地址说明问题
    const target = event.target
    if (!event.error && target && target !== window && target.src) {
      logFrontend('error', 'window', `资源加载失败：${target.src}`)
      return
    }
    logFrontend('error', 'window', event.message || '未捕获异常', event.error)
  })

  window.addEventListener('unhandledrejection', (event) => {
    logFrontend('error', 'promise', '未处理的 Promise 拒绝', event.reason)
  })
}
