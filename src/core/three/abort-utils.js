/**
 * 中止错误的识别（ModelLoader 与 formatLoaders 共用）。
 *
 * 单独成模块是为了避免 ModelLoader ↔ formatLoaders 互相 import 形成循环依赖。
 */

/** 判断一个异常是否由中止加载请求引起（AbortError 或显式标记的中止错误） */
export function isAbortLikeError(error) {
  if (!error) return false
  if (error.name === 'AbortError' || error.code === 'ABORT_ERR') return true
  return /aborted|abort/i.test(String(error.message ?? ''))
}
