/**
 * 错误码 → 用户可读文案（纯函数，可单测）。
 *
 * 后端统一以 `CODE: 详情` 的字符串形式返回错误（见 asset_scope.rs 的 GrantError::code），
 * 这里把错误码翻译成中文提示，避免把技术细节直接甩给用户。
 */

/**
 * 把「外部资源没读到」的技术报错翻成用户能照着做的中文说明。
 *
 * 多文件格式（.gltf 的 .bin/贴图、OBJ 的 .mtl/贴图）在 Web 预览下必须一次全选：
 * 浏览器只允许读取本次选择中的文件，漏选时 GLTFLoader 会抛
 * `Failed to load buffer "BoomBox.bin"` 这类英文信息，用户看不出该做什么。
 * 桌面端同理：配套文件不在同目录或授权范围不足时，需要补授权/放到同目录。
 */
const EXTERNAL_RESOURCE_HINT = '请确认它与模型位于同一目录，并在打开时一并选中（Web 预览下需一次全选模型与配套文件）'

function describeLoadFailure(detail) {
  const buffer = /Failed to load buffer "([^"]+)"/i.exec(detail)
  if (buffer) {
    return `模型解析失败：缺少外部数据文件「${buffer[1]}」。${EXTERNAL_RESOURCE_HINT}`
  }
  const texture = /(?:Couldn't load texture|Failed to load texture)\s+"?([^\s"]+)"?/i.exec(detail)
  if (texture) {
    return `模型解析失败：贴图「${texture[1]}」加载失败。${EXTERNAL_RESOURCE_HINT}`
  }
  return `模型解析失败：${detail}`
}

const ERROR_TEMPLATES = {
  UNSUPPORTED_FORMAT: (detail) => `不支持的文件格式：${detail}`,
  FILE_NOT_FOUND: (detail) => `文件不存在：${detail}`,
  NOT_A_FILE: (detail) => `该路径不是文件：${detail}`,
  PERMISSION_DENIED: (detail) => `没有读取权限：${detail}`,
  GRANT_REFUSED_PROTECTED_DIR: (detail) =>
    `出于安全考虑，拒绝对该目录整树授权（磁盘根目录、用户主目录及其敏感子目录、系统目录）：${detail}`,
  GRANT_LIMIT_EXCEEDED: (detail) =>
    `已授权路径数量达到上限（${detail}），请在设置页撤销部分授权后重试`,
  INVALID_GRANT_MODE: (detail) => `授权模式非法：${detail}`,
  IO_ERROR: (detail) => `读取文件失败：${detail}`,
  GRANT_APPLY_FAILED: (detail) => `授权失败：${detail}`,
  GRANT_FAILED: (detail) => `授权过程出错：${detail}`,
  PROBE_FAILED: (detail) => `文件探测失败：${detail}`,
  LOAD_FAILED: (detail) => describeLoadFailure(detail),
  FORMAT_NOT_IMPLEMENTED: (detail) => `该格式的加载器尚未实现：${detail}`,
  REOPEN_UNSUPPORTED: () =>
    'Web 预览无法按路径打开文件（浏览器不允许读取未经本次授权的文件），请重新选择文件',
  SCREENSHOT_NO_DATA: (detail) => `截图失败：渲染器没有返回图像数据${detail ? `（${detail}）` : ''}`,
  SCREENSHOT_INVALID_PATH: (detail) => `保存路径不可用：${detail}`,
  SCREENSHOT_DECODE_FAILED: (detail) => `截图数据无法解析：${detail}`,
  SCREENSHOT_WRITE_FAILED: (detail) => `截图写入失败：${detail}`,
  LOAD_CANCELLED: () => '已取消加载',
  THUMBNAIL_UNSUPPORTED: () => '仅桌面版支持生成资源管理器缩略图',
  THUMBNAIL_NO_MODEL: () => '当前模型没有可用的文件路径，请先按路径打开模型',
  THUMBNAIL_NO_DATA: (detail) => `生成缩略图失败：渲染器没有返回图像数据${detail ? `（${detail}）` : ''}`,
  THUMBNAIL_IMAGE_DECODE_FAILED: () => '生成缩略图失败：截图无法解码',
  THUMBNAIL_CANVAS_FAILED: () => '生成缩略图失败：无法创建绘图画布',
  THUMBNAIL_NOT_SQUARE: (detail) => `缩略图必须是正方形：${detail}`,
  THUMBNAIL_SOURCE_MISSING: (detail) => `模型文件已不存在，无法生成缩略图：${detail}`,
  THUMBNAIL_SOURCE_INVALID: (detail) => `该文件不能作为缩略图来源：${detail}`,
  THUMBNAIL_SOURCE_UNREADABLE: (detail) => `读取模型文件信息失败：${detail}`,
  THUMBNAIL_DECODE_FAILED: (detail) => `缩略图数据无法解析：${detail}`,
  THUMBNAIL_WRITE_FAILED: (detail) => `缩略图写入失败：${detail}`,
  THUMBNAIL_META_FAILED: (detail) => `缩略图元数据写入失败：${detail}`,
  THUMBNAIL_DELETE_FAILED: (detail) => `删除缩略图失败：${detail}`,
  THUMBNAIL_STATS_FAILED: (detail) => `读取缩略图缓存信息失败：${detail}`,
}

/** 把任意抛出物归一成字符串 */
export function rawErrorMessage(error) {
  if (typeof error === 'string') return error
  if (error instanceof Error) return error.message
  if (error && typeof error.message === 'string') return error.message
  return String(error ?? '')
}

/** 拆出 `CODE: 详情`，解析失败时返回 null */
export function splitErrorCode(message) {
  if (typeof message !== 'string') return null
  const separatorIndex = message.indexOf(':')
  if (separatorIndex <= 0) return null
  const code = message.slice(0, separatorIndex).trim()
  if (!/^[A-Z][A-Z0-9_]*$/.test(code)) return null
  return { code, detail: message.slice(separatorIndex + 1).trim() }
}

/** 面向用户的错误文案；未知错误码原样返回，避免信息丢失 */
export function describeError(error) {
  const message = rawErrorMessage(error)
  const split = splitErrorCode(message)
  if (!split) return message || '未知错误'
  const template = ERROR_TEMPLATES[split.code]
  return template ? template(split.detail) : message
}
