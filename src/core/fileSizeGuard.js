/**
 * 超大文件的事前确认（纯函数，可单测）。
 *
 * 为什么需要：百万面级的模型动辄几百 MB，加载会同时吃满 CPU 与显存，
 * 在弱机器上表现为"界面卡死很久"。设计文档 §8 #5 承诺**事前**弹一次确认，
 * 让用户自己决定要不要继续 —— 而不是打开后才知道，那时只能干等或强杀进程。
 *
 * 阈值可配置（设置页「超大文件确认」，持久化键 `perf.warnFileSizeMB`，默认 200MB）。
 *
 * 一个刻意的取舍：**不支持关掉这项确认**。0、负数、NaN 一律回落到默认值 ——
 * "静默打开一个 2GB 的文件把界面卡死"不该是一个需要支持的选项，
 * 而"觉得阈值太吵"的正确解法是把阈值调大（上限 4GB 足够覆盖任何真实模型）。
 */

import { formatBytes } from '../utils/format.js'

/** 默认阈值（MB）。设计文档 §8 #5 写的就是 200MB */
export const DEFAULT_WARN_FILE_SIZE_MB = 200

/** 允许的下限：再小就变成"每个文件都弹窗"，只会训练用户无脑点确定 */
export const MIN_WARN_FILE_SIZE_MB = 1

/** 允许的上限（4GB）：超过它的三维模型文件已经不是"要不要提醒"而是"能不能打开" */
export const MAX_WARN_FILE_SIZE_MB = 4096

const MB = 1024 * 1024

/**
 * 把用户设置归一成合法阈值。
 * @param {unknown} value
 * @returns {number} 恒为 [MIN, MAX] 内的整数 MB
 */
export function normalizeWarnFileSizeMB(value) {
  const numeric = typeof value === 'string' ? Number(value) : value
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0) {
    return DEFAULT_WARN_FILE_SIZE_MB
  }
  return Math.min(MAX_WARN_FILE_SIZE_MB, Math.max(MIN_WARN_FILE_SIZE_MB, Math.round(numeric)))
}

/**
 * 阈值换算成字节，供与 `sizeBytes` 直接比较。
 * @param {unknown} warnFileSizeMB
 * @returns {number}
 */
export function resolveWarnFileSizeBytes(warnFileSizeMB) {
  return normalizeWarnFileSizeMB(warnFileSizeMB) * MB
}

/**
 * 是否需要事前确认。
 *
 * 判据是**严格大于**：正好等于阈值不打扰用户（阈值是"超过就要问"的边界）。
 * `sizeBytes` 未知（0 / 非数字）时一律不确认 —— 来源于文件系统探测失败的文件
 * 本来就会被后续流程以更明确的错误拒掉，此处不该用"未知大小"来恐吓。
 *
 * @param {number} sizeBytes
 * @param {unknown} warnFileSizeMB
 * @returns {boolean}
 */
export function shouldConfirmLargeFile(sizeBytes, warnFileSizeMB) {
  if (typeof sizeBytes !== 'number' || !Number.isFinite(sizeBytes) || sizeBytes <= 0) return false
  return sizeBytes > resolveWarnFileSizeBytes(warnFileSizeMB)
}

/**
 * 生成确认框文案。
 *
 * 三段信息缺一不可：**多大**（决定要不要等）、**为什么问**（不是错误，只是慢）、
 * **怎么取消这个提示**（否则用户每次都要点一遍，体验比不提示更差）。
 *
 * @param {{fileName?: string, sizeBytes?: number, warnFileSizeMB?: unknown}} options
 * @returns {{title: string, message: string, confirmButtonText: string, cancelButtonText: string}}
 */
export function describeLargeFileConfirm({ fileName, sizeBytes, warnFileSizeMB } = {}) {
  const thresholdMB = normalizeWarnFileSizeMB(warnFileSizeMB)
  const sizeText = formatBytes(sizeBytes)
  const name = fileName || '该模型'
  return {
    title: '文件较大',
    message:
      `「${name}」大小为 ${sizeText}，超过 ${thresholdMB} MB 的提醒阈值。\n\n` +
      '加载大模型会占用较多内存与显存，弱机器上可能需要等待较久。继续打开吗？',
    confirmButtonText: '继续打开',
    cancelButtonText: '取消',
  }
}
