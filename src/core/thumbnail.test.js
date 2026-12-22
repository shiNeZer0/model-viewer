import { describe, expect, it } from 'vitest'

import {
  THUMBNAIL_FALLBACK_BG,
  THUMBNAIL_SIZE,
  describeThumbnailTarget,
  fitIntoSquare,
  normalizeBackdropColor,
} from './thumbnail.js'

describe('fitIntoSquare', () => {
  it('宽图上下留边并水平铺满', () => {
    const result = fitIntoSquare({ sourceWidth: 1280, sourceHeight: 800, size: 256 })
    expect(result.width).toBe(256)
    expect(result.height).toBe(160)
    expect(result.dx).toBe(0)
    expect(result.dy).toBe(48)
  })

  it('高图左右留边并垂直铺满', () => {
    const result = fitIntoSquare({ sourceWidth: 800, sourceHeight: 1280, size: 256 })
    expect(result.height).toBe(256)
    expect(result.width).toBe(160)
    expect(result.dy).toBe(0)
    expect(result.dx).toBe(48)
  })

  it('正方形输入铺满整格且不偏移', () => {
    const result = fitIntoSquare({ sourceWidth: 512, sourceHeight: 512, size: 256 })
    expect(result).toMatchObject({ dx: 0, dy: 0, width: 256, height: 256, scale: 0.5 })
  })

  /*
   * 回归测试：**正方形取景后不应再有任何留边**。
   *
   * 背景：用户实测反馈缩略图"上下有很大的黑边"。根因是截的宽视口图（如 3440×1440），
   * 按 contain 塞进正方形只能按宽铺满，上下必然留出背景色条。
   * 修复方式是让引擎用正方形视锥重渲（`captureImage({ square: true })`），
   * 于是这里拿到的输入本来就是正方形，偏移必须为 0。
   */
  it('正方形取景结果不留任何边（黑边问题的回归）', () => {
    // 视口宽高比各不相同，但正方形取景后送进来的都是「边长×边长」
    for (const side of [1, 480, 1440, 256]) {
      const result = fitIntoSquare({ sourceWidth: side, sourceHeight: side, size: 256 })
      expect(result.dx).toBe(0)
      expect(result.dy).toBe(0)
      expect(result.width).toBe(256)
      expect(result.height).toBe(256)
    }
  })

  it('结果始终落在正方形内且居中', () => {
    for (const [w, h] of [
      [1920, 1080],
      [333, 1000],
      [1, 1],
      [256, 1],
    ]) {
      const result = fitIntoSquare({ sourceWidth: w, sourceHeight: h, size: 256 })
      expect(result.dx).toBeGreaterThanOrEqual(0)
      expect(result.dy).toBeGreaterThanOrEqual(0)
      expect(result.dx + result.width).toBeLessThanOrEqual(256)
      expect(result.dy + result.height).toBeLessThanOrEqual(256)
      // 居中：左右（上下）留边之差不超过 1 像素（取整误差）
      expect(Math.abs(result.dx - (256 - result.width - result.dx))).toBeLessThanOrEqual(1)
      expect(Math.abs(result.dy - (256 - result.height - result.dy))).toBeLessThanOrEqual(1)
    }
  })

  it('像素取整不会被算成 0 或负数', () => {
    const result = fitIntoSquare({ sourceWidth: 10000, sourceHeight: 9999, size: 256 })
    expect(result.width).toBeGreaterThan(0)
    expect(result.height).toBeGreaterThan(0)
  })

  it('尺寸缺失/非法时退化成整格而不是 NaN', () => {
    for (const input of [
      {},
      { sourceWidth: 0, sourceHeight: 0 },
      { sourceWidth: Number.NaN, sourceHeight: 100 },
      { sourceWidth: -5, sourceHeight: -5 },
    ]) {
      const result = fitIntoSquare({ ...input, size: 256 })
      expect(result).toEqual({ dx: 0, dy: 0, width: 256, height: 256, scale: 1 })
    }
  })

  it('非法 size 退回默认边长', () => {
    expect(fitIntoSquare({ sourceWidth: 100, sourceHeight: 100, size: 0 }).width).toBe(
      THUMBNAIL_SIZE,
    )
    expect(fitIntoSquare({ sourceWidth: 100, sourceHeight: 100, size: Number.NaN }).width).toBe(
      THUMBNAIL_SIZE,
    )
  })

  it('默认边长与 Rust 侧契约一致', () => {
    // 这个常量在 src-tauri/crates/model-thumb-core 里有一份同名定义，改动必须两边同步
    expect(THUMBNAIL_SIZE).toBe(256)
  })
})

describe('normalizeBackdropColor', () => {
  it('接受 #rgb 与 #rrggbb', () => {
    expect(normalizeBackdropColor('#1b1e24')).toBe('#1b1e24')
    expect(normalizeBackdropColor('#FFF')).toBe('#FFF')
    expect(normalizeBackdropColor('  #AABBCC  ')).toBe('#AABBCC')
  })

  it('非法值退回兜底色而不是抛错', () => {
    expect(normalizeBackdropColor('')).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor('red')).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor('rgba(0,0,0,0.5)')).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor('#12345')).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor(null)).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor(undefined)).toBe(THUMBNAIL_FALLBACK_BG)
    expect(normalizeBackdropColor(123)).toBe(THUMBNAIL_FALLBACK_BG)
  })
})

describe('describeThumbnailTarget', () => {
  it('只取最后一段文件名', () => {
    expect(describeThumbnailTarget('C:\\models\\cube.glb')).toBe('cube.glb')
    expect(describeThumbnailTarget('/home/u/cube.glb')).toBe('cube.glb')
    expect(describeThumbnailTarget('cube.glb')).toBe('cube.glb')
  })

  it('空值给出可读占位', () => {
    expect(describeThumbnailTarget('')).toBe('当前模型')
    expect(describeThumbnailTarget(null)).toBe('当前模型')
    expect(describeThumbnailTarget(undefined)).toBe('当前模型')
  })
})
