/**
 * 更新日志（应用内「设置 → 关于 → 更新日志」的数据源）。
 *
 * 为什么不直接在界面里读 `CHANGELOG.md`：
 * Markdown 文本要么打包成字符串再解析（多一个解析器、多一份体积），要么在构建期转 HTML
 * （多一个构建步骤）。而这份内容**只会随发版变动**，本就是一个静态常量 ——
 * 直接写成结构化数据，界面按数据渲染成列表，最少的运行期成本、最稳的展示效果。
 *
 * 两份内容必须一致：`CHANGELOG.md` 面向仓库与 GitHub，本文件面向应用内展示。
 * `changelog.test.js` 会比对两者的版本号与条目数量，改一处忘另一处会失败。
 *
 * 字段约定：
 * - `version` 用语义化版本字符串；最新版本排在最前；
 * - `date` 为 `YYYY-MM-DD`（发版当天）；
 * - `groups` 只允许 新增 / 改进 / 修复 三类（顺序即展示顺序，空分类不写）；
 * - 条目文案面向用户：说清「你能感知到什么变化」，不写内部实现。
 */

/** 分类展示顺序与文案（也用于校验，避免出现约定外的分类） */
export const CHANGELOG_GROUPS = [
  { id: 'added', label: '新增', type: 'success' },
  { id: 'changed', label: '改进', type: 'primary' },
  { id: 'fixed', label: '修复', type: 'warning' },
]

const GROUP_IDS = new Set(CHANGELOG_GROUPS.map((group) => group.id))

/**
 * 版本条目（最新的在最前）。
 *
 * 已发布版本才有 `version` 与 `date`；尚未发版的改动放在 `unreleased: true` 的条目里，
 * 不写版本号 —— 这样 `LATEST_CHANGELOG_VERSION`（取第一条已发布版本）始终等于
 * `package.json` 里的版本，而"未发布"段的累积不会让这条守卫失效。
 */
export const CHANGELOG = [
  {
    unreleased: true,
    highlight: '修复拖动时间轴与点停止后骨架不刷新',
    groups: {
      fixed: [
        '修复拖动动画时间轴时骨架不刷新：模型姿势已经跟着时间轴变化，骨架却停在旧位置上',
        '修复点「停止」后骨架不刷新：模型已回到第 0 帧姿势，骨架仍停在停止前的位置',
      ],
    },
  },
  {
    version: '1.3.0',
    date: '2026-12-24',
    highlight: '骨架显示改为八面体骨骼，并修复连接问题',
    groups: {
      changed: [
        '骨架显示改为八面体骨骼（对标 Blender 的显示方式）：由细长的菱形线框表示每根骨骼的朝向与长度，金色线条、穿透模型可见',
        '骨骼在分叉处（骨盆、胸口、手掌）会向每个分支分别画出，不再只保留其中一支',
        '头顶、指尖、脚尖等末端不再多出一段虚构的骨骼',
      ],
      fixed: [
        '修复部分模型的骨架首尾不相连（表现为断成一节节等长、同向、彼此断开的小菱形）',
        '修复骨架中出现成对重复的骨骼（同一位置画两遍，表现为多余且未连接的小菱形）',
        '修复「骨骼数」偏大（同一位置的重复骨骼被重复计数）',
      ],
    },
  },
  {
    version: '1.2.0',
    date: '2026-12-24',
    highlight: '纯骨骼模型不再打开一片空白',
    groups: {
      added: [
        '骨架显示：把骨骼画成连线与关节标记，可跟随层级树的隐藏状态',
        '只含骨骼、不含网格的模型会自动显示骨架（这类文件此前打开是一片空白，且没有任何报错）',
        '「模型信息」页新增「骨骼数」与「骨架显示」开关',
        '层级树把骨骼识别为「骨骼」而不是「对象」',
      ],
      changed: [
        '纯骨骼模型的居中、贴地与自动适配视角改为按骨骼位置计算（此前这些功能在这类文件上静默失效）',
        '层级树「聚焦」对骨骼节点也能正确定位',
        '加载纯骨骼文件时给出可操作提示，说明文件不含网格以及导出遗漏时该如何处理',
      ],
      fixed: ['骨架连线不显示（只有关节没有连线）的问题'],
    },
  },
  {
    version: '1.1.0',
    date: '2026-12-22',
    highlight: '资源管理器缩略图与预览窗格大图',
    groups: {
      added: [
        '资源管理器缩略图：在应用内为模型生成 256×256 缩略图并缓存',
        '预览窗格大图：按实际显示尺寸取图，任意尺寸档位都不留黑边',
        '随安装包分发的 Shell 扩展在安装时自动注册、卸载时自动清理，无需手动操作',
      ],
      changed: ['截图导出的正方形取景：生成缩略图时按正方形视锥重新渲染，不再上下留边'],
    },
    notes: [
      '只有手动点过「生成缩略图」的模型才有缩略图，其余显示系统默认图标；生成后可能需要刷新目录（F5）才看到。',
      'Web 预览下没有此功能（浏览器无法访问本地文件系统）。',
    ],
  },
  {
    version: '1.0.0',
    date: '2026-12-09',
    highlight: '首个正式版本',
    groups: {
      added: [
        '七种模型格式：glb / gltf / stl / fbx / obj(＋mtl) / ply / 3mf，全部可打开',
        '7 个标准视图、平滑过渡、转盘与模型入场动画',
        '8 种着色模式，含实体加线框、仅线框、UV 棋盘格',
        '背景（纯色 / 渐变 / 环境贴图 / 透明）、地面网格与坐标轴随模型尺度自适应',
        '三点光源与半球环境光、5 个内置光照预设、可保存自定义光照主题',
        '后处理：色调映射、曝光、饱和度，以及环境光遮蔽、泛光、景深、色温、暗角、选中描边',
        '动画片段选择与播放控制（倍速、循环模式、时间轴拖动）',
        '层级树与可见性、边界框与尺寸标注、单位换算、模型统计',
        '截图导出 1× / 2× / 3×（桌面端另存为、Web 端直接下载）',
        '支持导入自己的 HDR / EXR 环境贴图',
        '最近文件与按路径重新打开、文件关联双击打开、单实例复用窗口',
      ],
    },
    notes: [
      '升级方式为手动覆盖安装：本项目没有自动更新通道，也没有代码签名，Windows 首次运行会提示"未知发布者"，点「更多信息 → 仍要运行」即可。',
    ],
  },
]

/** 最新**已发布**版本（跳过未发布条目）：应与 package.json 的 version 一致 */
export const LATEST_CHANGELOG_VERSION =
  CHANGELOG.find((entry) => !entry.unreleased)?.version ?? ''

/**
 * 取某条版本里**非空**的分类分组，按 CHANGELOG_GROUPS 的顺序返回。
 * 界面据此渲染，不必自己写过滤逻辑（纯函数，便于单测）。
 * @returns {Array<{id: string, label: string, type: string, items: string[]}>}
 */
export function describeChangelogGroups(entry) {
  if (!entry?.groups) return []
  return CHANGELOG_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    type: group.type,
    items: Array.isArray(entry.groups[group.id]) ? entry.groups[group.id] : [],
  })).filter((group) => group.items.length > 0)
}

/**
 * 判断某个版本是否属于「比当前运行版本更新」。
 * 用于把更新日志里尚未用到的版本标成「新」，让用户一眼看到自己落后了哪些内容。
 *
 * 只做常规的 `x.y.z` 数字比较：本项目的版本号不含预发布后缀，
 * 引入完整 semver 解析器对这里没有收益。
 */
export function isNewerVersion(candidate, current) {
  const parse = (value) =>
    String(value ?? '')
      .split('.')
      .map((part) => Number.parseInt(part, 10))
      .map((part) => (Number.isFinite(part) ? part : 0))

  const left = parse(candidate)
  const right = parse(current)
  const length = Math.max(left.length, right.length)

  for (let index = 0; index < length; index += 1) {
    const a = left[index] ?? 0
    const b = right[index] ?? 0
    if (a !== b) return a > b
  }
  return false
}
