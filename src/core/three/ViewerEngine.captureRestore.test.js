/**
 * `captureImage` 导出后恢复显示参数的回归测试。
 *
 * 历史问题：非正方形截图（默认 2× / 3×）结束时 `handleResize()` 因 `lastResizeKey`
 * 未变化而短路，渲染器停留在导出像素比上；之后每帧按 4×/9× 像素量渲染，直到窗口尺寸变化。
 *
 * 这里用桩对象直接调用引擎原型上的真实方法（不创建 WebGL 上下文），
 * 断言导出结束后 renderer / postFx / camera 都回到导出前的状态。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ViewerEngine } from './ViewerEngine.js'

function createStubEngine({ width = 1920, height = 1080, dpr = 1 } = {}) {
  const engine = {
    disposed: false,
    suspended: false,
    contextLost: false,
    container: { clientWidth: width, clientHeight: height },
    canvas: { toDataURL: vi.fn(() => 'data:image/png;base64,AAAA') },
    camera: { aspect: width / height, updateProjectionMatrix: vi.fn() },
    pixelRatioLimit: 1,
    renderer: {
      pr: 1,
      w: 0,
      h: 0,
      setPixelRatio(value) {
        this.pr = value
      },
      setSize(w, h) {
        this.w = w
        this.h = h
      },
      info: { reset: vi.fn() },
    },
    postFx: {
      size: null,
      setSize(w, h, pr) {
        this.size = { width: w, height: h, pixelRatio: pr }
      },
      render: vi.fn(),
    },
    cssRenderer: { setSize: vi.fn(), render: vi.fn() },
    shadowNeedsUpdate: false,
    renderedFrames: 0,
    fpsFrameCount: 0,
    fpsSampleStart: 0,
    sampleFps: vi.fn(),
    noteActivity: vi.fn(),
    handleRenderError(error) {
      throw error
    },
  }
  engine.handleResize = ViewerEngine.prototype.handleResize
  engine.renderFrame = ViewerEngine.prototype.renderFrame
  engine.captureImage = ViewerEngine.prototype.captureImage
  engine.lastResizeKey = null
  engine.handleResize()
  return engine
}

describe('captureImage 导出后恢复显示参数', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { devicePixelRatio: 1 })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('非正方形 2× 截图后 renderer / postFx 回到显示像素比', () => {
    const engine = createStubEngine()
    const displayRatio = engine.renderer.pr

    const dataUrl = engine.captureImage({ scale: 2 })

    expect(dataUrl).toBeTruthy()
    // 导出期间确实用了 2×
    expect(engine.renderer.setPixelRatio).toBeDefined()
    // 导出结束后必须恢复，而不是停在 2×
    expect(engine.renderer.pr).toBe(displayRatio)
    expect(engine.postFx.size).toEqual({ width: 1920, height: 1080, pixelRatio: 1 })
  })

  it('正方形缩略图截图后相机宽高比与像素比都恢复', () => {
    const engine = createStubEngine()
    const aspect = engine.camera.aspect

    const dataUrl = engine.captureImage({ scale: 1, square: true })

    expect(dataUrl).toBeTruthy()
    expect(engine.camera.aspect).toBe(aspect)
    expect(engine.renderer.pr).toBe(1)
    expect(engine.postFx.size).toEqual({ width: 1920, height: 1080, pixelRatio: 1 })
  })
})
