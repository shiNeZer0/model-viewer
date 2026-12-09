import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_WARN_FILE_SIZE_MB } from '../core/fileSizeGuard.js'

/**
 * settingsStore 此前没有单测。这组用例的重点不是"getter 能读"，
 * 而是两类容易写错的行为：
 * 1. 持久化失败**不能**打断主流程（打开模型优先级高于存偏好）；
 * 2. 非法值要收敛成默认值，而不是原样写进库、下次启动再炸。
 */

const storage = vi.hoisted(() => ({
  readAllSettings: vi.fn(async () => ({})),
  writeSetting: vi.fn(async () => {}),
}))

vi.mock('../platform/storage/index.js', () => storage)

const { useSettingsStore } = await import('./settingsStore.js')

beforeEach(() => {
  setActivePinia(createPinia())
  storage.readAllSettings.mockReset().mockResolvedValue({})
  storage.writeSetting.mockReset().mockResolvedValue(undefined)
})

describe('settingsStore 默认值', () => {
  it('未读取前就是文档承诺的默认值', () => {
    const settings = useSettingsStore()
    expect(settings.autoRotate).toBe(false)
    expect(settings.autoRotateSpeed).toBe(2)
    expect(settings.grantMode).toBe('parent-recursive')
    expect(settings.maxPixelRatio).toBe(2)
    expect(settings.lowPerformance).toBe(false)
    expect(settings.warnFileSizeMB).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(settings.loaded).toBe(false)
  })
})

describe('settingsStore 读取', () => {
  it('按语义键名逐项回填，未知键忽略', async () => {
    storage.readAllSettings.mockResolvedValue({
      'viewer.autoRotate': true,
      'viewer.autoRotateSpeed': 4,
      'security.grantMode': 'file',
      'perf.maxPixelRatio': 1.5,
      'perf.lowPerformance': true,
      'perf.warnFileSizeMB': 512,
      'something.else': 'ignored',
    })
    const settings = useSettingsStore()
    await settings.load()

    expect(settings.autoRotate).toBe(true)
    expect(settings.autoRotateSpeed).toBe(4)
    expect(settings.grantMode).toBe('file')
    expect(settings.maxPixelRatio).toBe(1.5)
    expect(settings.lowPerformance).toBe(true)
    expect(settings.warnFileSizeMB).toBe(512)
    expect(settings.loaded).toBe(true)
    expect(settings.loadError).toBe('')
  })

  it('类型不符的存值不污染内存状态', async () => {
    storage.readAllSettings.mockResolvedValue({
      'viewer.autoRotate': 'yes', // 不是 boolean
      'viewer.autoRotateSpeed': 'fast', // 不是 number
      'perf.lowPerformance': 1, // 不是 boolean
    })
    const settings = useSettingsStore()
    await settings.load()

    expect(settings.autoRotate).toBe(false)
    expect(settings.autoRotateSpeed).toBe(2)
    expect(settings.lowPerformance).toBe(false)
  })

  it('库里的非法阈值被归一，而不是留着 0 变成"永不提醒"', async () => {
    storage.readAllSettings.mockResolvedValue({ 'perf.warnFileSizeMB': 0 })
    const settings = useSettingsStore()
    await settings.load()
    expect(settings.warnFileSizeMB).toBe(DEFAULT_WARN_FILE_SIZE_MB)
  })

  it('读取失败时暴露 loadError、置 loaded，且不抛错', async () => {
    storage.readAllSettings.mockRejectedValue(new Error('IO_ERROR: disk'))
    const settings = useSettingsStore()
    await expect(settings.load()).resolves.toBeUndefined()
    expect(settings.loaded).toBe(true)
    expect(settings.loadError).toContain('读取文件失败')
  })
})

describe('settingsStore 写入', () => {
  it('用数据库键名持久化', async () => {
    const settings = useSettingsStore()
    await settings.setWarnFileSizeMB(300)
    expect(storage.writeSetting).toHaveBeenCalledWith('perf.warnFileSizeMB', 300)
  })

  it('阈值先在内存归一，落库的也必须是归一后的值', async () => {
    const settings = useSettingsStore()
    await settings.setWarnFileSizeMB(0)
    expect(settings.warnFileSizeMB).toBe(DEFAULT_WARN_FILE_SIZE_MB)
    expect(storage.writeSetting).toHaveBeenCalledWith(
      'perf.warnFileSizeMB',
      DEFAULT_WARN_FILE_SIZE_MB,
    )
  })

  it('阈值超上限被夹取', async () => {
    const settings = useSettingsStore()
    await settings.setWarnFileSizeMB(999999)
    expect(settings.warnFileSizeMB).toBe(4096)
  })

  it('写入失败不打断主流程：值仍然生效，错误只记录', async () => {
    storage.writeSetting.mockRejectedValue(new Error('IO_ERROR: readonly'))
    const settings = useSettingsStore()

    await expect(settings.setLowPerformance(true)).resolves.toBeUndefined()
    expect(settings.lowPerformance).toBe(true)
    expect(settings.loadError).toContain('读取文件失败')
  })
})
