import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * logger 的行为约定（这些是"出问题时能不能查到"的最后一道保险，必须锁住）：
 * 1. Web 端（无 Tauri）只打 console，绝不 import Tauri 依赖；
 * 2. 日志通道自己失败时，不能把异常抛回调用方；
 * 3. 全局兜底注册后，三类来源（Vue / window.error / unhandledrejection）都能落到日志。
 */

describe('logFrontend', () => {
  let warnSpy
  let errorSpy

  beforeEach(() => {
    vi.resetModules()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('带上 scope 前缀与错误详情写入 console', async () => {
    const { logFrontend } = await import('./logger.js')
    logFrontend('warn', 'demo', '出问题了', new Error('boom'))
    expect(warnSpy).toHaveBeenCalledTimes(1)
    const [line] = warnSpy.mock.calls[0]
    expect(line).toContain('[demo]')
    expect(line).toContain('出问题了')
    expect(line).toContain('boom')
  })

  it('没有错误对象时不拼空括号', async () => {
    const { logFrontend } = await import('./logger.js')
    logFrontend('error', 'demo', '纯文本')
    const [line] = errorSpy.mock.calls[0]
    expect(line).toBe('[demo] 纯文本')
  })

  it('Web 端不加载 Tauri 日志后端（首屏体积与浏览器可用性）', async () => {
    // runtime.js 在模块求值时就读 window，因此这里必须先 stub 成"浏览器"
    vi.stubGlobal('window', {})
    const importSpy = vi.fn()
    vi.doMock('@tauri-apps/plugin-log', () => {
      importSpy()
      return { info: () => {} }
    })

    const { logFrontend } = await import('./logger.js')
    logFrontend('info', 'demo', 'hello')
    await new Promise((resolve) => setTimeout(resolve, 0))

    // isTauri 为 false 时根本不该尝试加载 Tauri 侧模块
    expect(importSpy).not.toHaveBeenCalled()
    vi.doUnmock('@tauri-apps/plugin-log')
    vi.unstubAllGlobals()
  })
})

describe('installGlobalErrorHandlers', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function fakeWindow() {
    const handlers = new Map()
    return {
      handlers,
      addEventListener: (name, fn) => handlers.set(name, fn),
    }
  }

  it('挂上 Vue errorHandler 与两个窗口级监听', async () => {
    const w = fakeWindow()
    vi.stubGlobal('window', w)
    const { installGlobalErrorHandlers } = await import('./logger.js')
    const app = { config: {} }
    installGlobalErrorHandlers(app)

    expect(typeof app.config.errorHandler).toBe('function')
    expect(w.handlers.has('error')).toBe(true)
    expect(w.handlers.has('unhandledrejection')).toBe(true)
  })

  it('Vue 渲染异常会带 info 写进日志', async () => {
    const w = fakeWindow()
    vi.stubGlobal('window', w)
    const { installGlobalErrorHandlers } = await import('./logger.js')
    const app = { config: {} }
    installGlobalErrorHandlers(app)

    app.config.errorHandler(new Error('render fail'), null, 'render function')
    const [line] = console.error.mock.calls[0]
    expect(line).toContain('render function')
    expect(line).toContain('render fail')
  })

  it('未处理的 Promise 拒绝会被捕获', async () => {
    const w = fakeWindow()
    vi.stubGlobal('window', w)
    const { installGlobalErrorHandlers } = await import('./logger.js')
    installGlobalErrorHandlers({ config: {} })

    w.handlers.get('unhandledrejection')({ reason: new Error('async boom') })
    const [line] = console.error.mock.calls[0]
    expect(line).toContain('async boom')
  })

  it('资源加载失败（error 为 null）用 src 说明问题', async () => {
    const w = fakeWindow()
    vi.stubGlobal('window', w)
    const { installGlobalErrorHandlers } = await import('./logger.js')
    installGlobalErrorHandlers({ config: {} })

    const target = { src: 'asset://localhost/x.png' }
    w.handlers.get('error')({ error: null, target, message: '' })
    const [line] = console.error.mock.calls[0]
    expect(line).toContain('asset://localhost/x.png')
  })

  it('非浏览器环境直接返回，不注册任何东西', async () => {
    vi.stubGlobal('window', undefined)
    const { installGlobalErrorHandlers } = await import('./logger.js')
    const app = { config: {} }
    expect(() => installGlobalErrorHandlers(app)).not.toThrow()
    expect(app.config.errorHandler).toBeUndefined()
  })
})
