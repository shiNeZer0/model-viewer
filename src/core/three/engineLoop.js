/**
 * 引擎的「循环调度与尺寸观察」（从 ViewerEngine 抽出的第三批）。
 *
 * 这里装的是**三件周期性/订阅性基础设施**，它们共同决定"引擎什么时候干活"：
 * - `loop`：渲染循环句柄（rAF 的启停由 idlePolicy 决定）；
 * - `resizeScheduler` + `resizeObserver`：尺寸变化合并到每帧最多一次；
 * - FPS 采样的计时基准。
 *
 * 为什么单独成文件：这三者的初始化挤在构造函数中间，与"状态字段初始化""光照装置"
 * 混在一起，读代码时很难看出"引擎的驱动源到底有哪些"。抽出来后构造函数只剩装配顺序。
 *
 * 与 engineEvents.js 一致的原则：**绑定与解绑放在同一文件相邻位置**。
 * 这里的解绑点是 `resizeObserver.disconnect()` 与 `resizeScheduler.cancel()` ——
 * 后者的必要性容易被忽略：待处理的 resize 帧回调里会访问已释放的 renderer。
 */

import { createIdlePolicy } from './idlePolicy.js'
import { createRenderLoop } from './renderLoop.js'
import { createResizeScheduler } from './resizeScheduler.js'

/**
 * 建立渲染循环、空闲策略、FPS 采样基准、尺寸调度器与 ResizeObserver，并立即同步一次尺寸。
 *
 * 产出字段：idle / loop / fpsSampleStart / fpsFrameCount / lastResizeKey /
 *          suspended / resizeScheduler / resizeObserver
 *
 * @param {import('./ViewerEngine.js').ViewerEngine} engine 已建好 canvas 与 display 的引擎实例
 */
export function createEngineLoop(engine) {
  engine.idle = createIdlePolicy({ idleMs: engine.display.idleMs })

  // 循环用「闭包 + 不可变句柄」实现（见 renderLoop.js）：
  // 不依赖 this 绑定时机，也不会因回调抛错而留下僵尸句柄。
  engine.loop = createRenderLoop({
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    onFrame: () => engine.onFrame(),
  })

  engine.fpsSampleStart = performance.now()
  engine.fpsFrameCount = 0

  /** 最近一次真正应用过的「尺寸@像素比」，用于短路重复上报 */
  engine.lastResizeKey = null
  /**
   * 是否处于「被隐藏」状态（keep-alive deactivate，例如跳到设置页）。
   * 此时画布被移出文档、尺寸报成 0，必须忽略尺寸变化 —— 否则会把 render target
   * 缩到 1×1，返回时再放大一次，白重建两遍 GPU 资源。
   */
  engine.suspended = false

  /*
   * 全屏切换改变的是容器尺寸而非 window，只看 window.resize 会导致画布不铺满。
   *
   * 去抖不是锦上添花：拖窗口边框时 ResizeObserver 会连续触发，每个事件都会走到
   * postFx.setSize，而 EffectComposer 的 render target 一旦尺寸变化就会 dispose 并
   * 重新分配 GPU 纹理（4K + 4×MSAA 下这一下很贵）。交给 resizeScheduler 合并成
   * 「每帧最多一次」，拖动过程按最终尺寸重建，不再逐事件重建。
   */
  engine.resizeScheduler = createResizeScheduler({
    requestFrame: (callback) => requestAnimationFrame(callback),
    cancelFrame: (handle) => cancelAnimationFrame(handle),
    onResize: () => engine.handleResize(),
  })
  engine.resizeObserver = new ResizeObserver(() => {
    // 隐藏期间画布尺寸为 0，据此重算只会白重建一遍 GPU 资源
    if (engine.suspended) return
    engine.resizeScheduler.schedule()
  })
  engine.resizeObserver.observe(engine.container)
  // 首帧尺寸必须同步一次：ResizeObserver 的首次回调是异步的，不能等它
  engine.handleResize()
}

/**
 * 摘除尺寸观察与待处理帧。
 *
 * 只应在 dispose 里调用，且必须在 `renderer.dispose()` **之前** ——
 * 待处理的 resize 帧一旦在之后执行，回调会访问已释放的 renderer。
 *
 * 注意：`loop`（rAF 句柄）不在这里停，由 dispose 开头的 `stop()` 负责，
 * 因为 stop 还会把 idlePolicy 一起复位。
 * @param {import('./ViewerEngine.js').ViewerEngine} engine
 */
export function disposeEngineLoop(engine) {
  engine.resizeObserver?.disconnect()
  // 待处理的 resize 帧要撤掉：回调里会访问已释放的 renderer
  engine.resizeScheduler?.cancel()
}
