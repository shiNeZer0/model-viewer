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

/**
 * 去掉"同名且世界坐标重合"的重复骨骼（每个重复组只保留一份）。
 *
 * ## 为什么必须去重（真实事故）
 *
 * Mixamo 等来源的 FBX 常把**两套骨架**叠在同一棵对象树里：
 * `Beta_Surface` 与 `Beta_Joints` 各带一份同名骨骼，位置完全一致。
 * 实测某角色模型 129 根骨骼里有 64 组是这种重复。
 *
 * 后果不只是"多画一遍"：重复骨骼往往是**叶子**（没有自己的子级），
 * 于是它们走"叶子延长/兜底"分支，画出一堆与主链无关的小菱形 ——
 * 用户看到的"多余且未连接的骨骼"就是它们。
 *
 * 保留策略：同一组里优先保留**有子级**的那一份（那是真正撑起链条的骨骼）；
 * 若都有/都没有子级，则保留"子级也在这组之外"的那一份 —— 这样它画出的 tail
 * 能落在另一根**会显示**的骨骼上，不会指向一个被丢弃的重复项而变成悬空线
 * （实测：手指末端 Thumb4/Index4 等 12 根曾因此悬空）。最后才按遍历顺序取第一个。
 *
 * @param {Array} bones 骨骼列表
 * @returns {Array} 去重后的骨骼列表
 */
export function dedupeBones(bones) {
  if (!Array.isArray(bones) || bones.length < 2) return bones ?? []

  const inputSet = new Set(bones)
  const nameOf = (bone) => bone.name ?? ''
  const worldOf = (bone) => {
    bone.updateWorldMatrix(true, false)
    return scratchVector.setFromMatrixPosition(bone.matrixWorld).clone()
  }

  /*
   * 第一优先：剔除"影子骨骼"。
   *
   * 实测的 FBX 结构（Mixamo/Maya 导出常见）是每根骨骼下面挂一份**与自己同名、
   * 同位置、且没有子级**的副本：
   *
   *     Thumb3(真) ├─ Thumb3(影子)
   *                └─ Thumb4(真) └─ Thumb4(影子)
   *
   * 这种影子是纯粹的冗余节点，画出来就是一串叠在真骨骼上的小菱形。
   * 判据取三条同时成立：与父级同名、与父级世界坐标重合、自身没有骨骼子级 ——
   * 三者齐备才剔除，避免误删"确实与父级同名的合法骨骼"。
   */
  /*
   * 注意"成对判断"：同名同位置的两份骨骼里，要剔除**叶子那份**、保留能续上链的那份。
   *
   * 实测结构是「真骨骼 A 下面挂着同名影子 A'，A 同时还有真子级 B」：
   * 只按"没有骨骼子级 ⇒ 影子"做单侧判断会误删 —— 因为被删掉的 A' 恰好是
   * 别的判断里 A 的子级，删完 A 的 children 里就只剩影子了，tail 随之指向不存在的骨骼。
   * 因此这里先收集候选，再逐组比对：叶子的一份让位给有子级的一份。
   */
  const sameNameChild = new Map()
  for (const bone of bones) {
    const parent = bone.parent
    if (!parent?.isBone || !inputSet.has(parent)) continue
    if (nameOf(parent) !== nameOf(bone)) continue
    if (worldOf(parent).distanceTo(worldOf(bone)) > 1e-4) continue
    sameNameChild.set(bone, parent)
  }

  const shadow = new Set()
  for (const [child, parent] of sameNameChild) {
    const childHasKids = (child.children ?? []).some((node) => node?.isBone)
    const parentHasOtherKids = (parent.children ?? []).some(
      (node) => node?.isBone && node !== child,
    )
    /*
     * 剔除条件：这份子骨骼没有自己的骨骼子级，而父级另有别的骨骼子级。
     * 也就是说它纯粹是父级的影子副本（真链由父级的其它子级延续）。
     * 若父级只有它一个子级，则它可能就是链条的延续，保留。
     */
    if (!childHasKids && parentHasOtherKids) shadow.add(child)
  }

  const remaining = bones.filter((bone) => !shadow.has(bone))
  if (remaining.length < 2) return remaining

  /*
   * 第二优先：按"名字 + 位置"分组，每组再保留一份。
   * 这覆盖另一种重复形态（两套完整骨架并排挂在同一父级下，
   * 没有父子同名关系，因此上面的影子判据抓不到）。
   */
  const groups = new Map()
  for (const bone of remaining) {
    const position = worldOf(bone)
    const key = `${nameOf(bone)}|${position.x.toFixed(4)},${position.y.toFixed(4)},${position.z.toFixed(4)}`
    const list = groups.get(key)
    if (list) list.push(bone)
    else groups.set(key, [bone])
  }

  const kept = []
  for (const list of groups.values()) {
    if (list.length === 1) {
      kept.push(list[0])
      continue
    }

    const groupSet = new Set(list)
    /** 该骨骼的骨骼子级里，有几个不在本重复组内（>0 说明 tail 会落在"会显示"的骨骼上） */
    const externalKidCount = (bone) =>
      (bone.children ?? []).filter((child) => child?.isBone && !groupSet.has(child)).length

    const scored = list.map((bone) => ({
      bone,
      hasKids: (bone.children ?? []).some((child) => child?.isBone) ? 1 : 0,
      externalKids: externalKidCount(bone),
    }))

    // 先比"有没有子级"，再比"子级是否在组外"，最后保持遍历顺序（稳定）
    scored.sort((left, right) => right.hasKids - left.hasKids || right.externalKids - left.externalKids)
    kept.push(scored[0].bone)
  }

  /*
   * 保持原有遍历顺序：把 kept 按原列表索引排序。
   * 顺序影响"扁平骨架推断父级"时的候选稳定性，因此不能随手用 Map 的插入序。
   */
  const order = new Map(bones.map((bone, index) => [bone, index]))
  kept.sort((left, right) => (order.get(left) ?? 0) - (order.get(right) ?? 0))
  return kept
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
  /*
   * 报**去重后**的骨骼数：混音源（Mixamo 等）导出的 FBX 常用两套重合骨架
   * 撑起两个 SkinnedMesh（Skin 与 Joints），直接数节点会让「骨骼数」虚高一倍。
   * 用户在界面上看到的是"这个模型有多少根骨骼"，应该按逻辑骨骼算。
   */
  const boneCount = dedupeBones(collectBones(root)).length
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
 * **这是画成八面体骨骼的关键，也是 three 与 Blender/Godot 的语义差异所在**：
 * Blender/Godot 的 Bone 有明确的 head/tail 两点；three 的 `Bone` **只有位置**（相当于 head），
 * 没有 tail。因此"朝向与长度"必须推导，而且必须**跨过非骨骼的中间节点**去找真实邻居。
 *
 * ## 曾经踩过的坑（同一个模型在本软件与 Godot 里显示完全不同）
 *
 * 第一版只认"直接的骨骼父级 / 直接的骨骼子级"，不满足就用 +Y 兜底。实际模型里
 * 骨骼层级常是下面两种形态，它俩都会让**整副骨架全部走兜底**：
 *
 * 1. **中间夹着非骨骼节点**：`Bone → Object3D(new_00) → Bone`，导出器很爱这么写。
 *    此时 `bone.parent.isBone === false`、`children` 里也没有骨骼 → 每根骨骼都孤立。
 * 2. **扁平骨架**：所有骨骼都是同一个普通节点的直接子级（glTF 的 `skin.joints` 本就是
 *    扁平索引数组，蒙皮靠 bind matrix 工作，并不要求节点树有层级）。
 *
 * 症状就是用户看到的那样：一排**等长、同向（竖直）、彼此断开**的小菱形。
 *
 * ## 现在的做法
 *
 * - 父级、子级都**穿透非骨骼节点**去取（`resolveParentBone` / `resolveChildBones`）；
 * - 穿透后仍找不到父级（扁平骨架）→ `inferBoneHierarchy` 按"最近的、更靠近骨架重心的
 *   骨骼"推断父级；
 * - tail 优先取**子骨骼本身的位置**（单子骨骼时首尾天然相连），多子骨骼时取方向最接近
 *   子级均值的那个，避免骨盆这类分叉点被均值拉成极短的一段；
 * - 叶子骨骼沿父方向等长延长；
 * - 只有真正孤立的骨骼才兜底，方向取"从重心向外"，比一律 +Y 更接近真骨架。
 *
 * @param {Array} bones 骨骼列表（同一坐标系下）
 * @param {{fallbackLength?: number, parentMap?: Map}} options
 *   `parentMap` 可传入缓存的拓扑（骨骼 → 逻辑父骨骼）。骨架拓扑在模型内是静态的，
 *   而 update() 在播放动画时会逐帧调用 —— 不缓存的话每帧都要跑一次 O(n²) 的推断。
 * @returns {Array<{bone: object, head: Vector3, tail: Vector3, length: number, chainDepth: number}>}
 */
export function computeBoneSegments(bones, { fallbackLength = 1, parentMap = null } = {}) {
  if (!Array.isArray(bones) || !bones.length) return []

  const safeFallback =
    Number.isFinite(fallbackLength) && fallbackLength > 1e-9 ? fallbackLength : 1

  // 取一次世界坐标：后面要反复用，避免每根骨骼重复 updateWorldMatrix
  const entries = bones.map((bone) => {
    bone.updateWorldMatrix(true, false)
    return { bone, head: new Vector3().setFromMatrixPosition(bone.matrixWorld) }
  })
  const byBone = new Map(entries.map((entry) => [entry.bone, entry]))

  const parents = parentMap ?? inferBoneHierarchy(entries)

  /*
   * 骨骼 → 子骨骼。
   *
   * 必须**同时**纳入两种来源：
   * 1. 由 parents 反推（覆盖扁平骨架的推断结果）；
   * 2. 真实拓扑里的子骨骼（`resolveChildBones`，穿透中间的非骨骼节点）。
   *
   * 只用 1 是不够的：根骨骼没有父级、自己不在 parents 的键里，于是它的真实子骨骼
   * 不会被登记，根骨骼被当成叶子走"沿父方向延长"——而它没有父级，最终落到兜底分支。
   * 本项目实测这正是"整副骨架断成一节节小菱形"的成因之一。
   */
  const childrenOf = new Map(entries.map((entry) => [entry.bone, []]))
  for (const entry of entries) {
    const parent = parents.get(entry.bone)
    if (parent && childrenOf.has(parent)) childrenOf.get(parent).push(entry)
  }
  for (const entry of entries) {
    const list = childrenOf.get(entry.bone)
    if (!list) continue
    for (const child of resolveChildBones(entry.bone)) {
      const childEntry = byBone.get(child)
      /*
       * 只补充"没有父级记录"的骨骼。
       *
       * 已经有父级的骨骼（在 parents 里）说明它的归属已确定，不能再被别的骨骼捡走 ——
       * 否则会出现一根骨骼同时是两处子级，`tail` 被算到不相干的骨骼上
       * （实测表现为某根骨骼的 tail 跑到原点，看起来完全错位）。
       */
      if (!childEntry || list.includes(childEntry)) continue
      if (parents.has(childEntry.bone)) continue
      list.push(childEntry)
    }
  }

  const centroid = entries
    .reduce((sum, entry) => sum.add(entry.head), new Vector3())
    .divideScalar(entries.length)

  const segments = entries.map(({ bone, head }) => {
    const kids = (childrenOf.get(bone) ?? []).filter((kid) => kid.bone !== bone)

    /*
     * 有子骨骼：tail 落到**某一个子骨骼**的位置上（不是均值 —— 均值会把骨盆这类
     * 分叉点压成很短一段甚至趋近 0）。关键是"选哪个子骨骼"，这决定整副骨架看起来
     * 是否合理，实测踩过坑：
     *
     * 曾用"方向最接近所有子级均值"来选，结果骨盆 hips 选中了左大腿而不是脊柱
     * （左右大腿对称，均值方向偏向它们），导致**脊柱链在骨盆处断掉**，
     * 与 Godot/Blender 的显示对不上。
     *
     * 现在按严格优先级挑，顺序本身就是"哪条才是主干"的判断：
     * 1. 顺着父级方向延续的那个（骨骼链在拓扑上多是直线延续：
     *    hips→spine 是延续，hips→大腿是拐弯，因此延续者才是主干）；
     * 2. 子树最大的那个（根骨骼没有父级方向可参考时，用"谁的子孙最多"判断主干）；
     * 3. 长度更长的那个（前面的都打平时的兜底倾向）。
     */
    if (kids.length) {
      /*
       * 子树规模。注意入参必须是**骨骼对象**，并且内部沿对象树的 children 递归 ——
       * 这里曾经写成 `byBone.has(child)`，而 byBone 的键就是骨骼对象本身，
       * 看起来没错，但传入的 kid 是 `{bone, head}` 包装对象，导致子树恒为 0、
       * "选主干"这一整条逻辑静默失效（实测骨盆仍然错连到大腿）。
       */
      const subtreeCache = new Map()
      const subtreeSize = (node) => {
        if (subtreeCache.has(node)) return subtreeCache.get(node)
        let total = 0
        for (const child of node.children ?? []) {
          if (!child?.isBone || !byBone.has(child)) continue
          total += 1 + subtreeSize(child)
        }
        subtreeCache.set(node, total)
        return total
      }

      // 父级 → 自身的方向（根骨骼没有父级，用 null 表示"无参考方向"）
      const inboundParent = byBone.get(parents.get(bone))
      let inboundDirection = null
      if (inboundParent) {
        const inbound = new Vector3().subVectors(head, inboundParent.head)
        if (inbound.lengthSq() > 1e-12) inboundDirection = inbound.normalize()
      }

      let best = null
      let bestScore = -Infinity
      for (const kid of kids) {
        const offset = new Vector3().subVectors(kid.head, head)
        const length = offset.length()
        if (length <= 1e-6) continue
        const direction = offset.clone().divideScalar(length)

        /*
         * 三项加权，量级差开到足够大保证是**严格优先级**而不是加权平均：
         * - 延续父方向（×20000）：决定主干不被分叉抢走。有父方向时它∈[0,2]，
         *   与"无父方向"（恒 0）互不干扰
         * - 子树规模（×100，上限 999）：根骨骼（无父方向）时用它选主干 ——
         *   骨盆的子树是整条脊柱+双臂（53），远大于单条腿（4），因此会正确选脊柱
         * - 长度（×0.01）：只在前两项打平时起作用
         */
        /*
         * 挑"主干子级"的三级优先级 —— 每一级都对应一个几何事实：
         *
         * 1. **是否延续父方向**（dot ≥ 0.7，夹角 < 45°）：主干在拓扑上基本是直线延续。
         *    用离散档位而非连续点积：实测 Spine2 的 Neck(dot=1.000) 与左右肩(dot=0.925)
         *    只差一点点，连续点积会被子树规模反超，脊柱又断在胸口。
         * 2. **方向最接近父方向**：同属"延续"档时（例如 Neck 与肩都过了 0.7 阈值），
         *    谁更直谁就是主干 —— 这一条把 Neck 正确地排在肩膀之前，
         *    而不会像"子树规模"那样把主干让给子孙更多的肩膀。
         * 3. **长度**：前面都打平时取更长的那根（更像真实骨骼）。
         */
        /*
         * 根骨骼（没有父方向）没有"延续"可言，此时用**子树规模**判定主干：
         * 骨盆的子树是整条脊柱+双臂（实测 53），远大于单条腿（4），因此会选脊柱。
         * 有父方向时子树规模不参与打分 —— 否则会像肩膀那样"子孙多就抢走主干"。
         */
        const alignment = inboundDirection ? direction.dot(inboundDirection) : 0
        const continuesParent = inboundDirection && alignment >= 0.7 ? 1 : 0
        // kids 里是 `{bone, head}` 包装对象，取子树规模要传它里面的骨骼对象
        const structural = inboundDirection ? 0 : Math.min(subtreeSize(kid.bone), 999)
        const score =
          continuesParent * 20000 + alignment * 1000 + structural * 100 + length * 0.01

        if (score > bestScore) {
          bestScore = score
          best = kid
        }
      }

      if (best) {
        const length = head.distanceTo(best.head)
        if (length > 1e-6) {
          /*
           * chainDepth 只表示"向上能数到几层"，根骨骼天然是 0。
           * 这里必须额外标记 `hasChain`：根骨骼虽然 depth=0，但它有子级、是有连接的一环，
           * 不能被当成"孤立骨骼"去做"从重心向外"的后处理（那会覆盖掉正确的 tail）。
           * 本项目实测正是这个覆盖导致整副骨架的根骨骼方向全错。
           */
          return {
            bone,
            head,
            tail: best.head.clone(),
            length,
            chainDepth: boneDepth(bone, parents),
            hasChain: true,
          }
        }
      }
    }

    // 叶子骨骼：沿"父骨骼 → 自身"方向等长延长，末端与整条链同向
    const parentEntry = byBone.get(parents.get(bone))
    if (parentEntry) {
      const direction = new Vector3().subVectors(head, parentEntry.head)
      const parentLength = direction.length()
      if (parentLength > 1e-6) {
        const tail = new Vector3().copy(head).add(direction)
        return {
          bone,
          head,
          tail,
          length: parentLength,
          chainDepth: boneDepth(bone, parents),
          hasChain: true,
        }
      }
    }

    // 兜底：只给真正孤立的骨骼
    const tail = new Vector3(head.x, head.y + safeFallback, head.z)
    return { bone, head, tail, length: safeFallback, chainDepth: 0, hasChain: false }
  })

  /*
   * 只有**真正孤立**的骨骼才把朝向改成"从重心向外"（比一律朝 +Y 更接近真实骨架）。
   * 判据是 hasChain 而不是 chainDepth：根骨骼的 chainDepth 也是 0，但它是有连接的一环，
   * 拿 chainDepth 判断会把根骨骼的正确 tail 覆盖掉（这个 bug 真实发生过）。
   */
  for (const segment of segments) {
    if (segment.hasChain) continue
    const outward = new Vector3().subVectors(segment.head, centroid)
    if (outward.lengthSq() > 1e-12) {
      outward.normalize()
      segment.tail.copy(segment.head).addScaledVector(outward, safeFallback)
    }
  }

  return segments
}

/** 从某根骨骼沿逻辑父级上溯的层数（0 = 推断不出父级，即孤立） */
function boneDepth(bone, parents) {
  let depth = 0
  let current = bone
  const seen = new Set()
  while (current && !seen.has(current)) {
    seen.add(current)
    const parent = parents.get(current)
    if (!parent) break
    depth += 1
    current = parent
    // 防御异常数据造成死循环（超深链在实际骨架里不存在）
    if (depth > 4096) break
  }
  return depth
}

/** 统计推断出的"根骨骼"数量（没有逻辑父级的骨骼），用于判断拓扑是否退化 */
function countRoots(parents, total) {
  if (!parents || !parents.size) return total
  let roots = 0
  for (const bone of parents.keys()) {
    if (!parents.get(bone)) roots += 1
  }
  // parents 里只记录"有父级"的骨骼，因此根数 = 总数 - 有父级的数目
  const withParent = new Set([...parents.values()]).size
  return Math.max(total - withParent, roots)
}

/**
 * 判断 `candidate` 是否在真实的**对象树**上是 `bone` 的祖先。
 *
 * 用途：扁平推断挑父级时排除"候选其实是自己的后代"的情形，否则父子关系会接成环。
 * 这里查的是 three 的 Object3D 父子链（穿透非骨骼节点更安全：宁可多排除也不要成环）。
 */
function isAncestorOf(candidate, bone) {
  if (!candidate || !bone || candidate === bone) return false
  let current = bone.parent
  const seen = new Set()
  while (current && !seen.has(current)) {
    seen.add(current)
    if (current === candidate) return true
    current = current.parent ?? null
  }
  return false
}

/** 对象树里从根节点到该节点的步数（根的直接子级为 1） */
function objectTreeDepth(node) {
  let depth = 0
  let current = node?.parent ?? null
  const seen = new Set()
  while (current && !seen.has(current)) {
    seen.add(current)
    depth += 1
    current = current.parent ?? null
    if (depth > 4096) break
  }
  return depth
}

/** 向上穿透非骨骼节点，找最近的骨骼祖先（没有则返回 null） */
export function resolveParentBone(bone) {
  let current = bone?.parent ?? null
  const seen = new Set()
  while (current && !seen.has(current)) {
    seen.add(current)
    if (current.isBone) return current
    current = current.parent ?? null
  }
  return null
}

/**
 * 向下穿透非骨骼节点，收集"最近的"骨骼后代。
 * 遇到骨骼就收下且**不再往里递归**：那根骨骼的后代属于它自己。
 */
export function resolveChildBones(bone) {
  const found = []
  const walk = (node) => {
    for (const child of node?.children ?? []) {
      if (!child) continue
      if (child.isBone) {
        found.push(child)
        continue
      }
      walk(child)
    }
  }
  walk(bone)
  return found
}

/**
 * 推断每根骨骼的"逻辑父级"，兼容两种骨架组织方式：
 *
 * 1. 穿过非骨骼节点能找到骨骼祖先 → 直接用它（真实层级优先，不会误判）。
 * 2. 找不到（扁平骨架）→ 按"最近的、且更靠近骨架重心的骨骼"作为父级。
 *
 * 为什么要求"更靠近重心"：骨骼从躯干向外发散，子骨骼总在父级外侧。
 * 只用最近距离会把左右对称的骨骼（如左右大腿）误认成彼此父子，画出横向的错误连线；
 * 加上这条约束后，左大腿只会认骨盆，不会认右大腿。
 *
 * @param {Array<{bone: object, head: Vector3}>} entries
 * @returns {Map<object, object>} 骨骼 → 逻辑父骨骼（推断不出父级的骨骼不在 Map 里）
 */
export function inferBoneHierarchy(entries) {
  const parents = new Map()
  if (!Array.isArray(entries) || !entries.length) return parents

  const boneSet = new Set(entries.map((entry) => entry.bone))
  const centroid = entries
    .reduce((sum, entry) => sum.add(entry.head), new Vector3())
    .divideScalar(entries.length)
  const distanceToCentroid = new Map(
    entries.map((entry) => [entry.bone, entry.head.distanceTo(centroid)]),
  )
  /*
   * 对象树深度：扁平骨架推断父级时**最可靠的判据**。
   *
   * 为什么不用"更靠近重心"：骨架常常左右不对称（一只手抬起、一条腿弯曲），
   * 此时根骨骼（hips）离重心反而比某个肢体骨骼更远，用重心判据会把 hips 认成手臂的子级，
   * 整条链的 tail 就算到原点去了（本项目实测踩过）。
   *
   * 对象树的深度是拓扑事实：父级一定比子级浅。哪怕骨骼全挂在同一个 Group 下
   * （深度相同），也会退化为"同级之间按距离+方向挑"，不会给出明显错误的跨级父子。
   */
  const treeDepth = new Map(
    entries.map((entry) => [entry.bone, objectTreeDepth(entry.bone)]),
  )

  for (const entry of entries) {
    const { bone, head } = entry

    // 1) 真实层级：穿透中间的非骨骼节点
    const ancestor = resolveParentBone(bone)
    if (ancestor && boneSet.has(ancestor) && ancestor !== bone) {
      parents.set(bone, ancestor)
      continue
    }

    /*
     * 2) 扁平骨架：按距离 + 方向推断。
     *
     * 先排除一种情形：祖先链上有骨骼、但那根骨骼不在本次 entries 里
     * （例如只画可见骨骼、父级被隐藏）。它本身"已有归属"，不该再被推断抢走。
     */
    if (ancestor && !boneSet.has(ancestor) && ancestor !== bone) continue

    /*
     * 评分不只看"最近"，还要看方向是否与"远离重心"一致：
     * 真实骨架里子骨骼总是从父级继续向外延伸，因此 (自身 - 候选父级) 的方向
     * 应当与 (自身 - 重心) 大致同向。只按最近距离选，脊柱上的骨骼会被横向的
     * 邻近骨骼抢走父级，画出横着连的错线（本项目实测出现过）。
     */
    /*
     * 自身恰好在重心上（例如只有一根根骨骼、或骨架对称中心）时没有"向外"方向可用，
     * 此时退化为"只看距离 + 最近的更靠近重心者"，不再要求方向一致。
     * 早期这里直接 `continue` 跳过，导致这类骨骼连同它下面的整条链都失去父子信息。
     */
    const boneOutward = new Vector3().subVectors(head, centroid)
    const hasOutward = boneOutward.lengthSq() > 1e-12
    if (hasOutward) boneOutward.normalize()

    let bestParent = null
    let bestScore = -Infinity
    for (const candidate of entries) {
      if (candidate.bone === bone) continue
      /*
       * 成环保护：候选的子树里若包含自己，说明候选其实是自己的后代，不能反过来当父级。
       * 没有这条，扁平推断会把父子关系接成环（本项目的实锤 bug：
       * hips 被认成 arm 的子级，arm 又被认成 chest 的子级，`tail` 最终算到原点）。
       */
      if (isAncestorOf(candidate.bone, bone)) continue

      /*
       * 候选必须在对象树上**不比自身更深**（父级只会更浅或同级）。
       * 这一条替掉了原来的"更靠近重心"判据 —— 后者在不对称骨架上会挑错根骨骼。
       */
      if (treeDepth.get(candidate.bone) > treeDepth.get(bone)) continue
      /*
       * 同级候选（深度相同，典型的扁平骨架）再用"更靠近重心"约束方向：
       * 子骨骼在父级外侧，因此父级离重心更近。等号用于排除对称骨骼互认。
       */
      if (
        treeDepth.get(candidate.bone) === treeDepth.get(bone) &&
        distanceToCentroid.get(candidate.bone) >= distanceToCentroid.get(bone) - 1e-9
      ) {
        continue
      }

      const distance = head.distanceTo(candidate.head)
      if (distance <= 1e-6) continue

      let score = -distance
      if (hasOutward) {
        const direction = new Vector3().subVectors(head, candidate.head).divideScalar(distance)
        // 方向一致性（-1~1）：1 表示候选父级正好在"重心 → 自身"这条射线上
        const alignment = direction.dot(boneOutward)
        if (alignment <= 0) continue
        /*
         * 综合评分：方向一致性为主，距离近为辅。
         * 方向权重更高是刻意的 —— 骨架的"链"本质上就是方向连续的，
         * 距离只在同向候选之间做取舍。
         */
        score = alignment * 1000 - distance
      }
      if (score > bestScore) {
        bestScore = score
        bestParent = candidate.bone
      }
    }
    if (bestParent) parents.set(bone, bestParent)
  }

  return parents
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
    /**
     * 骨架拓扑缓存（骨骼 → 逻辑父骨骼）。
     *
     * 为什么必须缓存：`update()` 在播放动画时**每帧**都会调用，而推断拓扑是 O(n²)
     * （每根骨骼都要和其他所有骨骼比距离）。骨架的父子关系在模型生命周期内不变，
     * 因此只在 attach 时算一次，形状变化交给顶点的世界坐标去体现。
     */
    this.parentMap = null
    /** 上一次推断的退化统计，便于排障"为什么骨架看起来不对" */
    this.topology = { bones: 0, isolated: 0 }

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
    /*
     * 先去重再统计与建拓扑：模型里可能存在"同名且重合"的两套骨架
     * （Mixamo 的 Beta_Surface / Beta_Joints 就是如此），
     * 不去重的话重复骨骼会画出一堆与主链无关的小菱形（见 dedupeBones 的说明）。
     */
    const allBones = dedupeBones(collectBones(root))
    this.boneCount = allBones.length
    /*
     * 拓扑只在这里算一次（见 parentMap 的说明）：update() 会被动画逐帧调用，
     * 而拓扑推断是 O(n²)。注意用的是**全部骨骼**而不是当前可见的骨骼 ——
     * 隐藏一根骨骼不应该让它下面整条链的父子关系断掉。
     */
    this.parentMap = inferBoneHierarchy(
      allBones.map((bone) => ({
        bone,
        head: new Vector3().setFromMatrixPosition(bone.matrixWorld),
      })),
    )
    this.topology = {
      bones: this.boneCount,
      isolated: [...this.parentMap.keys()].length === 0 ? this.boneCount : countRoots(this.parentMap, this.boneCount),
    }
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
    this.parentMap = null
    this.topology = { bones: 0, isolated: 0 }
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

    /*
     * 可见骨骼同样要去重：`parentMap` 是按去重后的骨骼建的，
     * 若这里传入含重复项的列表，重复骨骼会因为不在 parentMap 里而被当成孤立骨骼。
     */
    const bones = dedupeBones(collectVisibleBones(this.modelRoot))
    this.ensureCapacity(bones.length)

    /*
     * 兜底长度按骨架整体尺度取：单根骨骼 / 无子骨骼的链末端推不出朝向时，
     * 用一个与模型大小相称的长度，而不是写死 1 米（毫米单位的模型会变成一根看不见的线）。
     */
    const box = computeBoneBox(this.modelRoot)
    const extent = box ? Math.max(box.getSize(new Vector3()).length(), 1e-6) : 1
    const fallbackLength = extent * BONE_FALLBACK_LENGTH_RATIO

    /*
     * 传缓存的拓扑：update() 在播放动画时逐帧触发，拓扑推断是 O(n²)，不能每帧重算。
     * 顶点坐标仍然每帧重新读世界矩阵（动画会改骨骼姿态）。
     */
    const segments = computeBoneSegments(bones, { fallbackLength, parentMap: this.parentMap })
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
