/**
 * 骨骼可视化。
 *
 * 为什么需要：不少模型文件**只含骨骼**（导出时漏带网格，或本来就是动作/绑定数据），
 * 它们的对象树里没有任何几何体。这类文件加载后有两个连锁后果：
 * 1. `Box3.setFromObject` 得到空盒 → 居中/贴地/相机适配全部失效，视口停在随手一个角度；
 * 2. 场景里没有任何可渲染对象 → 画面里只有背景。
 * 用户看到的就是「打开一片空白」。
 *
 * 这里补两件事：
 * - **可测量**：`computeBoneBox` 用骨骼的世界坐标推出包围盒，供摆放与相机适配复用；
 * - **可显示**：`BoneOverlay` 把骨骼画成线段 + 关节标记。
 *
 * 为什么不用 three 自带的 `SkeletonHelper`：
 * - 它按 `matrixWorld` 直接连父子骨骼，**不看节点的 visible**，层级树里隐藏骨骼后线还在；
 * - 根骨骼没有骨骼父级时一段线都画不出来 —— 只含一根骨骼的模型会再次变成空白。
 * 自己生成线段 + 关节标记既能跟随隐藏状态，也覆盖单根骨骼的情形。
 *
 * 与 lightGizmos.js 一致的分层：**纯函数**（collectBones / analyzeModel / computeBoneBox /
 * measureModelBox）负责"算什么"，`BoneOverlay` 负责"怎么画"，两者都能在 Node 下单测。
 */

import {
  Box3,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  LineBasicMaterial,
  LineSegments,
  Vector3,
} from 'three'

/**
 * 骨骼线颜色：金色。
 *
 * 为什么是金色而不是之前的青蓝：目标观感对标 Blender 的八面体骨骼（octahedral bones），
 * 它的默认色就是这种偏暖的金黄，在深浅背景上都够醒目，也不会和线框覆盖层（7fb2ff）
 * 或选中描边（橙红 ff6b35）混淆。
 */
export const SKELETON_LINE_COLOR = 0xf5c542

/** 八面体中段的「腰宽」相对骨骼长度的比例（Blender 默认约 0.1，这里取其量级） */
export const BONE_OCTAHEDRAL_WIDTH_RATIO = 0.12
/** 八面体的腰位置：沿 head→tail 的 10% 处（Blender 的 octahedral 也是靠近 head 处最宽） */
export const BONE_OCTAHEDRAL_WAIST_RATIO = 0.1
/** 叶子骨骼在推导不出方向时，按骨架整体尺度取的相对长度 */
export const BONE_FALLBACK_LENGTH_RATIO = 0.08
/**
 * 每根八面体骨骼画出的线段数：head→腰 4 条 + 腰→tail 4 条 + 腰部方框 4 条 = 12。
 * 缓冲容量按它折算，改形状时必须同步（ensureCapacity 依赖这个常量）。
 */
export const BONE_EDGE_COUNT = 12

const scratchVector = new Vector3()
const scratchVectorB = new Vector3()

/** 收集全部骨骼（含被隐藏的节点）：分析口径不能受可见性影响 */
export function collectBones(root) {
  const bones = []
  const walk = (node) => {
    if (!node) return
    if (node.isBone) bones.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return bones
}

/**
 * 收集"当前可见"的骨骼：父级被隐藏时整棵子树都不画。
 * 与 visibility.js 的语义对齐 —— 用户在层级树里隐藏一个节点，骨架也要跟着消失。
 */
export function collectVisibleBones(root) {
  const bones = []
  const walk = (node) => {
    if (!node || node.visible === false) return
    if (node.isBone) bones.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(root)
  return bones
}

/** 节点是否带"能画出东西"的几何体（点云/线也算：它们在视口里是可见的） */
function hasDrawableGeometry(node) {
  const renderable = Boolean(
    node.isMesh || node.isSkinnedMesh || node.isPoints || node.isLine || node.isLineSegments,
  )
  if (!renderable) return false
  return (node.geometry?.attributes?.position?.count ?? 0) > 0
}

/** 整棵对象树里是否有可渲染几何体 */
export function hasRenderableGeometry(root) {
  let found = false
  root?.traverse?.((node) => {
    if (!found && hasDrawableGeometry(node)) found = true
  })
  return found
}

/**
 * 分析模型的可见内容（纯函数）。
 * @returns {{boneCount: number, hasBones: boolean, hasGeometry: boolean,
 *   boneOnly: boolean, empty: boolean}}
 *   boneOnly=true 表示"只有骨骼、没有任何几何体"—— 需要自动打开骨架显示；
 *   empty=true 表示连骨骼都没有（可能只含动画数据或空场景），要明确告知用户。
 */
export function analyzeModel(root) {
  const boneCount = collectBones(root).length
  const hasGeometry = hasRenderableGeometry(root)
  return {
    boneCount,
    hasBones: boneCount > 0,
    hasGeometry,
    boneOnly: boneCount > 0 && !hasGeometry,
    empty: boneCount === 0 && !hasGeometry,
  }
}

/**
 * 用骨骼的世界坐标算一个包围盒（纯函数，不修改场景）。
 *
 * 两点注意：
 * - 测量前要先让父级矩阵是新的，否则刚加载/刚播放动画时会读到上一帧的姿态；
 * - 只有一根骨骼（甚至所有骨骼重合）时盒子是退化的，必须撑开一点，
 *   否则相机适配会算出半径≈0、距离≈0 的位姿（画面等于什么都没有）。
 *
 * @returns {Box3|null} 没有骨骼时返回 null（由调用方决定怎么兜底）
 */
export function computeBoneBox(root, { padRatio = 0.02, fallbackPad = 0.5 } = {}) {
  const bones = collectBones(root)
  if (!bones.length) return null

  const box = new Box3()
  for (const bone of bones) {
    // updateParents=true：骨骼常常挂在多层 Group 下（模型根的轴向/摆放都写在祖先上）
    bone.updateWorldMatrix(true, false)
    box.expandByPoint(scratchVector.setFromMatrixPosition(bone.matrixWorld))
  }
  if (box.isEmpty()) return null

  const size = box.getSize(new Vector3())
  const maxSize = Math.max(size.x, size.y, size.z)
  // 骨骼是零尺寸的点集：全部重合时盒子退化，必须撑开，否则相机半径≈0
  box.expandByScalar(maxSize > 1e-6 ? maxSize * padRatio : fallbackPad)
  return box
}

/**
 * 测量模型的世界包围盒：有几何体就用几何体（与历史行为一致），
 * 没有几何体则退化为骨骼包围盒（纯骨骼模型唯一的尺寸来源）。
 */
export function measureModelBox(root) {
  const box = new Box3()
  if (!root) return box

  if (typeof root.updateWorldMatrix === 'function') root.updateWorldMatrix(true, true)
  box.setFromObject(root)
  if (!box.isEmpty()) return box

  return computeBoneBox(root) ?? box
}

/**
 * 推导每根骨骼的 head（起点）与 tail（终点）世界坐标。
 *
 * **这是画成八面体骨骼的关键，也是 three 与 Blender 的语义差异所在**：
 * Blender 的 Bone 有明确的 head/tail 两个端点；three 的 `Bone` **只有位置**（相当于 head），
 * 没有 tail。因此每根骨骼的"朝向与长度"必须推导：
 *
 * 1. 有子骨骼 → tail 落在**子骨骼的均值位置**（Blender 对多子骨骼也是取平均）。
 *    这是最贴近绑定意图的推断：骨骼本来就是为了驱动它的子骨骼。
 * 2. 叶子骨骼（无子骨骼）→ 沿**自身相对父骨骼的方向**等长延长一段。
 *    这样末端骨骼指向与整条链一致，看上去像自然的延长线。
 * 3. 以上都推不出（单根骨骼 / 方向退化 / 与父骨骼重合）→ 用 `fallbackLength`
 *    沿 +Y 摆一条。宁可画成一小段也不要不画，否则又回到"什么都看不见"。
 *
 * @param {Array} bones 骨骼列表（应是同一个坐标系下的）
 * @param {{fallbackLength?: number}} options
 * @returns {Array<{bone: object, head: Vector3, tail: Vector3, length: number}>}
 */
export function computeBoneSegments(bones, { fallbackLength = 1 } = {}) {
  if (!Array.isArray(bones) || !bones.length) return []

  const safeFallback =
    Number.isFinite(fallbackLength) && fallbackLength > 1e-9 ? fallbackLength : 1

  // 先取一次世界坐标：后面要反复用，避免每根骨骼重复 updateWorldMatrix
  const entries = bones.map((bone) => {
    bone.updateWorldMatrix(true, false)
    return { bone, head: new Vector3().setFromMatrixPosition(bone.matrixWorld) }
  })
  const byBone = new Map(entries.map((entry) => [entry.bone, entry]))

  return entries.map(({ bone, head }) => {
    // 1) 有子骨骼：tail = 子骨骼位置的均值
    const childHeads = (bone.children ?? [])
      .filter((child) => child?.isBone)
      .map((child) => byBone.get(child)?.head)
      .filter(Boolean)

    if (childHeads.length) {
      const average = childHeads
        .reduce((sum, point) => sum.add(point), new Vector3())
        .divideScalar(childHeads.length)
      const length = head.distanceTo(average)
      // 子骨骼与自身重合（退化绑定）：继续往下走兜底逻辑
      if (length > 1e-6) {
        return { bone, head, tail: average, length }
      }
    }

    // 2) 叶子骨骼：沿"父骨骼 → 自身"的方向等长延长
    const parent = bone.parent
    if (parent?.isBone) {
      const parentHead = byBone.get(parent)?.head
      if (parentHead) {
        const direction = new Vector3().subVectors(head, parentHead)
        const parentLength = direction.length()
        if (parentLength > 1e-6) {
          const tail = new Vector3().copy(head).addScaledVector(direction, 1)
          return { bone, head, tail, length: parentLength }
        }
      }
    }

    // 3) 兜底：单根骨骼或用尽信息，沿 +Y 摆一段固定长度
    const tail = new Vector3(head.x, head.y + safeFallback, head.z)
    return { bone, head, tail, length: safeFallback }
  })
}

/**
 * 把一根骨骼展开成八面体所需的线段端点（纯函数，返回扁平坐标数组）。
 *
 * 八面体形状：head → 一个横截面的四个顶点 → tail，共 8 条棱
 * （4 条 head 到腰、4 条腰到 tail）+ 腰部方框 4 条边。这里只画**外轮廓棱**
 * （head/腰/tail 之间的 8 条），与 Blender 的观感一致：看起来是"菱形骨架"而不是实心体。
 *
 * 横截面朝向的选取：优先用任意不与骨骼轴平行的参考向量叉乘出正交基，
 * 这样**任意朝向的骨骼**都能得到稳定的腰框，不会在轴翻转时抖成一条线。
 *
 * @param {{head: Vector3, tail: Vector3, length: number}} segment
 * @param {{widthRatio?: number, waistRatio?: number}} options
 * @param {number[]} out 输出数组（push 坐标三元组，每条线段 6 个数）
 * @returns {number} 写入的坐标个数
 */
export function pushOctahedralBone(
  segment,
  { widthRatio = BONE_OCTAHEDRAL_WIDTH_RATIO, waistRatio = BONE_OCTAHEDRAL_WAIST_RATIO } = {},
  out = [],
) {
  const { head, tail, length } = segment
  if (!head || !tail || !Number.isFinite(length) || length <= 1e-9) return 0

  const axis = new Vector3().subVectors(tail, head)
  const axisLength = axis.length()
  if (axisLength <= 1e-9) return 0
  axis.divideScalar(axisLength)

  // 选一个与轴不平行的参考向量，叉乘出横截面基（axis 已是单位向量，叉积自然是正交的）
  const reference =
    Math.abs(axis.y) < 0.9 ? scratchVectorB.set(0, 1, 0) : scratchVectorB.set(1, 0, 0)
  const sideA = new Vector3().crossVectors(axis, reference).normalize()
  const sideB = new Vector3().crossVectors(axis, sideA).normalize()

  const waist = new Vector3().copy(head).addScaledVector(axis, axisLength * waistRatio)
  const halfWidth = length * widthRatio
  const corners = [
    new Vector3().copy(waist).addScaledVector(sideA, halfWidth),
    new Vector3().copy(waist).addScaledVector(sideB, halfWidth),
    new Vector3().copy(waist).addScaledVector(sideA, -halfWidth),
    new Vector3().copy(waist).addScaledVector(sideB, -halfWidth),
  ]

  const pushSegment = (from, to) => {
    out.push(from.x, from.y, from.z, to.x, to.y, to.z)
  }

  // head 到腰部四角
  for (const corner of corners) pushSegment(head, corner)
  // 腰部四角到 tail
  for (const corner of corners) pushSegment(corner, tail)
  // 腰部方框
  for (let index = 0; index < corners.length; index += 1) {
    pushSegment(corners[index], corners[(index + 1) % corners.length])
  }

  return out.length
}

/**
 * 骨架叠加层。
 *
 * 顶点位置直接写成**世界坐标**，因此这个对象只挂在 scene 上、不参与模型根的变换；
 * 模型被摆放/转轴/播放动画后只重算顶点（见 update）。
 */
export class BoneOverlay {
  /** @param {object} scene three 的 Scene */
  constructor(scene) {
    if (!scene) throw new Error('BoneOverlay 需要 Scene')
    this.scene = scene
    /** 意图上的可见性（用户开关或纯骨骼模型的自动显示） */
    this.visible = false
    this.modelRoot = null
    /** 当前模型的总骨骼数（供 UI/排障读取） */
    this.boneCount = 0
    /** 上一次真正画出的骨骼数与线段数 */
    this.drawn = { bones: 0, segments: 0 }

    this.group = new Group()
    this.group.name = 'mv-skeleton'
    this.group.visible = false
    scene.add(this.group)

    /*
     * 全部骨骼合成**一个** LineSegments：一次 draw call 画完整副骨架。
     *
     * 不用 Points 画关节球：目标观感是 Blender 的八面体骨骼，那种表现是纯线条、
     * 没有关节球。去掉之后线条本身就成了唯一的信息载体，也更接近参考图。
     *
     * depthTest:false 是刻意的：骨骼是"结构信息"而不是几何体，被网格包住时也必须看得见
     * （参考图里骨骼线正是盖在模型之上的）。
     */
    this.lineGeometry = new BufferGeometry()
    this.lineGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(0), 3))
    this.lines = new LineSegments(
      this.lineGeometry,
      new LineBasicMaterial({
        color: SKELETON_LINE_COLOR,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        transparent: true,
        opacity: 0.95,
      }),
    )
    this.lines.name = 'mv-skeleton-lines'
    this.lines.renderOrder = 4
    this.lines.frustumCulled = false
    this.group.add(this.lines)
  }

  /** 意图可见性（真正是否出画还要看有没有挂模型） */
  setVisible(visible) {
    this.visible = Boolean(visible)
    this.syncGroupVisible()
    if (this.visible) {
      this.update()
    } else {
      // 关掉时清空绘制范围：`drawn` 表示"真正画出来多少"，隐藏期间应当是 0
      this.lineGeometry.setDrawRange(0, 0)
      this.drawn = { bones: 0, segments: 0 }
    }
  }

  syncGroupVisible() {
    this.group.visible = this.visible && Boolean(this.modelRoot)
  }

  /**
   * 挂到一个模型的根节点上（切换模型时先 detach 再 attach）。
   * 只记录引用与缓冲区容量，不复制几何。
   */
  attach(root) {
    this.modelRoot = root ?? null
    this.boneCount = collectBones(root).length
    this.ensureCapacity(this.boneCount)
    this.syncGroupVisible()
    if (this.visible && this.modelRoot) this.update()
    return this.boneCount
  }

  /** 摘掉模型引用（对象即将被释放时必须先调用） */
  detach() {
    this.modelRoot = null
    this.boneCount = 0
    this.drawn = { bones: 0, segments: 0 }
    this.lineGeometry.setDrawRange(0, 0)
    this.syncGroupVisible()
  }

  /**
   * 按容量分配顶点缓冲。
   *
   * 每根骨骼占 `BONE_EDGE_COUNT` 条线段。一次按骨骼数算上限分配，
   * 之后靠 drawRange 控制实际画多少 —— 逐帧重建 attribute 正是这类叠加层最容易踩的性能坑。
   */
  ensureCapacity(boneCount) {
    const lineCapacity = Math.max(boneCount, 0) * BONE_EDGE_COUNT * 2
    const lineAttr = this.lineGeometry.getAttribute('position')

    if (!lineAttr || lineAttr.count < lineCapacity) {
      this.lineGeometry.setAttribute(
        'position',
        new Float32BufferAttribute(new Float32Array(Math.max(lineCapacity, 3) * 3), 3),
      )
    }
  }

  /**
   * 重算八面体骨骼的线段顶点（幂等，可重复调用；未显示或无模型时直接返回）。
   * @returns {{bones: number, segments: number}} 本次画出的骨骼数与线段数
   */
  update() {
    if (!this.modelRoot || !this.visible) {
      this.lineGeometry.setDrawRange(0, 0)
      this.drawn = { bones: 0, segments: 0 }
      return this.drawn
    }

    const bones = collectVisibleBones(this.modelRoot)
    this.ensureCapacity(bones.length)

    /*
     * 兜底长度按骨架整体尺度取：单根骨骼 / 无子骨骼的链末端推不出朝向时，
     * 用一个与模型大小相称的长度，而不是写死 1 米（毫米单位的模型会变成一根看不见的线）。
     */
    const box = computeBoneBox(this.modelRoot)
    const extent = box ? Math.max(box.getSize(new Vector3()).length(), 1e-6) : 1
    const fallbackLength = extent * BONE_FALLBACK_LENGTH_RATIO

    const segments = computeBoneSegments(bones, { fallbackLength })
    const coordinates = []
    for (const segment of segments) {
      pushOctahedralBone(segment, {}, coordinates)
    }

    const attr = this.lineGeometry.getAttribute('position')
    const count = Math.min(coordinates.length / 3, attr.count)
    for (let index = 0; index < count; index += 1) {
      attr.setXYZ(
        index,
        coordinates[index * 3],
        coordinates[index * 3 + 1],
        coordinates[index * 3 + 2],
      )
    }
    attr.needsUpdate = true
    this.lineGeometry.setDrawRange(0, count)
    this.drawn = { bones: segments.length, segments: Math.floor(count / 2) }
    return this.drawn
  }

  /** 骨骼是否有变化（供调用方跳过无意义的逐帧重算） */
  static bonesChanged(previous, next) {
    return previous !== next
  }

  dispose() {
    this.detach()
    this.lines.removeFromParent()
    this.lineGeometry.dispose()
    this.lines.material.dispose()
    this.group.removeFromParent()
    this.scene = null
  }
}
