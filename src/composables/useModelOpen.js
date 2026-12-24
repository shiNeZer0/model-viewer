/**
 * 「打开模型」的编排逻辑：取来源 → 授权（桌面）→ 加载 → 上屏 → 记录。
 *
 * 组件只负责触发与展示；平台差异（系统对话框 vs file input、asset 协议 vs blob URL）
 * 全部由 src/platform 承担，这里只处理两端的共同流程。
 */

import { ElMessage, ElMessageBox } from 'element-plus'

import { describeLargeFileConfirm, shouldConfirmLargeFile } from '../core/fileSizeGuard.js'
import { describeRetryOutcome } from '../core/missingResources.js'
import { LoadCancelledError, createLoadToken, loadModel } from '../core/three/ModelLoader.js'
import { collectModelStats } from '../core/three/stats.js'
import {
  capabilities,
  describeError,
  ensureLocalPathConverter,
  grantModelDirectory,
  isTauri,
  openModelAtPath,
  openModelSources,
  subscribeModelDrop,
} from '../platform/index.js'
import { touchRecentFile } from '../platform/storage/index.js'
import { useDisplayStore } from '../stores/displayStore.js'
import { useModelStore } from '../stores/modelStore.js'
import { useRecentStore } from '../stores/recentStore.js'
import { useSettingsStore } from '../stores/settingsStore.js'
import { logFrontend } from '../utils/logger.js'

/**
 * @param {import('vue').ShallowRef} engineRef useViewerEngine() 返回的引擎引用
 */
export function useModelOpen(engineRef) {
  const model = useModelStore()
  const settings = useSettingsStore()
  const display = useDisplayStore()
  const recent = useRecentStore()

  let currentToken = null
  /** 当前打开的来源句柄（Web 端持有 blob URL，需要在替换时释放） */
  let currentHandle = null

  /** 取消加载：three 的 loader 无法中断网络请求，这里只丢弃其结果 */
  function cancelLoading() {
    if (!currentToken) return
    currentToken.cancel()
    currentToken = null
    model.reset()
    ElMessage.info('已取消加载')
  }

  async function recordRecent(source) {
    try {
      await touchRecentFile({
        filePath: source.id,
        fileName: source.name,
        formatId: source.loadFormatId,
        sizeBytes: source.sizeBytes,
      })
      // 写成功后再刷新列表：新记录立刻出现、被重开的条目移到最前
      await recent.refresh()
    } catch (error) {
      // 最近文件只是便利功能，写失败不能影响查看模型；但要留下痕迹便于排查
      logFrontend('warn', 'useModelOpen', '写入最近文件失败', error)
    }
  }

  /**
   * 超大文件的事前确认（设计文档 §8 #5）。
   *
   * 返回 true = 继续打开；false = 用户取消（调用方应就此收手，不要把状态改到 loading）。
   *
   * 放在**进入 loading 之前**：此时界面还是上一个模型/空态，取消的代价最小；
   * 一旦 beginLoading 已经开始，用户取消后还得回滚状态，反而更容易留下半截界面。
   */
  async function confirmLargeFile(source) {
    if (!shouldConfirmLargeFile(source?.sizeBytes, settings.warnFileSizeMB)) return true
    try {
      await ElMessageBox.confirm(
        describeLargeFileConfirm({
          fileName: source.name,
          sizeBytes: source.sizeBytes,
          warnFileSizeMB: settings.warnFileSizeMB,
        }).message,
        '文件较大',
        {
          type: 'warning',
          confirmButtonText: '继续打开',
          cancelButtonText: '取消',
          // 关掉"点遮罩即关闭"：这类确认是有后果的选择，误触退出不如要求明确点取消
          closeOnClickModal: false,
        },
      )
      return true
    } catch {
      // ElMessageBox 取消时会 reject：这不是错误，只是用户选择不打开
      ElMessage.info('已取消打开大文件')
      return false
    }
  }

  /**
   * 加载并上屏一个来源。
   *
   * @returns {Promise<boolean>} true = 这次打开**确实开始了**（已进入 loading，
   *   调用方可以据此换手 blob 句柄）；false = 没开始（引擎未就绪 / 用户在确认处取消）。
   *   注意"加载失败"仍返回 true —— 那已经是一次真实的打开尝试，该换的手要继续换。
   */
  async function openSource(source) {
    const engine = engineRef.value
    if (!engine) {
      ElMessage.error('渲染器尚未就绪，请稍后重试')
      return false
    }

    // 大文件先问一句再动状态：取消时当前模型与所有面板都保持原样
    if (!(await confirmLargeFile(source))) return false

    // 同一时刻只允许一个加载在途：新的加载会让旧的结果作废
    currentToken?.cancel()
    const token = createLoadToken()
    currentToken = token

    model.beginLoading({ path: source.id, fileName: source.name, formatId: source.loadFormatId })
    model.setSizeBytes(source.sizeBytes)
    for (const warning of source.warnings) model.addWarning(warning)

    const startedAt = performance.now()

    try {
      // 桌面端：贴图若写成绝对路径（MTL 的 map_Kd 等），需要这个同步转换器把请求改写到 asset 协议
      const toAssetUrl = await ensureLocalPathConverter()
      // 到这里加载已经真的开始了：即使随后被取消，新句柄也该由调用方接管
      if (token.cancelled) return true

      const result = await loadModel({
        url: source.url,
        formatId: source.loadFormatId,
        assetMap: source.assetMap,
        toAssetUrl,
        renderer: engine.renderer,
        token,
        onProgress: (event) => model.setProgress(event),
        onResourceError: (resourceUrl) => model.addMissingResource(resourceUrl),
      })
      if (token.cancelled) return true

      // 上屏（引擎内部会释放上一个模型的 GPU 资源）+ 统计
      const { disposal, shadeWarnings, bones } = engine.setModel(result.root, {
        fit: true,
        // 动画片段交给引擎建 AnimationMixer（有动画才会创建控制器）
        animations: result.animations,
        // 轴向修正需要知道格式（3MF 自动按 Z-up 处理）
        formatId: source.loadFormatId,
      })
      /*
       * 纯骨骼 / 全空模型的解释性提示。
       *
       * 这两类文件原本的表现都是「打开一片空白」，用户无法判断是文件坏了还是软件不支持。
       * 引擎已经自动把骨架画出来（boneOnly），这里把原因与可做的动作说清楚。
       */
      if (bones?.boneOnly) {
        model.addWarning(
          `该文件不含任何网格，只有 ${bones.boneCount} 根骨骼：已自动显示骨架（可在「显示」页关闭）。` +
            '如果是导出时漏带了网格，请回到建模软件重新导出。',
        )
      } else if (bones?.empty && !result.animations.length) {
        model.addWarning('该文件里没有可显示的几何体，也没有骨骼或动画数据。')
      }
      /*
       * 引擎可能**自行打开**了骨架显示（纯骨骼模型必须如此，否则画面空白）。
       * 那是引擎侧的权威状态，必须回写到 store，否则面板开关显示"关"、画面里却有骨架，
       * 用户点一下会变成"关→关"的无效操作。用 persist:false：这是本次加载派生的状态，
       * 不该覆盖用户平时对「骨架显示」的偏好。
       */
      if (bones?.boneOnly && bones.shown && !display.showBones) {
        await display.update('showBones', true, { persist: false })
      }
      const stats = collectModelStats(result.root, { animationCount: result.animations.length })
      model.setReady({ root: result.root, stats })
      // 入场动画在"上屏 + 状态就绪"之后才播：此时加载遮罩已开始移除，动画全程可见。
      // 即使它被跳过（系统「减少动效」/位姿不可用），setModel 的瞬时适配也已把相机摆正。
      engine.playEntranceAnimation()
      // loader 侧产生的提示（缺 MTL、3MF 单位说明、FBX 的降级告警等）一并展示
      for (const warning of result.warnings ?? []) model.addWarning(warning)
      /*
       * 文件自己声明的单位（目前只有 FBX 会声明）：预选「模型单位」。
       * 这是"尺寸明显不对"最常见的根因 —— 导出器按厘米/毫米写数值，界面却按米读。
       * 只在文件确实声明且能识别时才动；识别不出来就保持用户原来的选择。
       */
      if (result.meta?.sourceUnit) {
        await display.update('sourceUnit', result.meta.sourceUnit)
      }
      // 着色模式相关的提示（如「模型过大已跳过线框」）交给显示面板展示
      if (shadeWarnings?.length) display.setNotes(shadeWarnings)

      if (disposal) {
        console.info('[useModelOpen] 切换模型时释放了上一个模型的资源', disposal)
      }

      ElMessage.success(`${source.name} 加载完成（${Math.round(performance.now() - startedAt)} ms）`)
      void recordRecent(source)
      return true
    } catch (error) {
      if (error instanceof LoadCancelledError) {
        model.reset()
        return true
      }
      const message = describeError(error)
      model.setError(message)
      ElMessage.error(message)
      return true
    } finally {
      if (currentToken === token) currentToken = null
    }
  }

  /**
   * 打开一组来源。
   * 新来源的 blob URL 要等新模型上屏后再释放旧的，避免切换期间旧模型引用失效。
   *
   * **用户在大文件确认处取消时不能换手**：此时界面上仍是旧模型，而 Web 端的旧模型
   * 正靠 `currentHandle` 持有的 blob URL 存活。若照旧把 `previousHandle.dispose()`
   * 执行下去，旧模型的贴图会当场失效 —— 表现为"取消打开大文件，结果现有模型花掉"。
   */
  async function openFromSources(handle) {
    const sources = handle?.sources ?? []
    if (!sources.length) {
      ElMessage.error('所选文件中没有受支持的三维模型格式')
      handle?.dispose?.()
      return
    }

    const [first, ...rest] = sources
    if (rest.length) {
      ElMessage.info(`${capabilities.runtimeLabel}：一次只打开一个模型，已忽略其余 ${rest.length} 个文件`)
    }

    const previousHandle = currentHandle
    // 先只把 handle 记成"待定"：openSource 明确开始加载后才真正换手
    const started = await openSource(first)
    if (!started) {
      // 取消了：新 handle 的 blob 用不上，就地释放；旧 handle 与当前模型原样保留
      handle?.dispose?.()
      return
    }
    currentHandle = handle
    previousHandle?.dispose?.()
  }

  /** 打开模型：桌面端弹系统对话框，Web 端弹文件选择框 */
  async function openViaDialog() {
    try {
      const handle = await openModelSources({ grantMode: settings.grantMode })
      await openFromSources(handle)
    } catch (error) {
      ElMessage.error(describeError(error))
    }
  }

  /**
   * 订阅拖放：桌面端走原生事件（绝对路径），Web 端走 HTML5 drop（File 对象）。
   * @param {HTMLElement|null} target HTML5 拖放目标（桌面端忽略）
   * @returns {Promise<Function>} 取消订阅函数
   */
  async function registerDropTarget(target = null) {
    try {
      return await subscribeModelDrop(target, async (handle) => {
        await openFromSources(handle)
      })
    } catch (error) {
      // 拖放订阅失败会让"拖文件进窗口"整个失效，且用户看不到任何提示 —— 必须留痕
      logFrontend('error', 'useModelOpen', '订阅拖放事件失败（拖入文件将无反应）', error)
      return () => {}
    }
  }

  /**
   * 按路径打开（桌面端）。三种来源共用：最近文件重开、启动时双击关联文件、第二个实例带来的文件。
   *
   * 关键点：**不能复用上次的内存授权** —— asset 协议 scope 只活在当前进程里，
   * 按路径打开时必须对父目录重新走一遍 allow_asset_paths（openModelAtPath 内部完成）。
   * 路径已失效（文件被移动/删除/改名）时给出提示。
   *
   * @param {string} filePath
   * @param {{source?: 'recent'|'startup'}} [options] 仅影响提示措辞
   */
  async function openPath(filePath, { source = 'recent' } = {}) {
    if (!filePath) return
    try {
      const handle = await openModelAtPath(filePath, { grantMode: settings.grantMode })
      await openFromSources(handle)
    } catch (error) {
      const hint = source === 'recent' ? '｜该记录可能已失效，可从最近列表中移除' : ''
      ElMessage.error(`${describeError(error)}${hint}`)
    }
  }

  /**
   * 外部资源缺失后的「一步重试」（设计文档 §8 #3）。
   *
   * 流程：补授权模型所在目录（`parent-recursive`）→ 重新打开同一个文件。
   *
   * 为什么必须**重开**而不是就地补加载：缺失资源清单是 loader 在加载过程中收集的，
   * 已经上屏的模型其材质早已按"缺贴图"降级；就地补不会让这些材质恢复，
   * 只有重走一遍加载才有意义。
   *
   * 为什么要**单独**补授权而不是复用 `settings.grantMode`：用户当初可能特意选了
   * 「仅文件本身」，而这次的目的正是把目录补上 —— 跟着旧口径走等于什么都没做。
   *
   * @returns {Promise<{granted: boolean, remaining?: number}>} 供 UI 决定提示
   */
  async function retryMissingResources() {
    // Web 预览拿不到绝对路径，也没有"补授权"这个概念
    if (!isTauri || !model.filePath) {
      const outcome = describeRetryOutcome({ granted: false, code: 'REOPEN_UNSUPPORTED' })
      ElMessage({ type: outcome.type, message: outcome.message, duration: 6000 })
      return { granted: false }
    }

    const result = await grantModelDirectory(model.filePath)
    if (!result.granted) {
      const outcome = describeRetryOutcome(result)
      ElMessage({ type: outcome.type, message: outcome.message, duration: 6000 })
      return { granted: false }
    }

    try {
      const handle = await openModelAtPath(model.filePath)
      await openFromSources(handle)
    } catch (error) {
      ElMessage.error(describeError(error))
      return { granted: true }
    }

    // 重新加载之后才看得到真实结果：仍有缺失说明资源不在该目录下
    const remaining = model.missingResources.length
    const outcome = describeRetryOutcome({ granted: true, remaining })
    ElMessage({ type: outcome.type, message: outcome.message, duration: 6000 })
    return { granted: true, remaining }
  }

  /**
   * 适配视图：把相机拉到能完整看到模型的距离。
   *
   * 用平滑过渡，与「重置视图」和层级树「聚焦」保持一致 —— 这三者都是**用户主动**的
   * 视角跳转（加载模型那条路径走的是 setModel 内部的 fitToObject，保持瞬时，不受这里影响）。
   *
   * 第一个参数必须显式传 `undefined` 占位：`fitToObject(object = currentRoot, options)` 的
   * 默认值只在实参为 undefined 时生效，传 null 会被它当成"没有对象"直接返回。
   */
  function fitView() {
    engineRef.value?.fitToObject(undefined, { animate: true })
  }

  return {
    openViaDialog,
    openPath,
    registerDropTarget,
    cancelLoading,
    fitView,
    retryMissingResources,
  }
}
