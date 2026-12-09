import { describe, expect, it } from 'vitest'

import {
  DEFAULT_WARN_FILE_SIZE_MB,
  MAX_WARN_FILE_SIZE_MB,
  MIN_WARN_FILE_SIZE_MB,
  describeLargeFileConfirm,
  normalizeWarnFileSizeMB,
  resolveWarnFileSizeBytes,
  shouldConfirmLargeFile,
} from './fileSizeGuard.js'

const MB = 1024 * 1024

describe('normalizeWarnFileSizeMB', () => {
  it('合法值原样取整', () => {
    expect(normalizeWarnFileSizeMB(200)).toBe(200)
    expect(normalizeWarnFileSizeMB(512.4)).toBe(512)
  })

  it('非法值一律回落到默认值，而不是"关掉确认"', () => {
    // 这一条是本模块最重要的约定：0 / 负数 / NaN 不能变成"永不提醒"
    expect(normalizeWarnFileSizeMB(0)).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB(-5)).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB(Number.NaN)).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB(undefined)).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB('abc')).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB(null)).toBe(DEFAULT_WARN_FILE_SIZE_MB)
  })

  it('数字字符串可以接受（设置页可能存成文本）', () => {
    expect(normalizeWarnFileSizeMB('300')).toBe(300)
  })

  it('两端夹取到合法区间', () => {
    expect(normalizeWarnFileSizeMB(0.0001)).toBe(MIN_WARN_FILE_SIZE_MB)
    expect(normalizeWarnFileSizeMB(99999)).toBe(MAX_WARN_FILE_SIZE_MB)
  })
})

describe('resolveWarnFileSizeBytes', () => {
  it('按 1024 进制换算成字节', () => {
    expect(resolveWarnFileSizeBytes(200)).toBe(200 * MB)
    expect(resolveWarnFileSizeBytes(undefined)).toBe(DEFAULT_WARN_FILE_SIZE_MB * MB)
  })
})

describe('shouldConfirmLargeFile', () => {
  it('超过阈值才确认', () => {
    expect(shouldConfirmLargeFile(201 * MB, 200)).toBe(true)
    expect(shouldConfirmLargeFile(199 * MB, 200)).toBe(false)
  })

  it('正好等于阈值不打扰用户（边界是"超过"）', () => {
    expect(shouldConfirmLargeFile(200 * MB, 200)).toBe(false)
  })

  it('大小未知时不确认', () => {
    // 0 表示"没探测到"，不该用它来弹窗；后续流程会用更明确的错误拒掉
    expect(shouldConfirmLargeFile(0, 200)).toBe(false)
    expect(shouldConfirmLargeFile(Number.NaN, 200)).toBe(false)
    expect(shouldConfirmLargeFile(undefined, 200)).toBe(false)
  })

  it('阈值缺失时用默认阈值判断', () => {
    expect(shouldConfirmLargeFile(1.5 * DEFAULT_WARN_FILE_SIZE_MB * MB, undefined)).toBe(true)
    expect(shouldConfirmLargeFile(DEFAULT_WARN_FILE_SIZE_MB * MB, undefined)).toBe(false)
  })
})

describe('describeLargeFileConfirm', () => {
  it('文案包含文件名、实际大小与阈值，并给出取消提示', () => {
    const text = describeLargeFileConfirm({
      fileName: 'huge.stl',
      sizeBytes: 512 * MB,
      warnFileSizeMB: 200,
    })
    expect(text.title).toBe('文件较大')
    expect(text.message).toContain('huge.stl')
    expect(text.message).toContain('512.0 MB')
    expect(text.message).toContain('200 MB')
    // 必须告诉用户"这是提醒不是错误"
    expect(text.message).toContain('继续打开吗')
    expect(text.confirmButtonText).toBe('继续打开')
    expect(text.cancelButtonText).toBe('取消')
  })

  it('文件名缺失时用占位而不是 undefined', () => {
    const text = describeLargeFileConfirm({ sizeBytes: 300 * MB })
    expect(text.message).toContain('该模型')
    expect(text.message).not.toContain('undefined')
  })

  it('阈值非法时按默认值展示，不显示 0 或 NaN', () => {
    const text = describeLargeFileConfirm({ sizeBytes: 300 * MB, warnFileSizeMB: 0 })
    expect(text.message).toContain(`超过 ${DEFAULT_WARN_FILE_SIZE_MB} MB 的提醒阈值`)
    expect(text.message).not.toContain('NaN')
    // 断言必须带足上下文：单查 "0 MB" 会被 "300.0 MB" 命中，
    // 单查 "0 MB 的提醒阈值" 又会被 "200 MB 的提醒阈值" 命中（"200" 末尾就是 "0"）。
    expect(text.message).not.toContain('超过 0 MB')
  })
})
