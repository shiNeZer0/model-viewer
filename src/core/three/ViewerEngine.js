/**
 * Three.js 渲染引擎封装（纯 JS 类，刻意不放进 Vue 响应式系统）。
 *
 * M1 起它同时承担：渲染循环与空闲停渲染、相机控制与视图预设、着色模式、
 * 背景/网格/坐标轴、后处理（色调映射/曝光/饱和度）。所有可测的算法都抽到了
 * 独立模块（viewPresets / shadeModes / postfx / idlePolicy / stage），这里只做编排。
 */

import {
  DirectionalLight,
  EquirectangularReflectionMapping,
  HemisphereLight,
  Sphere,
  Vector2,
  Vector3,
} from 'three'

import { resolveExportRatio } from '../screenshot.js'
import { BoneOverlay, analyzeModel, measureModelBox } from './boneGizmos.js'
import { BoundingBoxOverlay } from './boundingBox.js'
import { AnimationController, MAX_FRAME_DELTA } from './animation.js'
import {
  CameraTween,
  DEFAULT_TWEEN_MS,
  ENTRANCE_LIFT_FACTOR,
  ENTRANCE_START_FACTOR,
  ENTRANCE_TWEEN_MS,
  computeEntranceStartPose,
  normalizePose,
} from './cameraTween.js'
import { disposeObject3D } from './disposal.js'
import { createRenderPipeline } from './enginePipeline.js'
import { bindActivityEvents, unbindActivityEvents } from './engineEvents.js'
import { createEngineLoop, disposeEngineLoop } from './engineLoop.js'
import {
  EnvironmentManager,
  environmentTextureName,
  loadEquirectangularTexture,
  resolveEnvironmentTextureUrl,
  shouldApplyLoadedTexture,
} from './environment.js'
import { buildHierarchy } from './hierarchy.js'
import { DEFAULT_IDLE_MS, hasContinuousWork } from './idlePolicy.js'
import {
  LightingRig,
  createDefaultLightingState,
  enableModelShadows,
  normalizeLightingState,
} from './lighting.js'
import { LightGizmos } from './lightGizmos.js'
import { ModelPlacement } from './modelPlacement.js'
import { ModelOrientation } from './orientation.js'
import {
  DEFAULT_MAX_PIXEL_RATIO,
  resolveAntialias,
  resolvePixelRatioLimit,
  resolvePostFxSamples,
} from './perfMode.js'
import { PostFx, normalizePostFxSettings } from './postfx.js'
import { DEFAULT_SHADE_MODE, ShadeController, hidesSolid } from './shadeModes.js'
import {
  DEFAULT_BACKGROUND_COLOR,
  DEFAULT_BACKGROUND_MODE,
  DEFAULT_GRADIENT_BOTTOM,
  DEFAULT_GRADIENT_TOP,
  Stage,
} from './stage.js'
import { DEFAULT_DISPLAY_UNIT, DEFAULT_SOURCE_UNIT } from './units.js'
import { DEFAULT_VIEW_PRESET, computeCameraPlacement } from './viewPresets.js'
import { applyVisibility, captureVisibility } from './visibility.js'

const FPS_SAMPLE_INTERVAL_MS = 500

export class ViewerEngine {
  constructor(container, options = {}) {
    if (!container) throw new Error('ViewerEngine 需要一个容器元素')

    this.container = container
    this.maxPixelRatio = options.maxPixelRatio ?? DEFAULT_MAX_PIXEL_RATIO
    /** 低性能模式（画质档位，见 perfMode.js）：默认关 —— 它换掉默认观感，必须由用户显式选择 */
    this.lowPerformance = Boolean(options.lowPerformance)
    this.onFps = options.onFps
    this.onContextLost = options.onContextLost
    /*
     * 动画状态回写回调（UI 用它驱动时间轴）。
     * 消费处写的是 `this.onAnimationTick?.()` —— 可选链让"忘了在这里接上"**静默无感**：
     * 播放期间不再有任何一帧回写，表现就是"动画在放、时间轴不动"。
     * 任何一个 onXxx 回调新增后都必须在这里登记。
     */
    this.onAnimationTick = options.onAnimationTick

    this.currentRoot = null
    this.shadeController = null
    /** 当前模型的摆放控制器（居中/贴地），随模型切换而重建 */
    this.placement = null
    /** 当前模型的轴向修正器：记住模型自带姿态，用户切换 upAxis 时从原始值重算 */
    this.orientation = null
    /** 当前模型的格式 id（auto 模式判断是否按 Z-up 处理时要用） */
    this.formatId = ''
    /** 最近一次 fitToObject 算出的相机目标位姿 —— 模型入场动画的终点（见 playEntranceAnimation） */
    this.lastCameraDestination = null
    /** 用户通过层级树手动设置的可见性（覆盖模型原始值） */
    this.visibilityOverrides = new Map()
    /** 模型自带的原始可见性 */
    this.originalVisibility = new Map()
    /** 层级数据（纯数据树 + id→对象 映射，映射不进响应式） */
    this.hierarchy = { nodes: [], nodeById: new Map(), count: 0, truncated: false }
    /** 边界框标注（M2） */
    this.bbox = null
    /**
     * 骨架显示（纯骨骼模型的关键补丁）：
     * 只含骨骼的文件既没有任何几何体、`Box3.setFromObject` 也是空盒，
     * 不额外画点东西出来，视口就是一片空白。
     */
    this.bones = null
    /** 当前模型的骨骼分析结果（boneCount / boneOnly / empty），供提示与 UI 使用 */
    this.modelBones = { boneCount: 0, hasBones: false, hasGeometry: false, boneOnly: false, empty: false }
    /** 动画控制器（M4）：只有带动画的模型才创建 */
    this.animation = null
    /**
     * 骨架已经同步到的姿势版本号（见 syncBonesToPose）。
     * 初值 -1 而不是 0：控制器新建时 poseRevision 为 0，首次同步必须被判为"有变化"。
     */
    this.lastBonePoseRevision = -1
    /** 上一帧时间戳（用于把帧间隔喂给动画，并夹取上限防空闲唤醒后跳帧） */
    this.lastFrameTime = 0
    this.lastDisposal = null
    this.lastBox = null
    /** 最近一次模型的包围球（缓存它，避免相机移动时每帧重算 Box3.setFromObject） */
    this.lastSphere = null
    /** 上一次写给景深通道的对焦距离，用于跳过无意义的重复写入 */
    this.lastFocusDistance = null
    this.lastPresetId = DEFAULT_VIEW_PRESET
    this.animationPlaying = false
    /** 相机平滑过渡（视角切换用，见 cameraTween.js） */
    this.cameraTween = new CameraTween()
    this.disposed = false
    /**
     * WebGL 上下文是否处于丢失状态。
     * 丢失期间必须停渲染：GL 调用都变成静默无效操作，继续跑只会空转并污染
     * `renderedFrames`（详见 renderFrame 与 engineEvents.js 的注释）。
     */
    this.contextLost = false
    this.fps = 0
    this.onRenderError = options.onRenderError
    /** 渲染失败信息（非空表示画面可能不完整，UI 需要展示） */
    this.renderError = null
    /** 成功渲染的帧数：0 表示渲染循环从未真正出图，是排障的关键指标 */
    this.renderedFrames = 0

    const postFxSettings = normalizePostFxSettings(options)

    /** 当前显示设置（由 UI 通过 applyDisplaySettings 同步） */
    this.display = {
      shadingMode: DEFAULT_SHADE_MODE,
      background: DEFAULT_BACKGROUND_MODE,
      backgroundColor: DEFAULT_BACKGROUND_COLOR,
      gradientTop: DEFAULT_GRADIENT_TOP,
      gradientBottom: DEFAULT_GRADIENT_BOTTOM,
      // 默认显示坐标轴、不显示网格（对齐 M0 观感）
      showGrid: options.showGrid ?? false,
      showAxes: options.showAxes ?? true,
      // 模型摆放：默认居中到世界原点并把底部贴到地面
      centerModel: options.centerModel ?? true,
      alignToGround: options.alignToGround ?? true,
      // M2：边界框标注与单位
      showBoundingBox: options.showBoundingBox ?? false,
      // 骨架显示：默认关，但纯骨骼模型会在 setModel 里自动打开（否则画面一片空白）
      showBones: options.showBones ?? false,
      // 光源可视化（默认关：它是调光时的辅助，不该默认出现在查看器里）
      showLightGizmos: options.showLightGizmos ?? false,
      // 阴影（只作用于主光）。默认开：模型贴地却没有影子会显得"飘"
      showShadow: options.showShadow ?? true,
      sourceUnit: options.sourceUnit ?? DEFAULT_SOURCE_UNIT,
      displayUnit: options.displayUnit ?? DEFAULT_DISPLAY_UNIT,
      toneMapping: postFxSettings.toneMapping,
      exposure: postFxSettings.exposure,
      saturation: postFxSettings.saturation,
      postFxEnabled: postFxSettings.enabled,
      idleMs: options.idleMs ?? DEFAULT_IDLE_MS,
    }

    /*
     * WebGL 管线（渲染器 / 场景 / 相机 / 控制器 / CSS2D 覆盖层 / 后处理）整体装配见
     * enginePipeline.js —— 这里只留一行，构造函数才不至于被两百行接线淹没。
     *
     * 注意 antialias 与 postFx.samples 都是**构造期定死、运行时改不了**的参数，
     * 因此必须在读 display 之前就把 lowPerformance 定下来（上面已经定了）。
     */
    createRenderPipeline(this)

    // M3：三点光源装置接管照明（主光/补光/轮廓光 + 半球环境光）；
    // 环境贴图由 EnvironmentManager 生成（程序化渐变 / RoomEnvironment / 导入的 HDR）
    this.lightingRig = new LightingRig(this.scene)
    this.environment = new EnvironmentManager(this.renderer, this.scene)
    this.lightingState = createDefaultLightingState()

    this.stage = new Stage(this.scene)
    this.stage.setBackground({
      mode: this.display.background,
      color: this.display.backgroundColor,
      gradientTop: this.display.gradientTop,
      gradientBottom: this.display.gradientBottom,
    })
    this.stage.setHelpers({
      showGrid: this.display.showGrid,
      showAxes: this.display.showAxes,
      showShadow: this.display.showShadow,
    })

    // M2：边界框与尺寸标注（CSS2D 标签复用引擎里的 CSS2D 渲染层）
    this.bbox = new BoundingBoxOverlay(this.scene)

    // 骨架显示：把骨骼画成线段 + 关节标记（初始可见性跟着显示设置走）
    this.bones = new BoneOverlay(this.scene)
    this.bones.setVisible(this.display.showBones)

    // 光源可视化：把三盏灯的位置/朝向/颜色画出来（初始可见性跟着显示设置走）
    this.lightGizmos = new LightGizmos(this.scene)
    this.lightGizmos.setVisible(this.display.showLightGizmos)

    // M3：应用初始光照（默认影棚预设），保证首屏就有正确的打光
    this.applyLighting(this.lightingState)

    /*
     * 阴影开关必须在构造时同步一次。
     * 只在 applyDisplaySettings 里按"与上次相比变了没有"来同步是不够的：初始值与默认值相同，
     * 首次调用不会触发，结果就是"配置了一切却完全没有影子"（这个坑已经踩过一次）。
     */
    this.lightingRig.setShadowEnabled(this.display.showShadow)

    // 渲染循环 / 空闲策略 / FPS 基准 / 尺寸观察见 engineLoop.js
    createEngineLoop(this)

    // 画布事件（上下文丢失 / 用户输入唤醒）见 engineEvents.js
    bindActivityEvents(this)

    this.noteActivity()
  }

  /* ------------------------------- 渲染循环 ------------------------------- */

  noteActivity() {
    // 构造期（this.loop 还没建立）或已销毁时调用都必须是安全的：
    // 这个函数会被 controls 的 change 事件、ResizeObserver、设置变更多处触发。
    if (this.disposed || !this.loop) return
    this.idle.noteActivity(performance.now())
    this.start()
  }

  start() {
    if (this.disposed) return
    this.loop.start()
  }

  stop() {
    this.loop.stop()
  }

  get isRunning() {
    return this.loop.running
  }

  /**
   * 每帧的调度决策：只有「相机在动 ∪ 有持续工作 ∪ 仍处于活动窗口」才继续排帧，
   * 否则不再排帧，让循环自然停下（rAF 归零、CPU 占用为 0）。
   */
  onFrame() {
    const now = performance.now()
    // 帧间隔夹取上限：从空闲状态唤醒时 delta 可能很大，直接喂 mixer 会跳帧
    const delta = this.lastFrameTime
      ? Math.min((now - this.lastFrameTime) / 1000, MAX_FRAME_DELTA)
      : 0
    this.lastFrameTime = now

    /*
     * 顺序很关键：先推进相机补间（它直接写 camera.position / controls.target），
     * 再调 controls.update() —— 后者每帧从"当前相机位置 - target"重算球坐标，
     * 阻尼增量为 0 时不会覆盖我们刚写入的位姿。反过来写就会被 controls 抹掉。
     */
    const cameraMoving = this.advanceCameraTween(delta * 1000)

    // 补间期间暂停转盘：两者都在改相机，同时生效会让相机"到不了目标视角"
    const autoRotateEnabled = this.controls.autoRotate
    if (cameraMoving) this.controls.autoRotate = false
    const controlsChanged = this.controls.update()
    if (cameraMoving) this.controls.autoRotate = autoRotateEnabled

    // 动画推进：只有播放中才真正改变姿势；同时把状态回写给 UI
    const animationState = this.updateAnimation(delta)
    this.animationPlaying = Boolean(animationState?.playing)

    const continuous = hasContinuousWork({
      autoRotate: this.controls.autoRotate,
      animationPlaying: this.animationPlaying,
      cameraMoving,
    })

    // 相机一动，景深的对焦距离就变了（内部有阈值去抖，不会每帧都改写 uniform）
    if (controlsChanged || cameraMoving) this.syncCameraDistance()

    if (!controlsChanged && !continuous && !this.idle.shouldRender(now)) return

    this.renderFrame()
    // 继续排帧；若期间进入空闲，下一帧的决策会再次把它停掉
    this.loop.start()
  }

  /* --------------------------- 后处理通道 --------------------------- */

  /**
   * 设置某个后处理通道的开关与参数（UI → 引擎的唯一入口）。
   *
   * 低性能模式在这里**压制**「重」通道：UI 的开关仍照常保存，但实际渲染关闭，
   * 同时把被压制的通道记进 PostFx.suppressedHeavy —— 退出低性能模式时只恢复这些通道，
   * 用户本来就关着的泛光 / 景深不会被误开。
   */
  setPostFxChannel(id, { enabled, settings } = {}) {
    const state = this.postFx.channels.get(id)
    if (!state) return false

    if (settings) this.postFx.setChannelSettings(id, settings)
    if (enabled !== undefined) {
      if (this.lowPerformance && state.definition.heavy) {
        // 低性能模式：用户意图仍保存在 store，但实际渲染保持关闭；记住被压制的通道以便退出时只恢复它们
        if (enabled) {
          this.postFx.suppressChannel(id)
        } else {
          this.postFx.unsuppressChannel(id)
          this.postFx.setChannelEnabled(id, false)
        }
      } else {
        this.postFx.unsuppressChannel(id)
        this.postFx.setChannelEnabled(id, enabled)
      }
    }
    this.noteActivity()
    return true
  }

  /** 通道当前状态（UI 回显与排障用） */
  getPostFxChannels() {
    return this.postFx.describeChannels()
  }

  /* --------------------------- 相机平滑过渡 --------------------------- */

  /**
   * 系统级「减少动效」偏好。
   * 这类偏好下相机直接落位：动画对前庭敏感人群是负面体验，也违背用户显式设置。
   */
  prefersReducedMotion() {
    return Boolean(
      typeof window !== 'undefined' &&
        typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    )
  }

  /** 把补间算出的位姿写给相机与控制器 */
  applyCameraPose({ position, target }) {
    this.camera.position.set(position[0], position[1], position[2])
    this.controls.target.set(target[0], target[1], target[2])
  }

  /** 每帧推进补间，返回本帧相机是否仍在移动 */
  advanceCameraTween(deltaMs) {
    if (!this.cameraTween.active) return false
    const sample = this.cameraTween.update(deltaMs)
    if (!sample) return false

    this.applyCameraPose(sample)
    // 收尾后仍然记一次活动：让最后一帧稳稳画出来，而不是刚好在空闲边界上被丢掉
    if (sample.done) this.noteActivity()
    return this.cameraTween.active
  }

  /**
   * 启动一段相机补间（视角切换与模型入场共用）。
   *
   * 把"唤醒循环 + 清帧时间基准"收在这一处：两者都是补间能正常播放的前提，
   * 分开写迟早会漏掉一处（曾经踩过"命令改了状态但没有帧渲染"的坑）。
   * @returns {boolean} 是否真的进入动画状态（起点终点相同则为 false）
   */
  startCameraTween({ from, to }, { durationMs }) {
    if (!this.cameraTween.start({ from, to }, { durationMs })) return false

    /*
     * 清掉帧时间基准：从空闲唤醒时第一帧的 delta 会被夹到 MAX_FRAME_DELTA（100ms），
     * 对 320ms 的补间等于"起步就跳掉近 1/3"，看起来像卡了一下。清空后第一帧 delta=0。
     */
    this.lastFrameTime = 0
    // 视角多由面板/快捷键触发（加载也可能已超过 idleMs），循环当时往往是停的，必须自己唤醒
    this.noteActivity()
    return true
  }

  /**
   * 平滑移动到目标位姿（视角切换用）。
   * @returns {boolean} 是否真的启动了动画（false = 已瞬时落位：起点终点相同 / 减少动效 / 位姿非法）
   */
  animateCameraTo(pose, { durationMs = DEFAULT_TWEEN_MS } = {}) {
    const destination = normalizePose(pose)
    if (!destination) return false

    const applyInstantly = () => {
      this.applyCameraPose(destination)
      this.controls.update()
      this.noteActivity()
    }

    if (this.prefersReducedMotion()) {
      applyInstantly()
      return false
    }

    const started = this.startCameraTween(
      {
        from: { position: this.camera.position.toArray(), target: this.controls.target.toArray() },
        to: destination,
      },
      { durationMs },
    )
    if (!started) applyInstantly()
    return started
  }

  /**
   * 模型入场动画：从"更远、略高处的同一视角"平滑推到最近一次适配好的位姿。
   *
   * 起点由**终点**推导（见 computeEntranceStartPose），因此与"上一个相机停在哪"无关，
   * 每次加载的表现一致。返回 false 表示没播（无模型 / 无已适配位姿 / 系统「减少动效」），
   * 此时相机保持在 setModel 已瞬时摆好的适配位姿上，不会出现半个动画。
   */
  playEntranceAnimation({ durationMs = ENTRANCE_TWEEN_MS } = {}) {
    if (this.disposed || !this.currentRoot || !this.lastCameraDestination) return false
    if (this.prefersReducedMotion()) return false

    const from = computeEntranceStartPose(this.lastCameraDestination, {
      factor: ENTRANCE_START_FACTOR,
      lift: ENTRANCE_LIFT_FACTOR,
    })
    if (!from) return false

    return this.startCameraTween({ from, to: this.lastCameraDestination }, { durationMs })
  }

  /** 打断补间（用户接管相机 / 模型被替换），就停在当前位置 */
  cancelCameraTween() {
    if (!this.cameraTween.active) return false
    this.cameraTween.cancel()
    this.noteActivity()
    return true
  }

  /**
   * 推进动画并（节流地）把状态回写给 UI。
   * 节流原因：播放中每帧回写会让 Vue 每秒重渲染 60 次时间轴，纯属浪费；
   * 但"播放/暂停/片段切换/播完"这类离散变化必须立刻回写。
   */
  updateAnimation(delta = 0) {
    if (!this.animation) return null
    const state = this.animation.update(this.animation.playing ? delta : 0)
    this.syncBonesToPose()

    const now = performance.now()
    const discreteChanged =
      state.playing !== this.animationState?.playing ||
      state.finished !== this.animationState?.finished ||
      state.clipId !== this.animationState?.clipId

    // 100ms ≈ 10Hz，够时间轴平滑又不至于每帧触发 Vue 更新
    if (discreteChanged || now - (this.lastAnimationTickAt ?? 0) >= 100) {
      this.lastAnimationTickAt = now
      this.animationState = state
      this.onAnimationTick?.(state)
    }
    return state
  }

  /**
   * 把骨架叠加层同步到当前姿势。
   *
   * 骨架顶点是按**世界坐标**一次性写进缓冲的，所以只要节点姿态变了就得重算，
   * 否则骨架停在旧姿态、与动起来的模型完全对不上。
   *
   * 判据不能用 `animation.playing`：拖动时间轴、点停止、切换片段都是在**暂停状态**下
   * 靠 `mixer.update(0)` 立即改写姿态，那时 playing 已是 false —— 早期实现正是只判
   * playing，于是出现用户报障的两个现象：拖时间轴后骨骼不刷新、点停止后骨骼不刷新。
   *
   * 这里用 `animation.poseRevision`（单调递增的版本号）记录"已同步到哪一版姿势"，
   * 只在版本变化时重算：既覆盖了全部改写姿势的路径，又不会在暂停空转时逐帧白写
   * O(骨骼数) 的顶点缓冲。
   *
   * @param {boolean} [force] 忽略版本号强制重算（摆放/可见性变化时用）
   * @returns {boolean} 本次是否真的重算了骨骼
   */
  syncBonesToPose(force = false) {
    const revision = this.animation?.poseRevision ?? 0
    if (!force && revision === this.lastBonePoseRevision) return false
    this.lastBonePoseRevision = revision
    // 骨骼姿态变了 = 模型形状变了 → 阴影贴图必须跟着重渲
    this.markShadowDirty()
    this.bones?.update()
    return true
  }

  /** 用户操作后立即回写一次（不等节流） */
  emitAnimationState() {
    /*
     * 骨架必须在这里就对齐，不能等下一帧：
     * 拖动时间轴 / 点停止 / 切片段都走这条路径，它们已经在 pause 状态下改完了姿势，
     * 若拖到 idle 停帧之后（活动窗口外）才靠 onFrame 同步，骨架就要等下一次渲染才变。
     * syncBonesToPose 自带版本号短路，重复调用不会重复写缓冲。
     */
    this.syncBonesToPose()
    const state = this.getAnimationState()
    this.lastAnimationTickAt = performance.now()
    this.animationState = state
    this.onAnimationTick?.(state)
    /*
     * 必须显式唤醒渲染循环。
     * 引擎的 activity 监听只挂在 canvas 上（pointerdown/wheel/keydown…），
     * 而面板里的点击根本不经过 canvas；若循环已因空闲停掉，这里不唤醒就会出现
     * "点了播放/切了片段却毫无反应"——状态变了但没有任何一帧被渲染。
     */
    this.noteActivity()
    return state
  }

  /**
   * 渲染一帧。整帧用 try/catch 包住不是防御性编程的洁癖：
   * 抛在 rAF 回调里的异常不会冒泡到任何 UI，现象就是「画布全黑但界面一切正常」，
   * 极难排查。这里捕获后自动降级并把原因交给 UI 展示。
   */
  /** 标记「下一帧需要重渲阴影贴图」。只在内容真的变了时调（相机移动不需要） */
  markShadowDirty() {
    this.shadowNeedsUpdate = true
  }

  /**
   * 把「当前模型多大、相机离它多远」同步给依赖世界尺度的通道。
   *
   * GTAO 的遮蔽半径、景深的对焦距离都是**世界单位**：同一个 0.5 对 1cm 的零件和 100m 的
   * 建筑完全不是一回事。写死会让这些效果"换个模型就失效"，所以模型一变就重算。
   */
  syncSceneScale(box = this.lastBox) {
    if (!box || box.isEmpty?.()) {
      this.lastSphere = null
      return
    }
    this.lastSphere = box.getBoundingSphere(new Sphere())
    this.postFx.setChannelSettings('gtao', {
      sceneRadius: Math.max(this.lastSphere.radius, 1e-3),
    })
    this.lastFocusDistance = null
    this.syncCameraDistance()
  }

  /** 相机移动后更新景深对焦距离（带阈值，静止时完全不写） */
  syncCameraDistance() {
    const sphere = this.lastSphere
    if (!sphere) return false

    const distance = Math.max(this.camera.position.distanceTo(sphere.center), 1e-3)
    // 变化极小就不写：拖滑杆/轨道操作时每帧都改 uniform 纯属浪费
    if (this.lastFocusDistance !== null && Math.abs(distance - this.lastFocusDistance) < 1e-4) {
      return false
    }
    this.lastFocusDistance = distance
    this.postFx.setChannelSettings('dof', { focusDistance: distance })
    return true
  }

  renderFrame() {
    if (this.disposed) return
    /*
     * 上下文丢失期间**不要渲染也不要计数**。
     *
     * 为什么必须显式判：WebGL 规范规定上下文丢失后所有 GL 调用都是**静默的无效操作**，
     * `renderer.render()` 不会抛错、只是什么都不做。于是原来这里会继续
     * `renderedFrames += 1` 并每帧空转 —— 实测确认过：丢失窗口内帧数从 70 涨到 160。
     * 后果有两个：① `renderedFrames` 是排障关键指标（"0 表示从未出图"），空转会把它变成
     * 假数据；② 空闲策略之外持续空转白烧 CPU。
     */
    if (this.contextLost) return
    try {
      /*
       * 整帧开始前清零渲染统计（autoReset 已在构造函数里关掉，见那里的说明）。
       * 必须在这里而不是 render 之后：three 是在每次 render() **开始时**重置的，
       * 一帧内多次 render 会让后一次把前一次的数字冲掉。
       */
      this.renderer.info.reset()
      /*
       * autoUpdate 关掉后，three 只在 needsUpdate 为 true 的那一帧重渲 shadow map，
       * 渲完自动置回 false。所以这里只负责把"内容变了"的标记翻译成一次重渲。
       */
      if (this.shadowNeedsUpdate) {
        this.renderer.shadowMap.needsUpdate = true
        this.shadowNeedsUpdate = false
      }
      this.postFx.render()
      this.cssRenderer.render(this.scene, this.camera)
      this.renderedFrames += 1
      this.sampleFps()
    } catch (error) {
      this.handleRenderError(error)
    }
  }

  handleRenderError(error) {
    const message = error?.message ?? String(error)
    console.error('[ViewerEngine] 渲染失败', error)

    // 已经退化到直渲路径仍然失败 → 停止循环，避免每帧刷屏（用户可以再操作触发重试）
    if (!this.display.postFxEnabled) {
      this.stop()
      if (this.renderError?.level !== 'stopped') {
        this.renderError = { message, level: 'stopped' }
        this.onRenderError?.({ ...this.renderError, hint: '渲染已停止，请把控制台日志反馈给开发者' })
      }
      return
    }

    // 第一步降级：关掉后处理直渲（后处理是链路上变量最多的一环）
    this.display.postFxEnabled = false
    this.postFx.setEnabled(false)
    this.renderError = { message, level: 'postFx-disabled' }
    this.onRenderError?.({ ...this.renderError, hint: '已自动关闭后处理并改用直渲路径重试' })
    this.noteActivity()
  }

  /** 立即渲染一帧（截图、设置预览等一次性需求） */
  renderNow() {
    if (!this.loop.running) this.renderFrame()
    this.noteActivity()
  }

  /**
   * 截图：按导出倍数重渲一帧并立刻读回像素，返回 data URL（失败返回 null）。
   *
   * 两个"必须这么写"的理由：
   * 1. 渲染器没有开 `preserveDrawingBuffer`（开了会持续占用一份额外缓冲），
   *    浏览器可能在合成之后清空绘制缓冲区，因此「渲染」与「toDataURL」必须在**同一个同步任务**里完成；
   * 2. 通过临时调高像素比来提分辨率，后处理（EffectComposer）会一起按新尺寸出图，
   *    不必再写一条离屏读取逻辑——否则直渲与后处理两条路径很容易出图不一致。
   *
   * 注意：CSS2D 的尺寸标注、信息 HUD、动画控制条都是 DOM 覆盖层，**不会**出现在截图里
   * （截图是纯 3D 画面，这也是导出图片时通常期望的行为）。
   */
  captureImage({ scale = 2, type = 'image/png', quality, square = false } = {}) {
    if (this.disposed || !this.canvas) return null

    const width = Math.max(this.container.clientWidth, 1)
    const height = Math.max(this.container.clientHeight, 1)
    const baseRatio = Math.min(window.devicePixelRatio || 1, this.pixelRatioLimit)
    const exportRatio = resolveExportRatio({ baseRatio, scale, width, height })

    /*
     * 正方形取景（缩略图用）。
     *
     * 为什么不能"截宽图再等比塞进正方形"：视口通常是宽幅（例如 3440×1440），
     * 一张宽图按 contain 塞进正方形，只能按宽度铺满，上下必然留出两条背景色边 ——
     * 实测用户看到的就是"上下有很宽的给黑边"。
     *
     * 正确做法是**换一个正方形视锥再渲染**：把 camera.aspect 临时设成 1，
     * 渲染尺寸也按正方形（边长取短边，保证内容与屏幕上看到的一样多），
     * 这样出图本身就是正方形画面，不需要任何留边。
     *
     * 注意：这里改的是**临时**状态，finally 里必须还原（含 aspect 与投影矩阵）。
     */
    const squareSide = square ? Math.min(width, height) : 0
    const renderWidth = square ? squareSide : width
    const renderHeight = square ? squareSide : height
    const previousAspect = this.camera.aspect

    // 正方形取景时像素比按边长换算，避免小窗口下出图分辨率过低
    const squareRatio = square
      ? resolveExportRatio({
          baseRatio,
          scale,
          width: renderWidth,
          height: renderHeight,
        })
      : exportRatio

    try {
      if (square) {
        this.camera.aspect = 1
        this.camera.updateProjectionMatrix()
        this.renderer.setPixelRatio(squareRatio)
        this.renderer.setSize(renderWidth, renderHeight, false)
        this.postFx.setSize(renderWidth, renderHeight, squareRatio)
        this.cssRenderer.setSize(renderWidth, renderHeight)
      } else if (exportRatio !== baseRatio) {
        this.renderer.setPixelRatio(exportRatio)
        this.renderer.setSize(width, height, false)
        this.postFx.setSize(width, height, exportRatio)
      }
      this.renderFrame()
      const dataUrl = this.canvas.toDataURL(type, quality)
      console.info(
        `[ViewerEngine] 截图完成: ${renderWidth}×${renderHeight} @${square ? squareRatio : exportRatio}x` +
          `${square ? '（正方形取景）' : ''} → ${Math.round(dataUrl.length / 1024)} KB`,
      )
      return dataUrl
    } catch (error) {
      console.error('[ViewerEngine] 截图失败', error)
      return null
    } finally {
      // 恢复显示用的取景与像素比并立刻重绘：否则画布会停在导出分辨率上
      if (square) {
        this.camera.aspect = previousAspect
        this.camera.updateProjectionMatrix()
        // handleResize 有 lastResizeKey 短路，这里必须先清键，否则尺寸还原被挡住
        this.lastResizeKey = null
        this.handleResize()
        this.renderFrame()
      } else if (exportRatio !== baseRatio) {
        // 导出时像素比变了，但显示尺寸没变：handleResize 的短路键里包含像素比，
        // 必须清掉键，否则恢复被短路挡掉，渲染器会停留在导出倍率上（默认 2×）。
        this.lastResizeKey = null
        this.handleResize()
        this.renderFrame()
      }
      this.noteActivity()
    }
  }

  sampleFps() {
    this.fpsFrameCount += 1
    const now = performance.now()
    const elapsed = now - this.fpsSampleStart
    if (elapsed < FPS_SAMPLE_INTERVAL_MS) return
    this.fps = Math.round((this.fpsFrameCount * 1000) / elapsed)
    this.fpsSampleStart = now
    this.fpsFrameCount = 0
    this.onFps?.(this.fps)
  }

  /**
   * 暂停渲染与尺寸响应。配套 resume()。
   *
   * 用途：组件被 keep-alive 隐藏时调用（例如跳到设置页）。引擎此时**不销毁**（模型要留着），
   * 但画布已被移出文档，所以必须停掉循环并忽略尺寸上报。
   * @returns {boolean} 是否真的发生了变化
   */
  suspend() {
    if (this.disposed || this.suspended) return false
    this.suspended = true
    this.stop()
    return true
  }

  /**
   * 从隐藏中恢复：按真实尺寸重算一次，并唤醒渲染循环。
   * @returns {boolean} 是否真的发生了变化
   */
  resume() {
    if (this.disposed || !this.suspended) return false
    this.suspended = false
    // 隐藏期间尺寸是 0：不强制清键的话，这次重算会被 handleResize 的短路直接挡掉
    this.lastResizeKey = null
    this.handleResize()
    return true
  }

  handleResize() {
    if (this.disposed || this.suspended) return
    const width = Math.max(this.container.clientWidth, 1)
    const height = Math.max(this.container.clientHeight, 1)
    const pixelRatio = Math.min(window.devicePixelRatio || 1, this.pixelRatioLimit)

    // 尺寸与像素比都没变时直接返回：ResizeObserver 会对同一尺寸重复上报
    const resizeKey = `${width}x${height}@${pixelRatio}`
    if (resizeKey === this.lastResizeKey) {
      this.noteActivity()
      return
    }
    this.lastResizeKey = resizeKey

    this.camera.aspect = width / height
    this.camera.updateProjectionMatrix()

    this.renderer.setPixelRatio(pixelRatio)
    // updateStyle=false：画布尺寸交给 CSS（100%/100%），避免内联样式与布局打架
    this.renderer.setSize(width, height, false)
    this.cssRenderer.setSize(width, height)
    this.postFx.setSize(width, height, pixelRatio)

    this.noteActivity()
  }

  setMaxPixelRatio(maxPixelRatio) {
    if (Number.isFinite(maxPixelRatio) && maxPixelRatio > 0) this.maxPixelRatio = maxPixelRatio
    this.handleResize()
  }

  /** 当前**生效**的像素比上限（低性能模式下恒为 1，与用户设置无关，见 perfMode.js） */
  get pixelRatioLimit() {
    return resolvePixelRatioLimit({
      lowPerformance: this.lowPerformance,
      maxPixelRatio: this.maxPixelRatio,
    })
  }

  /**
   * 切换低性能模式：像素比降到 1 + 关掉 MSAA。
   *
   * 一个必须说清楚的边界：`antialias` 是 WebGLRenderer 的构造参数，运行时改不了，
   * 它已在建引擎时按当时的档位定下 —— 所以切换后**直渲路径的抗锯齿要到下次创建引擎
   * 才完全生效**，像素比与 MSAA 两项是立即生效的。
   * @returns {boolean} 档位是否真的发生了变化（未变化时不白重建一遍后处理缓冲）
   */
  setLowPerformance(enabled) {
    const next = Boolean(enabled)
    if (next === this.lowPerformance) return false
    this.lowPerformance = next

    /*
     * 关掉所有「重」通道（环境光遮蔽 / 泛光 / 景深）：它们各自要跑好几趟全屏，与这个档位的
     * 目的直接冲突。轻量通道（描边 / 调色 / 饱和度）不受影响 —— 没理由为了省性能就牺牲它们。
     */
    this.postFx.setHeavyChannelsEnabled(!next)
    this.postFx.setSamples(resolvePostFxSamples({ lowPerformance: next }))
    // 像素比是 resizeKey 的一部分，handleResize 会因此重算并重建后处理缓冲
    this.handleResize()
    console.info(`[ViewerEngine] 低性能模式：${next ? '开（像素比降到 1、关闭 MSAA）' : '关'}`)
    return true
  }

  setAutoRotate(enabled, speed) {
    this.controls.autoRotate = Boolean(enabled)
    if (typeof speed === 'number') this.controls.autoRotateSpeed = speed
    this.noteActivity()
  }

  /** M4 的动画模块用它告诉引擎「有持续工作，别进空闲」 */
  setAnimationPlaying(playing) {
    this.animationPlaying = Boolean(playing)
    this.noteActivity()
  }

  /* ------------------------------- 显示设置 ------------------------------- */

  /**
   * 应用显示设置（与引擎当前状态做增量合并）。
   * @returns {string[]} 需要展示给用户的提示（例如线框被跳过）
   */
  applyDisplaySettings(partial = {}) {
    const previous = this.display
    this.display = { ...previous, ...partial }
    const warnings = []

    if (this.shadeController && this.display.shadingMode !== this.shadeController.currentMode) {
      warnings.push(...this.shadeController.apply(this.display.shadingMode))
      // 模式变化会影响"实体是否该隐藏"，可见性统一重算
      this.applyVisibilityNow()
    }

    // 摆放设置变化 → 重新归一化（网格与相机一并刷新）
    const layoutChanged =
      this.display.centerModel !== previous.centerModel ||
      this.display.alignToGround !== previous.alignToGround
    // 轴向覆盖变化：姿态必须先改，再统一重做摆放 —— 包围盒、尺寸标注与相机都依赖姿态
    const orientationChanged = this.display.upAxis !== previous.upAxis

    if (this.currentRoot && orientationChanged && this.orientation) {
      this.orientation.apply({ upAxis: this.display.upAxis, formatId: this.formatId })
    }
    if (this.currentRoot && (layoutChanged || orientationChanged)) {
      this.reapplyPlacement()
    }

    // 边界框开关 / 单位变化 → 重画标注（尺寸文本随单位换算）
    if (
      this.display.showBoundingBox !== previous.showBoundingBox ||
      this.display.sourceUnit !== previous.sourceUnit ||
      this.display.displayUnit !== previous.displayUnit
    ) {
      this.refreshBoundsOverlay()
    }

    this.stage.setBackground({
      mode: this.display.background,
      color: this.display.backgroundColor,
      gradientTop: this.display.gradientTop,
      gradientBottom: this.display.gradientBottom,
    })
    this.container.classList.toggle('mv-transparent-stage', this.display.background === 'transparent')
    /*
     * 阴影：光源侧的 castShadow 与地面接收面必须一起切 ——
     * 只切一个会出现"有接收面但没影子"或"有影子但没东西接"的怪异组合。
     *
     * 这里**每次同步**（幂等）而不是只在"变了"的时候同步：一旦依赖 previous，
     * 就得同时保证构造时的初始值也与设置一致，否则又会回到"完全没有影子"那个坑。
     * 重渲标记仍然只在真的变化时打。
     */
    this.lightingRig.setShadowEnabled(this.display.showShadow)
    if (this.display.showShadow !== previous.showShadow) this.markShadowDirty()
    this.stage.setHelpers({
      showGrid: this.display.showGrid,
      showAxes: this.display.showAxes,
      showShadow: this.display.showShadow,
    })
    // 光源可视化开关（只在变化时动作，避免每帧重设）
    if (this.display.showLightGizmos !== previous.showLightGizmos) {
      this.lightGizmos.setVisible(this.display.showLightGizmos)
    }
    // 骨架显示开关：打开时立刻重算一次顶点（模型可能刚播完动画，位置已变）
    if (this.display.showBones !== previous.showBones) {
      this.bones?.setVisible(this.display.showBones)
    }

    this.postFx.setEnabled(this.display.postFxEnabled)
    this.postFx.setToneMapping(this.display.toneMapping)
    this.postFx.setExposure(this.display.exposure)
    this.postFx.setSaturation(this.display.saturation)

    this.idle.setIdleMs(this.display.idleMs)
    this.noteActivity()

    return warnings
  }

  /**
   * 应用光照状态：三点光源 + 环境贴图（+ 环境贴图作为背景）。
   * 幂等，可反复调用；环境贴图只在来源/颜色变化时重新生成（EnvironmentManager 内部有缓存键）。
   */
  applyLighting(lightingState) {
    this.lightingState = normalizeLightingState(lightingState ?? this.lightingState)
    this.lightingRig.apply(this.lightingState)
    // 光源示意图跟着光照状态一起刷新（拖滑杆时高频调用，内部是就地改属性）
    this.lightGizmos.update(this.lightingState)

    const texture = this.environment.apply(this.lightingState.environment)
    // 环境贴图既提供 IBL，也可以在 background=environment 时直接当背景（全景预设）
    this.stage.setEnvironmentBackground(texture, {
      intensity: this.lightingState.environment.intensity,
      blurriness: 0.25,
    })
    if (this.display.background === 'environment') {
      this.stage.setBackground({ mode: 'environment' })
    }

    // 光源方位/强度变了 → 阴影方向与深浅都变了，必须重渲（拖滑杆时每次变更一次，必要开销）
    this.markShadowDirty()

    this.noteActivity()
    return this.lightingState
  }

  /* ------------------------------- 动画（M4） ------------------------------- */

  /** 片段描述列表（纯数据，供 UI 下拉） */
  getAnimationClips() {
    return this.animation?.descriptions ?? []
  }

  /** 当前动画状态（无动画时返回 hasClips:false 的状态） */
  getAnimationState() {
    return (
      this.animation?.getState() ?? {
        hasClips: false,
        clipId: null,
        clipName: '',
        playing: false,
        finished: false,
        speed: this.animationPrefs?.speed ?? 1,
        loopMode: this.animationPrefs?.loopMode ?? 'repeat',
        time: 0,
        duration: 0,
        normalized: 0,
      }
    )
  }

  selectAnimationClip(target) {
    if (!this.animation?.selectClip(target)) return this.getAnimationState()
    return this.emitAnimationState()
  }

  playAnimation() {
    this.animation?.play()
    return this.emitAnimationState()
  }

  pauseAnimation() {
    this.animation?.pause()
    return this.emitAnimationState()
  }

  stopAnimation() {
    this.animation?.stop()
    return this.emitAnimationState()
  }

  /** 拖动时间轴；persist 语义由调用方决定（拖动过程不落库） */
  seekAnimation(normalized) {
    this.animation?.seekNormalized(normalized)
    return this.emitAnimationState()
  }

  /** 倍速：记进偏好，模型切换后会套用到新的控制器上 */
  setAnimationSpeed(speed) {
    this.animationPrefs = { ...(this.animationPrefs ?? {}), speed }
    this.animation?.setSpeed(speed)
    return this.emitAnimationState()
  }

  setAnimationLoopMode(loopMode) {
    this.animationPrefs = { ...(this.animationPrefs ?? {}), loopMode }
    this.animation?.setLoopMode(loopMode)
    return this.emitAnimationState()
  }

  /* --------------- 需要读取文件的环境贴图（用户导入 / 应用内置） --------------- */

  /**
   * 当前光照状态是否指向一张**尚未登记**的环境贴图（需要先去读文件）。
   *
   * 覆盖两种来源：用户导入的 HDR/EXR 与随应用分发的内置全景图 ——
   * 二者后续处理完全相同（读取 → 登记 → PMREM），区别只在 URL 从哪来。
   */
  needsEnvironmentTexture(environment = this.lightingState?.environment) {
    const url = resolveEnvironmentTextureUrl(environment)
    return Boolean(url) && !this.environment.hasImportedTexture(url)
  }

  /**
   * 读取环境贴图（内置的或导入的）、登记到环境管理器，然后重新套用光照。
   *
   * 刻意**不抛错**：读取失败只意味着"退回程序化环境"，返回 { ok:false, error } 让调用方提示一句，
   * 若抛出去会中断调用链，用户看到的是画面停在旧环境上一句话都没有。
   */
  async loadEnvironmentTexture(environment) {
    const url = resolveEnvironmentTextureUrl(environment)
    if (!url) return { ok: false, error: '缺少环境贴图地址' }

    try {
      const texture = await loadEquirectangularTexture(url, {
        // 内置的一律是 .hdr；导入的取用户文件的扩展名（blob URL 上取不到扩展名）
        extension: environment.customHdrExtension || 'hdr',
      })
      if (this.disposed) {
        texture.dispose?.()
        return { ok: false, error: '引擎已销毁' }
      }
      // 等距柱状映射：PMREM 转换与"环境贴图当背景"都依赖它
      texture.mapping = EquirectangularReflectionMapping
      texture.needsUpdate = true

      this.environment.registerImportedTexture(url, texture)
      const name = environmentTextureName(environment)

      /*
       * 加载是异步的：用户连切两张时，先发起的请求可能后完成。若无条件套用，
       * 晚到的旧请求会覆盖用户最新的选择 —— 这就是"偶发切换不起作用"的成因。
       * 因此只有"这一张仍是当前选中的那张"时才应用；登记进缓存不受影响（登记总是有益的）。
       */
      if (!shouldApplyLoadedTexture(this.lightingState?.environment, url)) {
        console.info(`[ViewerEngine] 环境贴图已就绪但用户已切换，暂不应用: ${name || url}`)
        return { ok: true, name, stale: true }
      }

      this.applyLighting(this.lightingState)
      console.info(`[ViewerEngine] 环境贴图已载入并应用: ${name || url}`)
      return { ok: true, name }
    } catch (error) {
      console.warn('[ViewerEngine] 环境贴图读取失败，已退回程序化环境', error)
      return { ok: false, error: error?.message ?? String(error) }
    }
  }

  /* ------------------------------- 模型与相机 ------------------------------- */

  /**
   * 替换当前模型，并释放上一个模型占用的 GPU 资源。
   * @returns {{disposal: object|null, fit: object|null, shadeWarnings: string[]}}
   */
  setModel(root, { fit = true, presetId, animations = [], formatId = '' } = {}) {
    // 换模型时旧的补间终点已经失效：不取消的话相机会继续飞向"上一个模型"的视角
    this.cancelCameraTween()

    // 旧的选中对象已随上一个模型释放，描边必须清空（否则会描到一个已销毁的对象上）
    // 描边 pass 现在按需创建：清空时可能还没建，setSelectedNode('') 稍后会同步清空并刷新
    this.setSelectedNode('')

    let disposal = null
    if (this.currentRoot) {
      // 骨架叠加层持有旧模型的引用，必须在释放前摘掉（否则会去读已销毁对象的矩阵）
      this.bones?.detach()
      this.scene.remove(this.currentRoot)
      disposal = disposeObject3D(this.currentRoot)
      this.lastDisposal = disposal
      console.info('[ViewerEngine] 已释放上一个模型的资源', disposal)
    }
    if (this.shadeController) {
      this.shadeController.dispose()
      this.shadeController = null
    }
    // 动画控制器必须先于旧对象树释放，否则 mixer 会继续引用已销毁的节点
    if (this.animation) {
      this.animation.dispose()
      this.animation = null
    }

    this.currentRoot = root ?? null
    let fitResult = null
    let shadeWarnings = []

    if (this.currentRoot) {
      this.scene.add(this.currentRoot)
      /*
       * 先分析「有没有几何体、有多少骨骼」：它决定后面三件事
       * ① 要不要自动打开骨架显示 ② 包围盒怎么量 ③ 是否给出"空白画面"的提示。
       * 纯骨骼模型在这里把 showBones 打开 —— 用户不需要知道有这么个开关才能看到东西。
       */
      this.modelBones = analyzeModel(this.currentRoot)
      if (this.modelBones.boneOnly && !this.display.showBones) {
        this.display.showBones = true
        this.bones?.setVisible(true)
      }
      this.bones?.attach(this.currentRoot)
      // 轴向修正必须在"量包围盒"之前：否则尺寸、贴地与相机适配会全部跟着错
      // （3MF 规范是 Z-up；其它格式按 auto 保持原样）。
      // 用 ModelOrientation 记住模型自带的原始姿态：之后用户在显示面板切换轴向时从原始值重算，不累积旋转。
      this.formatId = formatId
      this.orientation = new ModelOrientation(this.currentRoot)
      this.orientation.apply({ upAxis: this.display.upAxis, formatId })
      /*
       * 纯骨骼模型没有几何体：默认的 `Box3.setFromObject` 会得到空盒，
       * 于是居中/贴地/相机适配全部静默失效。改用按骨骼坐标测量的口径。
       * （注意必须在 orientation.apply 之后构造：它记录的是"摆正后"的原始值）
       */
      this.placement = this.modelBones.boneOnly
        ? new ModelPlacement(this.currentRoot, { measure: measureModelBox })
        : new ModelPlacement(this.currentRoot)
      /*
       * 模型自己必须投影与接收阴影：three 里每个 Mesh 的 castShadow 默认是 false，
       * 只配光源是不会有影子的（详见 enableModelShadows 的说明）。
       */
      enableModelShadows(this.currentRoot)
      this.shadeController = new ShadeController(this.currentRoot)
      this.originalVisibility = captureVisibility(this.currentRoot)
      this.visibilityOverrides = new Map()

      shadeWarnings = this.shadeController.apply(this.display.shadingMode)
      this.applyVisibilityNow()
      // 层级数据只抽一次：纯数据给 UI，id→对象 映射留在引擎侧（非响应式）
      this.hierarchy = buildHierarchy(this.currentRoot)

      // M4：有动画才创建控制器，默认选中第一段（停在 0 帧）并套用用户偏好
      const clipList = (Array.isArray(animations) ? animations : []).filter(Boolean)
      if (clipList.length) {
        this.animation = new AnimationController(this.currentRoot, clipList)
        /*
         * 新控制器的 poseRevision 从 0 重新计数，而 lastBonePoseRevision 还停在
         * 上一个模型的高位数值 —— 不复位的话首次同步会被误判为"姿势没变"，
         * 新模型的骨架就画不出来（或停在旧位置）。
         */
        this.lastBonePoseRevision = -1
        this.animation.selectClip(0)
        if (this.animationPrefs?.speed !== undefined) {
          this.animation.setSpeed(this.animationPrefs.speed)
        }
        if (this.animationPrefs?.loopMode !== undefined) {
          this.animation.setLoopMode(this.animationPrefs.loopMode)
        }
      }

      // 归一化摆放（居中 + 贴地），再按摆放后的包围盒调整网格尺度与相机
      this.lastBox =
        this.placement.apply({
          center: this.display.centerModel,
          ground: this.display.alignToGround,
        }) ?? measureModelBox(this.currentRoot)
      // 摆放会平移整个模型根：骨架顶点必须在测量之后立刻重算一次
      this.syncBonesToPose(true)
      this.stage.fitToBox(this.lastBox)
      this.refreshBoundsOverlay()
      // 阴影相机与"世界尺度相关"的通道（AO 半径、景深对焦）都要跟着模型尺寸走
      this.lightingRig.fitShadowCamera(this.lastBox)
      this.syncSceneScale(this.lastBox)
      this.markShadowDirty()
      if (fit) fitResult = this.fitToObject(this.currentRoot, { presetId, box: this.lastBox })
    } else {
      this.bones?.detach()
      this.modelBones = {
        boneCount: 0,
        hasBones: false,
        hasGeometry: false,
        boneOnly: false,
        empty: false,
      }
      this.lastBox = null
      this.lastSphere = null
      this.lastFocusDistance = null
      // 没有模型就没有"适配位姿"：清掉它，入场动画自然不会误播（playEntranceAnimation 也会判 currentRoot）
      this.lastCameraDestination = null
      this.placement = null
      this.orientation = null
      this.formatId = ''
      this.hierarchy = { nodes: [], nodeById: new Map(), count: 0, truncated: false }
      this.visibilityOverrides = new Map()
      this.originalVisibility = new Map()
      this.bbox?.update(null)
    }

    this.noteActivity()
    return {
      disposal,
      fit: fitResult,
      shadeWarnings,
      bones: { ...this.modelBones, shown: Boolean(this.display.showBones) },
    }
  }

  clearModel() {
    return this.setModel(null, { fit: false })
  }

  /**
   * 把相机拉到能完整看到对象的距离，并按预设方向摆放。
   * 距离按包围球半径与视角计算（取水平/垂直中较小者），padding 留出边距。
   * @param {object} [options.box] 已知的包围盒（避免重复计算）
   * @param {boolean} [options.animate] 是否平滑过渡。**默认瞬时**：加载模型、
   *   重新摆放、尺寸变化等程序化路径需要立刻到位；只有用户点"切视角"才传 true。
   */
  fitToObject(
    object = this.currentRoot,
    { padding = 1.25, presetId, box = null, animate = false } = {},
  ) {
    if (!object) return null

    // 没有几何体时退化到骨骼包围盒：否则纯骨骼模型的"适配视角"完全没有依据
    const targetBox = box ?? measureModelBox(object)
    if (targetBox.isEmpty()) return null

    const sphere = targetBox.getBoundingSphere(new Sphere())
    const placement = computeCameraPlacement({
      center: sphere.center,
      radius: Math.max(sphere.radius, 1e-6),
      fovDeg: this.camera.fov,
      aspect: this.camera.aspect,
      presetId: presetId ?? this.lastPresetId ?? DEFAULT_VIEW_PRESET,
      padding,
    })

    // near/far 立刻按**目标**距离设定：near 极小、far 很大，对补间的起点与终点都安全，
    // 不会出现"飞过去的过程中被裁切"
    this.camera.near = Math.max(placement.distance / 1000, 1e-4)
    this.camera.far = placement.distance + sphere.radius * 20
    this.camera.updateProjectionMatrix()

    const destination = { position: placement.position, target: sphere.center.toArray() }
    // 记下"适配后的目标位姿"：入场动画（playEntranceAnimation）要用它推导入场起点，
    // 这样不必重算一遍 computeCameraPlacement，也不必改动 fitToObject 的签名与返回结构
    this.lastCameraDestination = destination

    if (animate) {
      this.animateCameraTo(destination)
    } else {
      this.applyCameraPose(destination)
      this.controls.update()
    }

    this.lastBox = targetBox
    this.lastPresetId = placement.presetId
    this.noteActivity()

    return { box, sphere, distance: placement.distance, presetId: placement.presetId }
  }

  /**
   * 切到某个标准视图（前/后/左/右/上/下/等轴测）。
   * 默认平滑过渡：这是用户主动"换一个观察方向"，瞬移会让人失去空间方位感。
   */
  setViewPreset(presetId, { animate = true } = {}) {
    return this.fitToObject(this.currentRoot, { presetId, animate })
  }

  /**
   * 重新执行模型摆放归一化（用户切换"居中/贴地"开关时调用），
   * 因为摆放变了，网格尺度与相机也要跟着重算。
   */
  reapplyPlacement() {
    if (!this.currentRoot || !this.placement) return null

    const box = this.placement.apply({
      center: this.display.centerModel,
      ground: this.display.alignToGround,
    })
    if (!box) return null

    this.lastBox = box
    this.stage.fitToBox(box)
    this.refreshBoundsOverlay()
    this.lightingRig.fitShadowCamera(box)
    this.syncSceneScale(box)
    this.markShadowDirty()
    // 摆放会整体平移模型根，骨骼的世界坐标随之改变，骨架必须重算顶点
    this.syncBonesToPose(true)
    this.fitToObject(this.currentRoot, { presetId: this.lastPresetId, box })
    return box
  }

  /* --------------------------- 可见性 / 层级 / 边界框 --------------------------- */

  /** 按「用户开关 + 模型原始值 + 当前模式是否隐藏实体」重算所有节点可见性 */
  applyVisibilityNow() {
    if (!this.currentRoot) return 0
    const changed = applyVisibility(this.currentRoot, {
      overrides: this.visibilityOverrides,
      originals: this.originalVisibility,
      hideSolids: hidesSolid(this.display.shadingMode),
    })
    if (changed) {
      // 有节点被隐藏或显示，阴影内容随之变化
      this.markShadowDirty()
      /*
       * 骨骼被隐藏/显示时骨架也要跟着变（BoneOverlay 只画可见骨骼）。
       * 可见性变化不经过动画姿势版本号，所以这里必须强制重算。
       */
      this.syncBonesToPose(true)
      this.noteActivity()
    }
    return changed
  }

  /** 重画边界框：开关与单位都从这里生效 */
  refreshBoundsOverlay() {
    if (!this.bbox) return
    this.bbox.setUnits({
      sourceUnit: this.display.sourceUnit,
      displayUnit: this.display.displayUnit,
    })
    this.bbox.setVisible(this.display.showBoundingBox)
    this.bbox.update(this.display.showBoundingBox ? this.lastBox : null)
  }

  /** 层级数据（纯数据，供 UI 渲染 el-tree） */
  getHierarchy() {
    return {
      nodes: this.hierarchy.nodes,
      count: this.hierarchy.count,
      truncated: this.hierarchy.truncated,
    }
  }

  /**
   * 骨架信息：骨骼总数、是否"只有骨骼没有网格"、是否正在显示。
   * 面板据此解释"为什么画面里是骨架而不是模型"，并提供开关。
   */
  getBoneInfo() {
    return {
      ...this.modelBones,
      visible: Boolean(this.bones?.visible),
      // 真正画出来的骨骼数/线段数：0 说明开关开着但没有可画的东西（例如全被隐藏）
      drawn: { ...(this.bones?.drawn ?? { bones: 0, segments: 0 }) },
    }
  }

  /**
   * 设置「选中节点」（层级树选中/聚焦时调用），并把它交给描边通道。
   * 没有选中任何东西时描边通道会自报恒等，管线直接跳过那一趟（它每帧要渲染两遍）。
   * @returns {boolean} 是否真的选中了一个节点
   */
  setSelectedNode(nodeId) {
    const node = nodeId ? this.hierarchy.nodeById.get(nodeId) ?? null : null
    /*
     * 描边通道按需创建：选中对象记在通道状态里，管线在「已启用且非恒等」时才创建 pass ——
     * 未选中时不会白占 7 个离屏缓冲，首次选中时也能立即出现描边。
     */
    this.postFx.setChannelSettings('outline', { selectedObjects: node ? [node] : [] })
    this.noteActivity()
    return Boolean(node)
  }

  /** 手动显示/隐藏某个节点（记入 overrides，不会被模式切换覆盖） */
  setNodeVisible(nodeId, visible) {
    const node = this.hierarchy.nodeById.get(nodeId)
    if (!node) return false
    this.visibilityOverrides.set(node, Boolean(visible))
    this.applyVisibilityNow()
    return true
  }

  /** 批量显示/隐藏（层级树工具栏） */
  setAllNodesVisible(visible) {
    for (const node of this.hierarchy.nodeById.values()) {
      this.visibilityOverrides.set(node, Boolean(visible))
    }
    this.applyVisibilityNow()
  }

  /** 清空用户覆盖，回到模型自带的可见性；返回各节点的权威可见性供 UI 回显 */
  resetNodeVisibility() {
    this.visibilityOverrides.clear()
    this.applyVisibilityNow()
    return this.collectVisibilityFlags()
  }

  /** 当前每个节点的真实可见性（id → boolean），用于回填层级树 */
  collectVisibilityFlags() {
    const flags = new Map()
    for (const [id, node] of this.hierarchy.nodeById) {
      flags.set(id, node.visible !== false)
    }
    return flags
  }

  /**
   * 聚焦某个节点：把相机**平滑推近**到它的包围盒中心（层级树「聚焦」按钮）。
   *
   * 这里传 `animate: true`：它是**用户主动**的视角跳转，瞬移会让人失去空间方位感 ——
   * 与「切换视图预设」同理。只有加载模型、重新摆放、尺寸变化那类程序化路径才需要瞬时到位。
   * 系统开启「减少动效」偏好时会自动退回瞬时（见 animateCameraTo）。
   */
  focusNode(nodeId) {
    const node = this.hierarchy.nodeById.get(nodeId)
    if (!node) return null
    // 骨骼/组节点没有几何体：用骨骼包围盒兜底，否则"聚焦"对骨架节点毫无反应
    const box = measureModelBox(node)
    if (box.isEmpty()) return null
    return this.fitToObject(node, { box, presetId: this.lastPresetId, animate: true })
  }

  /** 当前模型摆放后的包围盒（尺寸面板 / 边界框标注使用） */
  getModelBounds() {
    if (!this.lastBox || this.lastBox.isEmpty()) return null
    return {
      box: this.lastBox.clone(),
      size: this.lastBox.getSize(new Vector3()),
      center: this.lastBox.getCenter(new Vector3()),
      min: this.lastBox.min.clone(),
      max: this.lastBox.max.clone(),
    }
  }

  /** 重置视图：回到等轴测并重新适配 */
  resetView() {
    return this.setViewPreset(DEFAULT_VIEW_PRESET)
  }

  /** 渲染器与 GPU 信息，供状态栏与排障使用 */
  getRendererInfo() {
    const context = this.renderer.getContext()
    const debugInfo = context.getExtension('WEBGL_debug_renderer_info')
    return {
      gpu: debugInfo ? context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : '未知',
      webglVersion: this.renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1',
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      triangles: this.renderer.info.render.triangles,
      drawCalls: this.renderer.info.render.calls,
      postFx: this.display.postFxEnabled,
      renderedFrames: this.renderedFrames,
      renderError: this.renderError,
    }
  }

  /**
   * 性能快照：把「影响帧率的所有旋钮」与「当前实际开销」收成一个可复制的对象。
   *
   * 为什么需要它：本项目的帧率基准只能在真机上看（无头环境测不出有意义的数字），
   * 没有可比对的数据就无法证明任何优化有效，也无法防止回退。这里把散落在
   * renderer.info / postFx / 显示设置里的数值集中到一处，交给 formatPerfSnapshot
   * 输出成可粘贴的文本，让前后两次测量能逐行对比。
   */
  getPerfSnapshot() {
    const devicePixelRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    let drawingBuffer = { width: 0, height: 0 }
    let gpu = '未知'
    let webglVersion = '未知'

    try {
      const size = this.renderer.getDrawingBufferSize(new Vector2())
      drawingBuffer = { width: size.x, height: size.y }
      const context = this.renderer.getContext()
      const debugInfo = context.getExtension('WEBGL_debug_renderer_info')
      gpu = debugInfo ? context.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : '未知'
      webglVersion = this.renderer.capabilities.isWebGL2 ? 'WebGL2' : 'WebGL1'
    } catch (error) {
      // 上下文已丢失时读这些会抛错：快照本身不该成为新的故障点
      console.warn('[ViewerEngine] 读取渲染器信息失败，快照将缺少部分字段', error)
    }

    const info = this.renderer.info
    return {
      at: new Date().toISOString(),
      fps: this.fps,
      renderedFrames: this.renderedFrames,
      /** 上下文是否丢失：丢失期间渲染已停、帧数不再增长，排障时要能一眼看到 */
      contextLost: this.contextLost,
      running: this.isRunning,
      devicePixelRatio,
      maxPixelRatio: this.maxPixelRatio,
      /** 实际生效的像素比上限：低性能模式下恒为 1，与 maxPixelRatio 可能不同 */
      pixelRatioLimit: this.pixelRatioLimit,
      lowPerformance: this.lowPerformance,
      drawingBuffer,
      postFx: this.postFx.describe(),
      render: {
        triangles: info.render.triangles,
        calls: info.render.calls,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
      lighting: {
        // 按"实际在发光"统计：关闭的灯靠强度归零表达，visible 恒为 true（见 lighting.js）
        directional: [...this.lightingRig.lights.values()].filter((light) => light.intensity > 0)
          .length,
        hemisphere: this.lightingRig.hemisphere.intensity > 0,
      },
      shadow: {
        enabled: this.display.showShadow,
        // autoUpdate 为 false 时靠脏标记触发重渲；回显它能确认"不每帧重算"的策略真的生效
        autoUpdate: this.renderer.shadowMap.autoUpdate,
        // 排障用：这两项都为 true 才可能出现影子（曾经因为光源侧没开而"完全没有影子"）
        lightCasts: this.lightingRig.lights.get('key')?.castShadow ?? false,
        catcher: Boolean(this.stage.shadowCatcher?.visible),
      },
      idleMs: this.idle.idleMs,
      gpu,
      webglVersion,
      renderError: this.renderError,
    }
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.stop()
    // 直接 cancel 而不是 cancelCameraTween()：后者会 noteActivity 重新排帧，在销毁路径上是错的
    this.cameraTween.cancel()
    // 尺寸观察与待处理帧统一在 engineLoop.js 里撤除（必须在 renderer.dispose() 之前）
    disposeEngineLoop(this)
    // 画布事件统一在 engineEvents.js 里摘除（绑定与解绑必须成对，见该文件注释）
    unbindActivityEvents(this)
    this.controls.dispose()

    if (this.shadeController) {
      this.shadeController.dispose()
      this.shadeController = null
    }
    if (this.currentRoot) {
      this.scene.remove(this.currentRoot)
      disposeObject3D(this.currentRoot)
      this.currentRoot = null
    }

    this.postFx.dispose()
    this.stage.dispose()
    this.bbox?.dispose()
    this.bones?.dispose()
    this.lightGizmos?.dispose()
    this.animation?.dispose()
    this.lightingRig?.dispose()
    this.environment?.dispose()
    this.cssRenderer.domElement.remove()
    this.renderer.dispose()
    this.canvas.remove()
  }
}
