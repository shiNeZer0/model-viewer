/**
 * engineEvents 的单元测试（纯 DOM 接口，不需要 WebGL）。
 *
 * 为什么值得单独测：这里承载的是一条**真实出过缺陷**的链路 ——
 * WebGL 上下文丢失后，`renderer.render()` 按规范是静默的无效操作（不抛错也不出图），
 * 于是渲染循环会一边空转烧 CPU、一边让 `renderedFrames` 继续递增，
 * 把"0 表示从未出图"这个排障指标变成假数据（实测丢失窗口内 70→160）。
 *
 * 这套测试锁住三件事：
 *  1. 丢失时必须置 `contextLost` 并 `stop()`
 *  2. 必须调用 `event.preventDefault()`（否则浏览器不会尝试恢复上下文）
 *  3. 恢复时必须清标记并唤醒循环；且绑定/解绑成对，不残留监听器
 */

import { describe, expect, it, vi } from 'vitest'

import { bindActivityEvents, unbindActivityEvents } from './engineEvents.js'

/** 造一个只满足 engineEvents 所需的假引擎 + 记录监听的假 canvas */
function makeEngine() {
  const listeners = new Map()
  const canvas = {
    addEventListener: vi.fn((name, handler) => {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name).add(handler)
    }),
    removeEventListener: vi.fn((name, handler) => {
      listeners.get(name)?.delete(handler)
    }),
  }
  const engine = {
    canvas,
    contextLost: false,
    stop: vi.fn(),
    noteActivity: vi.fn(),
    onContextLost: vi.fn(),
  }
  return { engine, listeners }
}

/** 触发某个事件名上注册的全部监听器 */
function fire(listeners, name, event = { preventDefault: vi.fn() }) {
  for (const handler of listeners.get(name) ?? []) handler(event)
  return event
}

describe('bindActivityEvents', () => {
  it('上下文丢失时置标记、停循环、调回调、并 preventDefault', () => {
    const { engine, listeners } = makeEngine()
    bindActivityEvents(engine)

    const event = fire(listeners, 'webglcontextlost')

    expect(event.preventDefault).toHaveBeenCalled()
    expect(engine.contextLost).toBe(true)
    // 关键：不停循环就会空转并污染 renderedFrames
    expect(engine.stop).toHaveBeenCalled()
    expect(engine.onContextLost).toHaveBeenCalledTimes(1)
  })

  it('上下文恢复时清标记并唤醒循环（否则画面不会自己回来）', () => {
    const { engine, listeners } = makeEngine()
    bindActivityEvents(engine)

    fire(listeners, 'webglcontextlost')
    expect(engine.contextLost).toBe(true)

    fire(listeners, 'webglcontextrestored')
    expect(engine.contextLost).toBe(false)
    expect(engine.noteActivity).toHaveBeenCalled()
  })

  it('已销毁时收到恢复事件不做任何事', () => {
    const { engine, listeners } = makeEngine()
    engine.disposed = true
    bindActivityEvents(engine)

    fire(listeners, 'webglcontextrestored')
    expect(engine.noteActivity).not.toHaveBeenCalled()
  })

  it('用户输入会唤醒渲染循环', () => {
    const { engine, listeners } = makeEngine()
    bindActivityEvents(engine)

    expect(engine.activityEvents).toContain('pointerdown')
    for (const name of engine.activityEvents) {
      expect(listeners.has(name)).toBe(true)
    }
    fire(listeners, 'pointerdown')
    expect(engine.noteActivity).toHaveBeenCalled()
  })
})

describe('unbindActivityEvents', () => {
  it('绑定后解绑会摘除全部监听器（含恢复事件）', () => {
    const { engine, listeners } = makeEngine()
    bindActivityEvents(engine)
    const boundNames = [...listeners.keys()]
    expect(boundNames).toContain('webglcontextlost')
    expect(boundNames).toContain('webglcontextrestored')

    unbindActivityEvents(engine)

    for (const name of boundNames) {
      expect(listeners.get(name).size).toBe(0)
    }
    expect(engine.contextLostHandler).toBe(null)
    expect(engine.contextRestoredHandler).toBe(null)
  })

  it('解绑后触发事件不再调用回调（防止 dispose 后回调还在跑）', () => {
    const { engine, listeners } = makeEngine()
    bindActivityEvents(engine)
    unbindActivityEvents(engine)

    // 解绑后 fake canvas 上不应再留存任何监听器，因此 fire 不会触达回调
    fire(listeners, 'webglcontextlost')
    expect(engine.onContextLost).not.toHaveBeenCalled()
    expect(engine.stop).not.toHaveBeenCalled()
  })

  it('重复解绑不抛错（幂等）', () => {
    const { engine } = makeEngine()
    bindActivityEvents(engine)
    unbindActivityEvents(engine)
    expect(() => unbindActivityEvents(engine)).not.toThrow()
  })
})
