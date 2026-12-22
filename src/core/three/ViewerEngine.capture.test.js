/**
 * `captureImage({ square: true })` 的守卫测试。
 *
 * ## 为什么这个测试必须存在
 *
 * 用户实测反馈：缩略图**上下有很大的黑边**。根因是缩略图取的是宽视口截图
 * （例如 3440×1440），再按 contain 塞进 256×256 正方形 —— 宽图只能按宽铺满，
 * 上下必然留出背景色条。
 *
 * 修法是让引擎**换正方形视锥重渲一帧**：临时把 `camera.aspect` 设为 1、
 * 渲染尺寸改成正方形，出图本身就是正方形。
 *
 * 这个修复有三处极易被后来者破坏，因此用源码扫描把它们钉成断言：
 * 1. `square` 分支必须真的改 `camera.aspect`（否则模型不会按正方形取景）；
 * 2. `square` 分支必须在 `finally` 里**还原** aspect 与尺寸（否则整个视口永久变形）；
 * 3. 还原时必须清掉 `lastResizeKey`（`handleResize` 有尺寸短路，不清就还原不了）。
 *
 * 不需要 WebGL：只读源码。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(fileURLToPath(new URL('./ViewerEngine.js', import.meta.url)), 'utf8')

/** 取出 `captureImage` 方法体（从签名到下一个方法定义） */
function captureImageBody(source) {
  const start = source.indexOf('captureImage(')
  expect(start).toBeGreaterThan(-1)
  // 下一个以两个空格缩进开头的方法定义即方法边界
  const rest = source.slice(start)
  const end = rest.search(/\n {2}\w+\([^)]*\)\s*\{/)
  return end > 0 ? rest.slice(0, end) : rest
}

const BODY = captureImageBody(SOURCE)

describe('captureImage 正方形取景', () => {
  it('支持 square 选项', () => {
    expect(BODY).toContain('square = false')
  })

  it('正方形取景时会临时改 camera.aspect', () => {
    expect(BODY).toContain('this.camera.aspect = 1')
  })

  it('结束后必须还原 aspect（否则视口永久变形）', () => {
    // 还原语句必须存在，且用的是暂存值而不是硬编码 1
    expect(BODY).toMatch(/this\.camera\.aspect\s*=\s*previousAspect/)
    expect(BODY).toContain('const previousAspect = this.camera.aspect')
  })

  it('还原时必须清 lastResizeKey（否则 handleResize 被短路挡掉）', () => {
    expect(BODY).toMatch(/this\.lastResizeKey\s*=\s*null/)
  })

  it('正方形取景的渲染尺寸取短边', () => {
    expect(BODY).toContain('const squareSide = square ? Math.min(width, height) : 0')
  })

  it('非正方形路径（截图导出）行为保持不变', () => {
    // 原有导出逻辑仍在：像素比不同时改尺寸、finally 里恢复
    expect(BODY).toContain('exportRatio !== baseRatio')
    expect(BODY).toContain('this.handleResize()')
  })
})
