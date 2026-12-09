/**
 * 用户设置（持久化到 SQLite 的 viewer_settings 表）。
 *
 * 原则：持久化失败不能影响查看模型这个主流程 —— 所有写操作都吞掉异常并记录，
 * 只把错误信息暴露到设置页，让用户可以自己判断。
 */

import { defineStore } from 'pinia'
import { ref } from 'vue'

import { DEFAULT_WARN_FILE_SIZE_MB, normalizeWarnFileSizeMB } from '../core/fileSizeGuard.js'
import { readAllSettings, writeSetting } from '../platform/storage/index.js'
import { describeError } from '../utils/error-messages.js'

/** 前端属性名 → 数据库键名 */
const SETTING_KEYS = {
  autoRotate: 'viewer.autoRotate',
  autoRotateSpeed: 'viewer.autoRotateSpeed',
  grantMode: 'security.grantMode',
  maxPixelRatio: 'perf.maxPixelRatio',
  lowPerformance: 'perf.lowPerformance',
  warnFileSizeMB: 'perf.warnFileSizeMB',
}

export const useSettingsStore = defineStore('settings', () => {
  const autoRotate = ref(false)
  const autoRotateSpeed = ref(2)
  /** file | parent | parent-recursive（后端校验，非法值会报错） */
  const grantMode = ref('parent-recursive')
  const maxPixelRatio = ref(2)
  /**
   * 低性能模式：像素比降到 1 + 关闭 MSAA（见 core/three/perfMode.js）。
   * 默认关 —— 它换掉的是默认观感，必须由用户显式选择。
   */
  const lowPerformance = ref(false)
  /**
   * 超大文件的事前确认阈值（MB，见 core/fileSizeGuard.js）。
   * 允许调大以减少打扰，但不允许关掉：0 / 负数 / NaN 会被归一成默认值。
   */
  const warnFileSizeMB = ref(DEFAULT_WARN_FILE_SIZE_MB)

  const loaded = ref(false)
  const loadError = ref('')

  async function load() {
    try {
      const saved = await readAllSettings()
      if (typeof saved[SETTING_KEYS.autoRotate] === 'boolean') {
        autoRotate.value = saved[SETTING_KEYS.autoRotate]
      }
      if (typeof saved[SETTING_KEYS.autoRotateSpeed] === 'number') {
        autoRotateSpeed.value = saved[SETTING_KEYS.autoRotateSpeed]
      }
      if (typeof saved[SETTING_KEYS.grantMode] === 'string') {
        grantMode.value = saved[SETTING_KEYS.grantMode]
      }
      if (typeof saved[SETTING_KEYS.maxPixelRatio] === 'number') {
        maxPixelRatio.value = saved[SETTING_KEYS.maxPixelRatio]
      }
      if (typeof saved[SETTING_KEYS.lowPerformance] === 'boolean') {
        lowPerformance.value = saved[SETTING_KEYS.lowPerformance]
      }
      if (saved[SETTING_KEYS.warnFileSizeMB] !== undefined) {
        // 归一而不是直接赋值：库里可能残留旧版写坏的 0 / 字符串
        warnFileSizeMB.value = normalizeWarnFileSizeMB(saved[SETTING_KEYS.warnFileSizeMB])
      }
      loadError.value = ''
    } catch (error) {
      loadError.value = describeError(error)
      console.warn('[settings] 读取设置失败', error)
    } finally {
      loaded.value = true
    }
  }

  async function persist(name, value) {
    const key = SETTING_KEYS[name]
    if (!key) return
    try {
      await writeSetting(key, value)
      loadError.value = ''
    } catch (error) {
      loadError.value = describeError(error)
      console.warn(`[settings] 保存 ${key} 失败`, error)
    }
  }

  async function setAutoRotate(value) {
    autoRotate.value = Boolean(value)
    await persist('autoRotate', autoRotate.value)
  }

  async function setAutoRotateSpeed(value) {
    autoRotateSpeed.value = value
    await persist('autoRotateSpeed', value)
  }

  async function setGrantMode(value) {
    grantMode.value = value
    await persist('grantMode', value)
  }

  async function setMaxPixelRatio(value) {
    maxPixelRatio.value = value
    await persist('maxPixelRatio', value)
  }

  async function setLowPerformance(value) {
    lowPerformance.value = Boolean(value)
    await persist('lowPerformance', lowPerformance.value)
  }

  async function setWarnFileSizeMB(value) {
    // 先归一**再**落库：让磁盘里也永远是合法值，而不是留给下次读取时补救
    warnFileSizeMB.value = normalizeWarnFileSizeMB(value)
    await persist('warnFileSizeMB', warnFileSizeMB.value)
  }

  return {
    SETTING_KEYS,
    autoRotate,
    autoRotateSpeed,
    grantMode,
    maxPixelRatio,
    lowPerformance,
    warnFileSizeMB,
    loaded,
    loadError,
    load,
    setAutoRotate,
    setAutoRotateSpeed,
    setGrantMode,
    setMaxPixelRatio,
    setLowPerformance,
    setWarnFileSizeMB,
  }
})
