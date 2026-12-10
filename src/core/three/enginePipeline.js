/**
 * 引擎的「渲染管线」装配（从 ViewerEngine 构造函数里抽出来的第一批）。
 *
 * 为什么单独成文件：`ViewerEngine` 的构造函数原本有 250 行，混了六七种职责
 * （状态初始化 / GL 管线 / 光照装置 / 循环调度 / 尺寸观察 / 事件绑定），
 * 改任何一处都要在两百行里找上下文。这里只做一件事：**把 WebGL 管线搭起来并挂到引擎实例上**。
 *
 * 刻意保持"纯装配"：
 * - 不读全局状态、不碰 DOM 结构（只 append 自己创建的两个 canvas/overlay 元素）；
 * - 所有决策都来自 `engine.display` 与 `engine.lowPerformance`，因此行为与抽取前逐字一致；
 * - 不返回新对象，直接写 `engine.xxx` —— 调用方（构造函数）保持原来的阅读顺序。
 *
 * 注意 `antialias` 与 `postFx.samples`：这两个都是**建好之后运行时改不了**的参数，
 * 所以低性能模式必须在建引擎时就已知（见 perfMode.js 的注释）。装配函数把它们放在一起，
 * 就是为了让"哪些参数是构造期定死的"这件事一眼可见。
 */

import {
  PerspectiveCamera,
  Scene,
  WebGLRenderer,
} from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'

import { resolveAntialias, resolvePostFxSamples } from './perfMode.js'
import { PostFx } from './postfx.js'

/**
 * 创建渲染器、场景、相机、控制器、CSS2D 覆盖层与后处理链，全部挂到 `engine` 上。
 *
 * 产出字段：renderer / canvas / shadowNeedsUpdate / scene / camera / controls /
 *          cssRenderer / postFx
 *
 * @param {import('./ViewerEngine.js').ViewerEngine} engine 已初始化好 container 与 display 的引擎实例
 */
export function createRenderPipeline(engine) {
  engine.renderer = new WebGLRenderer({
    // antialias 是构造参数、运行时改不了，所以低性能模式必须在建引擎时就已知
    antialias: resolveAntialias({ lowPerformance: engine.lowPerformance }),
    // 透明背景模式需要 canvas 带 alpha
    alpha: true,
    powerPreference: 'high-performance',
  })
  engine.canvas = engine.renderer.domElement
  engine.canvas.classList.add('mv-canvas')

  /*
   * 阴影：`shadowMap.enabled` 在建渲染器时就定下（它是 program cache key 的一部分，
   * 运行时切换会让所有材质重编译），因此常开，实际是否投影由光源的 castShadow 决定。
   *
   * `autoUpdate = false` 是关键：默认行为是**每帧**重渲一遍 shadow map，对几十万面的
   * 模型是笔固定开销；而查看器里只有相机在动，影子并不会变。改成只在内容真的变化时
   * 置一次 `needsUpdate`（见 markShadowDirty 与 renderFrame）。
   */
  engine.renderer.shadowMap.enabled = true
  engine.renderer.shadowMap.autoUpdate = false
  /** 下一帧需要重渲阴影贴图 */
  engine.shadowNeedsUpdate = false

  /*
   * 统计口径：关掉 three 的自动重置，改为**每帧渲染前手动重置一次**。
   *
   * 为什么必须这么做：`info.autoReset` 默认 true，而 three 在每次 `renderer.render()`
   * **开始时**就重置计数。后处理路径一帧要调很多次 render（RenderPass + 每个通道的
   * FullScreenQuad + OutputPass），于是 info 里留下的是**最后那个全屏 pass** 的数字 ——
   * 快照里出现 `三角面=1｜drawCall=1` 就是这么来的（一个全屏三角形正好是 1 面 1 次）。
   * 那不是模型的开销，把它当基准数据会得出完全错误的结论。
   *
   * 改成 false 后，`renderFrame()` 在整帧开始处置零，读数即为整帧累计值。
   */
  engine.renderer.info.autoReset = false

  engine.scene = new Scene()
  engine.camera = new PerspectiveCamera(50, 1, 0.01, 1000)
  engine.camera.position.set(3, 2.2, 3.4)

  engine.controls = new OrbitControls(engine.camera, engine.canvas)
  engine.controls.enableDamping = true
  engine.controls.dampingFactor = 0.08
  engine.controls.screenSpacePanning = true
  engine.controls.autoRotateSpeed = 2
  // 相机被程序化改动（视图预设/适配）也要唤醒渲染循环
  engine.controls.addEventListener('change', () => engine.noteActivity())
  // 用户一上手就打断相机补间：否则补间会与鼠标拖动抢控制权，表现为"拖动被拽回去"
  engine.controls.addEventListener('start', () => engine.cancelCameraTween())

  engine.container.appendChild(engine.canvas)

  // CSS2D 覆盖层：坐标轴标签（M2 的边界框尺寸标注复用同一层）
  engine.cssRenderer = new CSS2DRenderer()
  const cssElement = engine.cssRenderer.domElement
  cssElement.style.position = 'absolute'
  cssElement.style.top = '0'
  cssElement.style.left = '0'
  cssElement.style.pointerEvents = 'none'
  engine.container.appendChild(cssElement)

  engine.postFx = new PostFx(engine.renderer, engine.scene, engine.camera, {
    samples: resolvePostFxSamples({ lowPerformance: engine.lowPerformance }),
    toneMapping: engine.display.toneMapping,
    exposure: engine.display.exposure,
    saturation: engine.display.saturation,
    enabled: engine.display.postFxEnabled,
  })
}
