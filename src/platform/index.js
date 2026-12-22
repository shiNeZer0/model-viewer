/**
 * 平台适配层入口。
 *
 * 上层只用这里导出的 API，不关心自己跑在 Tauri 还是浏览器里。
 * 两端后端都是**动态 import**：Web 包不会把 @tauri-apps/* 拉进首屏，
 * 桌面包也不会加载 Web 的 blob 逻辑。
 */

import { extensionOf, resolveFormatByName } from '../constants/formats.js'
import { dataUrlMimeType, stripDataUrlPrefix } from '../core/screenshot.js'
import { describeError, splitErrorCode } from '../utils/error-messages.js'
import { capabilities, isTauri, runtime, RUNTIME } from './runtime.js'
import { createModelSource, fileNameOf, syntheticId } from './sources.js'

export { capabilities, isTauri, runtime, RUNTIME }

let tauriBackendPromise = null
let webBackendPromise = null

function loadTauriBackend() {
  if (!tauriBackendPromise) tauriBackendPromise = import('./tauri.js')
  return tauriBackendPromise
}

function loadWebBackend() {
  if (!webBackendPromise) webBackendPromise = import('./web.js')
  return webBackendPromise
}

/** 后端拒绝整树授权的错误码（盘根 / 共享根 / 主目录及其敏感子目录 / 系统目录） */
const PROTECTED_DIR_CODE = 'GRANT_REFUSED_PROTECTED_DIR'

const PROTECTED_DIR_WARNING =
  '该文件位于受保护目录（磁盘根目录、用户主目录及其「桌面 / 文档 / 下载」等子目录、系统目录），' +
  '已自动改为仅授权该文件；若模型依赖同目录的贴图或 .mtl，可能加载不完整。' +
  '把这些文件放进一个子目录（例如 文档\\models\\）再打开即可整目录授权。'

/**
 * 桌面端：路径 → 授权 → ModelSource。
 * 授权默认按设置里的模式；若父目录受保护则退化为「仅授权该文件」。
 */
export async function sourcesFromPaths(paths, { grantMode = 'parent-recursive' } = {}) {
  const backend = await loadTauriBackend()
  const sources = []

  for (const filePath of paths) {
    const name = fileNameOf(filePath)
    const format = resolveFormatByName(name)
    if (!format) {
      throw new Error(`UNSUPPORTED_FORMAT: ${name || filePath}`)
    }

    const probe = await backend.probeModelFile(filePath)

    const extraWarnings = []
    let report
    try {
      report = await backend.allowAssetPaths([filePath], grantMode)
    } catch (error) {
      const split = splitErrorCode(String(error?.message ?? error))
      if (split?.code !== PROTECTED_DIR_CODE || grantMode === 'file') throw error
      report = await backend.allowAssetPaths([filePath], 'file')
      extraWarnings.push(PROTECTED_DIR_WARNING)
    }

    const failed = report.errors?.[0]
    if (failed) throw new Error(failed.code)

    sources.push(
      createModelSource({
        id: filePath,
        name,
        sizeBytes: report.grants?.[0]?.sizeBytes ?? probe.sizeBytes ?? 0,
        formatId: format.id,
        sniffedFormatId: probe.sniffedFormat ?? null,
        isZipContainer: Boolean(probe.isZipContainer),
        url: backend.toLoaderUrl(filePath),
        assetMap: new Map(),
        extraWarnings,
      }),
    )
  }

  return { sources, dispose: () => {} }
}

/**
 * Web 端：File 列表 → ModelSource。
 * 一次选择里的所有文件都会进 assetMap（多文件格式的 .bin/贴图需要），
 * 只有受支持的模型文件会各自生成 source。
 */
export async function sourcesFromFiles(files) {
  const backend = await loadWebBackend()
  const fileList = Array.from(files ?? [])
  const assetMapHandle = backend.createAssetMap(fileList)
  const sources = []

  for (const file of fileList) {
    const format = resolveFormatByName(file.name)
    if (!format) continue // 伴随文件（.mtl/.bin/贴图）只进 assetMap

    const probe = await backend.probeFile(file)
    sources.push(
      createModelSource({
        id: syntheticId(file.name, file.size),
        name: file.name,
        sizeBytes: file.size,
        formatId: format.id,
        sniffedFormatId: probe.sniffedFormat,
        isZipContainer: probe.isZipContainer,
        url: assetMapHandle.map.get(file.name) ?? URL.createObjectURL(file),
        assetMap: assetMapHandle.map,
      }),
    )
  }

  return { sources, dispose: assetMapHandle.revokeAll }
}

/** 打开模型：桌面端弹系统对话框，Web 端弹 file input */
export async function openModelSources(options) {
  if (isTauri) {
    const backend = await loadTauriBackend()
    const paths = await backend.pickPaths()
    if (!paths.length) return { sources: [], dispose: () => {} }
    return sourcesFromPaths(paths, options)
  }

  const backend = await loadWebBackend()
  const files = await backend.pickFiles()
  if (!files.length) return { sources: [], dispose: () => {} }
  return sourcesFromFiles(files)
}

/**
 * 桌面端：按历史路径重新打开。
 * 必须重新走一遍授权 —— asset 协议的 scope 只存在于内存里（进程重启或用户撤销后即失效），
 * 直接把路径交给 loader 会得到一个"读不到文件"的沉默失败。
 * Web 端没有路径（历史记录里存的是「文件名::大小」合成键），明确拒绝而不是假装成功。
 */
export async function openModelAtPath(filePath, options = {}) {
  if (!isTauri) throw new Error('REOPEN_UNSUPPORTED: Web 预览')
  return sourcesFromPaths([filePath], options)
}

/**
 * 订阅拖放。
 * 桌面端走原生事件（拿到绝对路径），Web 端走 HTML5 drop（拿到 File）。
 * @param {HTMLElement|null} target HTML5 拖放目标（桌面端忽略）
 * @param {(payload: {sources: Array, dispose: Function}) => void} handler
 */
export async function subscribeModelDrop(target, handler) {
  if (isTauri) {
    const backend = await loadTauriBackend()
    return backend.subscribeNativeDrop(async (paths) => {
      if (!paths.length) return
      handler(await sourcesFromPaths(paths))
    })
  }

  const backend = await loadWebBackend()
  return backend.subscribeHtml5Drop(target, async (files) => {
    if (!files.length) return
    handler(await sourcesFromFiles(files))
  })
}

/* --------------------------- 授权管理（仅桌面端有） --------------------------- */

export async function listGrants() {
  if (!isTauri) return []
  const backend = await loadTauriBackend()
  return backend.listAssetGrants()
}

export async function revokeGrants() {
  if (!isTauri) return { revoked: 0 }
  const backend = await loadTauriBackend()
  return backend.revokeAssetGrants()
}

/**
 * 补齐某个模型所在目录的读取授权（供「授权该目录…」一步重试用）。
 *
 * 为什么要单独一个函数：`sourcesFromPaths` 会顺手重开文件，而重试的语义是
 * **只补权限、不动当前模型** —— 补完由调用方重新加载，避免这里顺带把模型切掉。
 *
 * 不新增 Rust 命令：`allow_asset_paths` 本身就支持 `parent-recursive`，
 * 它就是"把父目录整棵树授权"这件事。这里只负责把"失败"翻译成带 code 的结果，
 * 让上层能区分"被拒"与"成功但还缺资源"。
 *
 * @param {string} filePath 模型自身路径
 * @returns {Promise<{granted: boolean, code?: string, detail?: string}>}
 */
export async function grantModelDirectory(filePath) {
  if (!isTauri) return { granted: false, code: 'REOPEN_UNSUPPORTED' }
  if (typeof filePath !== 'string' || !filePath) {
    return { granted: false, code: 'FILE_NOT_FOUND', detail: '缺少模型路径' }
  }

  try {
    const backend = await loadTauriBackend()
    const report = await backend.allowAssetPaths([filePath], 'parent-recursive')
    const failure = report?.errors?.[0]
    if (failure) {
      // 后端把失败逐条放在 errors 里而不是抛错（批量调用不因一个坏路径全灭）
      return { granted: false, code: failure.code, detail: failure.path }
    }
    return { granted: true }
  } catch (error) {
    const split = splitErrorCode(String(error?.message ?? error))
    return {
      granted: false,
      code: split?.code ?? 'GRANT_FAILED',
      detail: split?.detail ?? String(error?.message ?? error),
    }
  }
}

/** 供 UI 统一翻译错误：平台层抛出的错误码与后端一致 */
export { describeError }

/* ------------------------- 贴图引用的路径转换器（M6-3） ------------------------- */
let localPathConverterPromise = null

/**
 * 取得「本地绝对路径 → asset URL」的**同步**转换器（桌面端），Web 端为 null。
 *
 * 这里必须是 async 取一次、之后同步使用：
 * - `LoadingManager.setURLModifier` 的回调是同步的，不能返回 Promise；
 * - 而 `@tauri-apps/api` 又是动态 import 的（不能让 Web 首屏包进 Tauri 依赖），
 *   所以只能在加载模型前 await 一次把转换器换成同步闭包。
 */
export async function ensureLocalPathConverter() {
  if (!isTauri) return null
  if (!localPathConverterPromise) {
    localPathConverterPromise = loadTauriBackend()
      .then((backend) => backend.createLocalPathConverter?.() ?? null)
      .catch((error) => {
        // 取不到转换器只影响"贴图写成绝对路径"的少数文件，不该阻断打开模型
        localPathConverterPromise = null
        console.warn('[platform] 初始化路径转换器失败', error)
        return null
      })
  }
  return localPathConverterPromise
}

/* ------------------------------ 截图导出（M6-4） ------------------------------ */

/**
 * 保存截图。
 *
 * 桌面端：另存为对话框（默认落到系统图片目录）→ Rust 命令写盘（前端不碰 fs）；
 * Web 端：直接触发浏览器下载（下载目录由浏览器决定，没有对话框可弹）。
 *
 * @param {{dataUrl: string, fileName: string}} options
 * @returns {Promise<{saved: boolean, cancelled?: boolean, path?: string, bytes?: number}>}
 */
export async function saveScreenshot({ dataUrl, fileName }) {
  if (typeof dataUrl !== 'string' || !dataUrl) {
    throw new Error('SCREENSHOT_NO_DATA: 渲染器返回为空')
  }
  if (dataUrlMimeType(dataUrl) !== 'image/png') {
    throw new Error(`SCREENSHOT_NO_DATA: 期望 image/png，实际为 ${dataUrlMimeType(dataUrl) || '未知'}`)
  }

  if (isTauri) {
    const backend = await loadTauriBackend()
    const defaultPath = await backend.suggestedSavePath(fileName)
    const path = await backend.pickSavePath({
      defaultPath,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    })
    if (!path) return { saved: false, cancelled: true }

    const saved = await backend.saveScreenshotFile({ path, base64: stripDataUrlPrefix(dataUrl) })
    return { saved: true, path: saved.path, bytes: saved.bytes }
  }

  const backend = await loadWebBackend()
  const saved = backend.downloadScreenshot({ fileName, dataUrl })
  return { saved: true, path: saved.path, bytes: saved.bytes }
}

/* --------------------------- 缩略图缓存（手动生成） --------------------------- */

/**
 * 为当前模型生成/更新资源管理器缩略图。
 *
 * 桌面端：把正方形 PNG 交给 Rust 写入 `<应用数据目录>/thumbs/<路径哈希>.png`，
 * 再由 Windows Shell 扩展在资源管理器里读出来；Web 端没有这个概念，明确拒绝而不是假装成功。
 *
 * @param {{modelPath: string, dataUrl: string}} options
 * @returns {Promise<{path: string, key: string, bytes: number, imagePx: number, replaced: boolean}>}
 */
export async function saveModelThumbnail({ modelPath, dataUrl }) {
  if (!isTauri) throw new Error('THUMBNAIL_UNSUPPORTED: 仅桌面版支持资源管理器缩略图')
  if (typeof modelPath !== 'string' || !modelPath) {
    throw new Error('THUMBNAIL_NO_MODEL: 当前模型没有可用的文件路径')
  }
  if (typeof dataUrl !== 'string' || !dataUrl) {
    throw new Error('THUMBNAIL_NO_DATA: 渲染器没有返回图像数据')
  }

  const backend = await loadTauriBackend()
  return backend.saveModelThumbnail({
    modelPath,
    base64: stripDataUrlPrefix(dataUrl),
  })
}

/** 删除当前模型的缩略图（文件不存在不算错误）；Web 端无操作 */
export async function deleteModelThumbnail(modelPath) {
  if (!isTauri) return false
  const backend = await loadTauriBackend()
  return backend.deleteModelThumbnail(modelPath)
}

/* --------------------------- 环境贴图导入（M6-5） --------------------------- */

/**
 * 选一个环境贴图（HDR / EXR）并准备成可加载的来源。
 *
 * 桌面端会**先把文件复制进应用数据目录再授权**：
 * - asset 协议的读取权限只在本次运行内有效，而主题要能跨会话复现；
 * - 复制后用户移动/删除原文件也不会让已保存的主题失效。
 * Web 端只能用 blob（刷新即失效），因此返回的对象带 `storedPath: null`，界面据此提示"仅本次会话有效"。
 *
 * @returns {Promise<null|{name: string, sourceName: string, url: string, storedPath: string|null,
 *   bytes: number, extension: string}>} 取消时返回 null
 */
export async function pickEnvironmentSource() {
  if (isTauri) {
    const backend = await loadTauriBackend()
    const picked = await backend.pickEnvironmentPath()
    if (!picked) return null

    const stored = await backend.storeEnvironmentMap(picked)
    // 环境贴图永远只授权文件本身（后端 plan_grant 也会强制这一点）
    await backend.allowAssetPaths([stored.storedPath], 'file')

    return {
      name: stored.fileName,
      sourceName: stored.sourceName,
      url: backend.toLoaderUrl(stored.storedPath),
      storedPath: stored.storedPath,
      bytes: stored.bytes,
      extension: extensionOf(stored.fileName),
    }
  }

  const backend = await loadWebBackend()
  const file = await backend.pickEnvironmentFile()
  if (!file) return null
  return {
    name: file.name,
    sourceName: file.name,
    url: URL.createObjectURL(file),
    storedPath: null,
    bytes: file.size,
    extension: extensionOf(file.name),
  }
}

/**
 * 恢复一个已保存的导入环境贴图：桌面端重新授权副本并给出可加载的 URL。
 * 返回 null 表示"这次用不了"（Web 端、或副本已被删除），调用方应让引擎退化为程序化环境。
 */
export async function resolveStoredEnvironment(environment) {
  const storedPath = environment?.customHdrPath
  if (!isTauri || !storedPath) return null
  try {
    const backend = await loadTauriBackend()
    await backend.allowAssetPaths([storedPath], 'file')
    return {
      name: environment.customHdrName || fileNameOf(storedPath),
      url: backend.toLoaderUrl(storedPath),
      extension: extensionOf(storedPath),
    }
  } catch (error) {
    console.warn('[platform] 重新授权已保存的环境贴图失败', error)
    return null
  }
}

/* --------------------- 关联文件启动 / 单实例（M6-6） --------------------- */

let startupPathConsumed = false

/**
 * 取「启动时要打开的文件」（桌面端双击关联文件 / 命令行带路径）。
 *
 * **只应消费一次**：开发时热更新会重新挂载视图，重复消费会导致反复重新加载模型。
 * Web 端没有命令行参数，直接返回 null。
 */
export async function takeStartupModelPath() {
  if (!isTauri || startupPathConsumed) return null
  startupPathConsumed = true
  try {
    const backend = await loadTauriBackend()
    const path = await backend.startupModelPath()
    return typeof path === 'string' && path ? path : null
  } catch (error) {
    console.warn('[platform] 读取启动参数失败', error)
    return null
  }
}

/**
 * 订阅「第二个实例带来的打开请求」（桌面端）：单实例插件拦下重复启动后由 Rust 转发。
 * @param {(filePath: string) => void} handler
 * @returns {Promise<Function>} 取消订阅函数
 */
export async function subscribeOpenRequest(handler) {
  if (!isTauri) return () => {}
  try {
    const backend = await loadTauriBackend()
    return await backend.subscribeOpenRequest(handler)
  } catch (error) {
    console.warn('[platform] 订阅打开请求失败', error)
    return () => {}
  }
}
