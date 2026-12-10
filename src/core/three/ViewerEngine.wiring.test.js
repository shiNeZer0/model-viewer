/**
 * 引擎回调「接线守卫」测试。
 *
 * 为什么需要这层测试：引擎与 UI 之间靠一批 `onXxx` 回调通信，消费处一律写成
 * `this.onXxx?.(...)` —— 可选链让**"构造函数里忘了接上"变得静默无感**：
 * 没有报错、没有异常，只是这条链路永远是 undefined，功能整体失效。
 *
 * 真实事故（M4 起长期存在）：`onAnimationTick` 在 `ModelCanvas` 里传了、在
 * `updateAnimation`/`emitAnimationState` 里消费了，**唯独构造函数没赋值**，
 * 于是"动画在播、时间轴不动"，且因为可选链而毫无线索。
 *
 * 这里用源码扫描把这类漏接变成**可断言的失败**：不需要 WebGL，也能在纯 Node 下跑。
 */

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/*
 * 扫描范围必须覆盖**整个引擎模块组**，不能只扫 ViewerEngine.js。
 *
 * 引擎已按职责拆出 enginePipeline.js（GL 管线装配）与 engineEvents.js（DOM 事件绑定），
 * 回调的消费点会落在这些文件里。若守卫只看主文件，拆分后它就会漏报：
 * 拆分时实测发生过一次 —— `onContextLost?.()` 搬进 engineEvents.js 后，
 * 用 `this.onXxx?.(` 的正则在主文件里就找不到了，回调等于"消费方凭空消失"。
 */
const ENGINE_MODULES = [
  'ViewerEngine.js',
  'enginePipeline.js',
  'engineEvents.js',
  'engineLoop.js',
]
const ENGINE_SOURCE = ENGINE_MODULES.map((name) =>
  readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)), 'utf8'),
).join('\n')
const CANVAS_SOURCE = readFileSync(
  fileURLToPath(new URL('../../components/viewer/ModelCanvas.vue', import.meta.url)),
  'utf8',
)

/** 引擎里所有「可选链调用的 onXxx 回调」名字（消费方） */
function collectConsumedCallbacks(source) {
  const names = new Set()
  // 主文件里写 `this.onXxx?.()`，拆出去的子模块写 `engine.onXxx?.()`，两种都要认
  for (const match of source.matchAll(/(?:this|engine)\.(on[A-Z]\w*)\?\.\(/g)) names.add(match[1])
  return [...names]
}

/** 构造函数里所有「从 options 接上的 onXxx 回调」名字（供给方） */
function collectAssignedCallbacks(source) {
  const names = new Set()
  for (const match of source.matchAll(/this\.(on[A-Z]\w*)\s*=\s*options\.\1/g)) names.add(match[1])
  return [...names]
}

/** ModelCanvas 传给引擎构造函数的 onXxx 回调名 */
function collectCanvasCallbacks(source) {
  const names = new Set()
  for (const match of source.matchAll(/^\s*(on[A-Z]\w*):/gm)) names.add(match[1])
  return [...names]
}

describe('ViewerEngine 回调接线', () => {
  it('扫描范围覆盖了引擎的全部模块（防止拆分后新模块漏进守卫）', () => {
    // 列出 src/core/three 下所有以 engine 开头或叫 ViewerEngine 的 .js（排除测试自身），
    // 任何一个不在 ENGINE_MODULES 里就失败 —— 否则新拆出的模块里的 onXxx 消费点会被静默漏掉。
    const dir = fileURLToPath(new URL('.', import.meta.url))
    const engineFiles = readdirSync(dir).filter(
      (name) =>
        name.endsWith('.js') &&
        !name.includes('.test.') &&
        (name === 'ViewerEngine.js' || name.startsWith('engine')),
    )
    expect(engineFiles.filter((name) => !ENGINE_MODULES.includes(name))).toEqual([])
  })

  it('源码里确实存在可选链回调（守卫本身不能空转）', () => {
    const consumed = collectConsumedCallbacks(ENGINE_SOURCE)
    expect(consumed.length).toBeGreaterThan(0)
    expect(consumed).toContain('onAnimationTick')
  })

  it('每个被消费的 onXxx 回调都必须在构造函数里从 options 接上', () => {
    const consumed = collectConsumedCallbacks(ENGINE_SOURCE)
    const assigned = new Set(collectAssignedCallbacks(ENGINE_SOURCE))
    // 漏接即失败：这条断言正是 M4 那个"时间轴不动"的 bug
    expect(consumed.filter((name) => !assigned.has(name))).toEqual([])
  })

  it('ModelCanvas 传入的每个 onXxx 回调都被引擎消费（避免传了却没人用）', () => {
    const passed = collectCanvasCallbacks(CANVAS_SOURCE)
    const consumed = new Set(collectConsumedCallbacks(ENGINE_SOURCE))
    expect(passed.length).toBeGreaterThan(0)
    expect(passed.filter((name) => !consumed.has(name))).toEqual([])
  })

  it('动画状态回写回调已接线（回归：漏接会导致播放时时间轴不动）', () => {
    expect(collectAssignedCallbacks(ENGINE_SOURCE)).toContain('onAnimationTick')
  })
})
