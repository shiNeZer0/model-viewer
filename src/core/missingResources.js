/**
 * 外部资源加载失败后的「一步重试」（纯函数，可单测）。
 *
 * 设计文档 §8 #3 承诺：贴图 / .mtl / .bin 取不到时，界面给一个「授权该目录…」按钮，
 * 点一下就把缺的权限补上并重试，而不是让用户自己去设置页猜要授权哪个目录。
 *
 * 失败的最常见原因很具体：打开模型时授权模式选了「仅文件本身」，
 * 于是同目录（或子目录）里的 .mtl、.bin、贴图全在 scope 之外。
 * 修法正好是「把模型所在目录递归授权一次」—— 不需要新命令，
 * 现有的 `allow_asset_paths(path, 'parent-recursive')` 就是这件事。
 *
 * 本模块只负责**判断该不该给这个按钮、以及怎么解释结果**，不做任何平台调用。
 */

/**
 * 重试时使用的授权模式。
 *
 * 固定用 `parent-recursive` 而不是跟随用户设置：用户当初可能特意选了
 * 「仅文件本身」，而这里的目标**就是**把目录补上 —— 跟着旧口径走等于什么都不做。
 */
export const RETRY_GRANT_MODE = 'parent-recursive'

/**
 * 是否应该显示「授权所在目录并重试」。
 *
 * 四个条件缺一不可：
 * 1. 平台支持按路径授权（Web 预览拿不到绝对路径，给了按钮也点不动）；
 * 2. 知道模型自身的路径（Web 端是「文件名::大小」合成键，不能拿去授权）；
 * 3. 确实有缺失资源；
 * 4. 当前没有正在进行的重试（避免连点）。
 *
 * @param {{pathAccess?: boolean, filePath?: string, missingCount?: number, busy?: boolean}} options
 * @returns {boolean}
 */
export function canRetryMissingResources({ pathAccess, filePath, missingCount, busy } = {}) {
  if (busy) return false
  if (!pathAccess) return false
  if (typeof filePath !== 'string' || !filePath) return false
  return Number.isFinite(missingCount) && missingCount > 0
}

/**
 * 把「补授权 → 重开」的结果翻译成给用户看的一句话。
 *
 * 三类结果必须区分清楚，否则用户会反复点同一个按钮：
 * - `granted` 且有缺失 → 授权成功但还有资源缺（可能不在同目录，得人工检查路径）；
 * - `granted` 且已无缺失 → 完全解决；
 * - `refused` → 授权被拒（受保护目录 / 达到上限 / 路径失效），要说明**为什么**。
 *
 * @param {{granted: boolean, code?: string, detail?: string, remaining?: number}} result
 * @returns {{message: string, type: 'success'|'warning'|'error'}}
 */
export function describeRetryOutcome({ granted, code, detail, remaining } = {}) {
  if (!granted) {
    return {
      message: describeGrantRefusal(code, detail),
      type: 'error',
    }
  }
  const left = Number.isFinite(remaining) ? remaining : 0
  if (left > 0) {
    return {
      message: `已授权模型所在目录，但仍有 ${left} 个资源取不到 —— 它们可能不在该目录下，请检查引用路径，或把贴图放到模型同目录后重新打开`,
      type: 'warning',
    }
  }
  return { message: '已授权模型所在目录，外部资源已全部加载', type: 'success' }
}

/** 拒绝原因 → 可操作的中文说明（比原始错误码更能指导下一步） */
export function describeGrantRefusal(code, detail) {
  switch (code) {
    case 'GRANT_REFUSED_PROTECTED_DIR':
      return '该模型位于受保护目录（磁盘根目录、用户主目录及其「桌面 / 文档 / 下载」等子目录、系统目录），出于安全考虑不能整树授权。请把模型连同贴图移到子目录（例如 文档\\models\\）后再打开'
    case 'GRANT_LIMIT_EXCEEDED':
      return '已授权路径数量达到上限，请到设置页撤销部分授权后再重试'
    case 'FILE_NOT_FOUND':
      return '模型文件已不存在或路径失效，无法授权所在目录'
    case 'REOPEN_UNSUPPORTED':
      return 'Web 预览无法按目录授权（浏览器只给本次选择的文件），请一次全选模型与它的贴图文件'
    case 'PERMISSION_DENIED':
      return '没有读取该目录的权限'
    default:
      return detail ? `授权失败：${detail}` : '授权失败，请稍后重试'
  }
}
