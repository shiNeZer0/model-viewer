/**
 * 缩略图生成的纯逻辑：把「当前视口截图」整理成资源管理器能用的正方形 PNG。
 *
 * 为什么需要这一层：
 * 1. 视口不是正方形（1280×800 之类），而资源管理器的缩略图格子是方的——
 *    直接交原图要么被裁掉两侧、要么被加上黑边，两种都不好看。这里**主动铺到正方形画布**上，
 *    让留边颜色等于用户当前的视口背景色，"所见即所得"。
 * 2. 边长固定（默认 256），避免同一批模型的缩略图大小参差。
 *
 * 这里刻意只处理"几何与尺寸"，不碰 WebGL，也不碰平台 API：
 * 画布操作能被单测覆盖的部分都抽成纯函数（比例计算、居中偏移），
 * 真正 drawImage 的那一步留在 `composeSquarePng` 里（需要 Canvas）。
 */

/** 缩略图边长（与 Rust 侧 `model_thumb_core::THUMBNAIL_SIZE` 一致，两侧单测盯着） */
export const THUMBNAIL_SIZE = 256

/** 生成失败/不支持时的兜底背景色（深灰，与默认视口底色接近） */
export const THUMBNAIL_FALLBACK_BG = '#1b1e24'

/**
 * 计算「把 sourceW×sourceH 等比铺满到 size×size 正方形」时的绘制参数。
 *
 * 采用 **contain**（整图放进去）而不是 cover（裁掉边缘）：
 * 缩略图的第一要务是"看得出这是什么模型"，裁掉两侧可能正好裁掉模型的头或尾。
 *
 * 注意：调用方应优先用 `captureImage({ square: true })` 拿到**本来就是正方形**的画面，
 * 那时 scale 接近 1、偏移接近 0（只做尺寸归一）。contain 这条路径保留给
 * "传进来一张非正方形图"的兜底场景（旧缓存 / 外部调用）。
 *
 * @returns {{dx: number, dy: number, width: number, height: number, scale: number}}
 */
export function fitIntoSquare({ sourceWidth = 0, sourceHeight = 0, size = THUMBNAIL_SIZE } = {}) {
  const safeSize = Number.isFinite(size) && size > 0 ? Math.round(size) : THUMBNAIL_SIZE
  const w = Number.isFinite(sourceWidth) && sourceWidth > 0 ? sourceWidth : 0
  const h = Number.isFinite(sourceHeight) && sourceHeight > 0 ? sourceHeight : 0

  // 尺寸未知时给一个"整格"的退化结果：调用方仍会拿到合法数字，不会画出 NaN
  if (!w || !h) {
    return { dx: 0, dy: 0, width: safeSize, height: safeSize, scale: 1 }
  }

  const scale = Math.min(safeSize / w, safeSize / h)
  const width = Math.max(1, Math.round(w * scale))
  const height = Math.max(1, Math.round(h * scale))
  return {
    // 居中：四舍五入到整数像素，避免半像素导致的模糊边
    dx: Math.round((safeSize - width) / 2),
    dy: Math.round((safeSize - height) / 2),
    width,
    height,
    scale,
  }
}

/** 规范化用户/设置传进来的颜色；非法值退回兜底色（**不抛错**，缩略图不值得因此失败） */
export function normalizeBackdropColor(color) {
  if (typeof color !== 'string') return THUMBNAIL_FALLBACK_BG
  const trimmed = color.trim()
  // 只接受 #rgb / #rrggbb：其余（渐变、hsl、具名色）一律退回兜底，保证 fillRect 一定可用
  if (/^#[0-9a-f]{3}$/i.test(trimmed) || /^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  return THUMBNAIL_FALLBACK_BG
}

/**
 * 缩略图缓存键的可读形式（只用于界面提示与排障，**不是**真正的缓存键）。
 * 真正的键由 Rust 侧对模型路径做 FNV-1a，前端不参与计算。
 */
export function describeThumbnailTarget(fileName) {
  const name = String(fileName ?? '').split(/[\\/]/).pop() ?? ''
  return name || '当前模型'
}

/**
 * 把一张视口截图铺到正方形画布上并导出 PNG data URL。
 *
 * 之所以自己画一遍而不是直接把原图交给 Rust：
 * - 边长与比例控制在**生成端**统一，Shell 扩展侧只做"读图 → 转 HBITMAP"，逻辑越薄越安全；
 * - 透明背景（视口设为"透明（棋盘）"）时，用背景色铺底，避免资源管理器里出现棋盘格。
 *
 * @param {object} options
 * @param {string} options.dataUrl 视口截图（PNG data URL）
 * @param {number} [options.size] 目标边长
 * @param {string} [options.backgroundColor] 留边颜色（通常是当前视口背景色）
 * @returns {Promise<string>} 正方形 PNG 的 data URL
 */
export async function composeSquarePng({
  dataUrl,
  size = THUMBNAIL_SIZE,
  backgroundColor = THUMBNAIL_FALLBACK_BG,
} = {}) {
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:image/')) {
    throw new Error('THUMBNAIL_NO_DATA: 渲染器没有返回可用的图像')
  }

  const image = await loadImage(dataUrl)
  const canvas = document.createElement('canvas')
  canvas.width = size
  canvas.height = size

  const context = canvas.getContext('2d')
  if (!context) throw new Error('THUMBNAIL_CANVAS_FAILED: 无法创建 2D 画布')

  // 先铺底：透明背景与留边都靠它，保证导出图永远是不透明的正方形
  context.fillStyle = normalizeBackdropColor(backgroundColor)
  context.fillRect(0, 0, size, size)

  const { dx, dy, width, height } = fitIntoSquare({
    sourceWidth: image.naturalWidth || image.width,
    sourceHeight: image.naturalHeight || image.height,
    size,
  })
  // 高质量缩放：缩略图是缩小操作，默认的 low 会让细线糊成一片
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  context.drawImage(image, dx, dy, width, height)

  return canvas.toDataURL('image/png')
}

/** 载入 data URL 为 Image（失败即抛错，由调用方翻译成提示） */
function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('THUMBNAIL_IMAGE_DECODE_FAILED: 截图无法解码'))
    image.src = dataUrl
  })
}
