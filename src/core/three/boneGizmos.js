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
  Points,
  PointsMaterial,
  Vector3,
} from 'three'

/** 骨骼连线颜色：偏青蓝，与线框覆盖层（7fb2ff）、选中描边（橙红）都能区分开 */
export const SKELETON_LINE_COLOR = 0x4ec9e0
/** 关节标记颜色：暖黄，与包围盒标注同色系，一眼能看出"这是辅助信息而不是模型" */
export const SKELETON_JOINT_COLOR = 0xffd166
/** 关节标记的屏幕像素直径（与光源标记同一套 sizeAttenuation:false 取舍） */
export const SKELETON_JOINT_SIZE = 9

const scratchVector = new Vector3()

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
    /** 上一帧真正画出的线段/关节数 */
    this.drawn = { segments: 0, joints: 0 }

    this.group = new Group()
    this.group.name = 'mv-skeleton'
    this.group.visible = false
    scene.add(this.group)

    this.lineGeometry = new BufferGeometry()
    this.lineGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(0), 3))
    this.lines = new LineSegments(
      this.lineGeometry,
      new LineBasicMaterial({
        color: SKELETON_LINE_COLOR,
        // 与光源示意一致：骨骼是"结构信息"不是几何体，被网格包住时也必须看得见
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

    this.jointGeometry = new BufferGeometry()
    this.jointGeometry.setAttribute('position', new Float32BufferAttribute(new Float32Array(0), 3))
    this.joints = new Points(
      this.jointGeometry,
      new PointsMaterial({
        color: SKELETON_JOINT_COLOR,
        size: SKELETON_JOINT_SIZE,
        // 屏幕像素恒定：模型是毫米还是米，关节都一样大
        sizeAttenuation: false,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        transparent: true,
      }),
    )
    this.joints.name = 'mv-skeleton-joints'
    this.joints.renderOrder = 5
    this.joints.frustumCulled = false
    this.group.add(this.joints)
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
      this.jointGeometry.setDrawRange(0, 0)
      this.drawn = { segments: 0, joints: 0 }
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
    this.drawn = { segments: 0, joints: 0 }
    this.lineGeometry.setDrawRange(0, 0)
    this.jointGeometry.setDrawRange(0, 0)
    this.syncGroupVisible()
  }

  /**
   * 按容量分配顶点缓冲。
   * 每条线段 2 个顶点、每根骨骼 1 个关节，一次分配按骨骼数算上限，
   * 之后靠 drawRange 控制实际画多少 —— 逐帧重建 attribute 正是这类叠加层最容易踩的性能坑。
   */
  ensureCapacity(boneCount) {
    const lineCapacity = Math.max(boneCount, 0) * 2
    const jointCapacity = Math.max(boneCount, 0)
    const lineAttr = this.lineGeometry.getAttribute('position')
    const jointAttr = this.jointGeometry.getAttribute('position')

    if (!lineAttr || lineAttr.count < lineCapacity) {
      this.lineGeometry.setAttribute(
        'position',
        new Float32BufferAttribute(new Float32Array(Math.max(lineCapacity, 3) * 3), 3),
      )
    }
    if (!jointAttr || jointAttr.count < jointCapacity) {
      this.jointGeometry.setAttribute(
        'position',
        new Float32BufferAttribute(new Float32Array(Math.max(jointCapacity, 3) * 3), 3),
      )
    }
  }

  /**
   * 重算线段与关节顶点（幂等，可重复调用；未显示或无模型时直接返回）。
   * @returns {{segments: number, joints: number}} 本次实际写入的线段/关节数
   */
  update() {
    if (!this.modelRoot || !this.visible) {
      this.lineGeometry.setDrawRange(0, 0)
      this.jointGeometry.setDrawRange(0, 0)
      this.drawn = { segments: 0, joints: 0 }
      return this.drawn
    }

    const bones = collectVisibleBones(this.modelRoot)
    this.ensureCapacity(bones.length)

    const lineAttr = this.lineGeometry.getAttribute('position')
    const jointAttr = this.jointGeometry.getAttribute('position')
    let lineVertex = 0
    let jointIndex = 0

    for (const bone of bones) {
      bone.updateWorldMatrix(true, false)
      /*
       * 先把自身坐标读成**数字**再写：`scratchVector` 是模块级复用的临时向量，
       * 下面取父骨骼坐标时它会再被写一次。若这里保留的是它的引用，
       * 线段的第二个端点就会变成父骨骼坐标 —— 两端点重合、线段长度为 0，
       * 结果是"只有关节点、没有连线"（这个 bug 真实发生过）。
       */
      scratchVector.setFromMatrixPosition(bone.matrixWorld)
      const boneX = scratchVector.x
      const boneY = scratchVector.y
      const boneZ = scratchVector.z
      jointAttr.setXYZ(jointIndex, boneX, boneY, boneZ)
      jointIndex += 1

      // 只有"父级也是骨骼"才连线；根骨骼没有父骨骼，靠上面的关节标记保证可见
      const parent = bone.parent
      if (!parent?.isBone || parent.visible === false) continue
      parent.updateWorldMatrix(true, false)
      scratchVector.setFromMatrixPosition(parent.matrixWorld)
      lineAttr.setXYZ(lineVertex, scratchVector.x, scratchVector.y, scratchVector.z)
      lineAttr.setXYZ(lineVertex + 1, boneX, boneY, boneZ)
      lineVertex += 2
    }

    lineAttr.needsUpdate = true
    jointAttr.needsUpdate = true
    this.lineGeometry.setDrawRange(0, lineVertex)
    this.jointGeometry.setDrawRange(0, jointIndex)
    // 线段数按顶点数换算，读起来更直观
    this.drawn = { segments: lineVertex / 2, joints: jointIndex }
    return this.drawn
  }

  /** 骨骼是否有变化（供调用方跳过无意义的逐帧重算） */
  static bonesChanged(previous, next) {
    return previous !== next
  }

  dispose() {
    this.detach()
    this.lines.removeFromParent()
    this.joints.removeFromParent()
    this.lineGeometry.dispose()
    this.lines.material.dispose()
    this.jointGeometry.dispose()
    this.joints.material.dispose()
    this.group.removeFromParent()
    this.scene = null
  }
}
