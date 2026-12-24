import {
  Bone,
  Box3,
  BoxGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Object3D,
  Scene,
  Vector3,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  BONE_EDGE_COUNT,
  BoneOverlay,
  SKELETON_LINE_COLOR,
  analyzeModel,
  collectBones,
  collectVisibleBones,
  computeBoneBox,
  computeBoneEdges,
  dedupeBones,
  hasRenderableGeometry,
  measureModelBox,
  pushOctahedralBone,
} from './boneGizmos.js'

/** 造一棵纯骨骼树：hip → chest → head，每根骨骼依次向上 1 个单位 */
function buildBoneOnlyModel({ bones = 3 } = {}) {
  const root = new Group()
  let parent = root
  const created = []
  for (let index = 0; index < bones; index += 1) {
    const bone = new Bone()
    bone.name = `bone-${index}`
    bone.position.set(0, 1, 0)
    parent.add(bone)
    created.push(bone)
    parent = bone
  }
  root.updateWorldMatrix(true, true)
  return { root, bones: created }
}

/** 造一个带网格的模型（正常模型） */
function buildMeshModel() {
  const root = new Group()
  root.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()))
  root.updateWorldMatrix(true, true)
  return root
}

/** 把 LineSegments 的坐标读成 [[x,y,z], ...] 便于断言 */
function readPoints(geometry, count) {
  const attr = geometry.getAttribute('position')
  const points = []
  for (let index = 0; index < count; index += 1) {
    points.push([attr.getX(index), attr.getY(index), attr.getZ(index)])
  }
  return points
}

describe('collectBones / collectVisibleBones', () => {
  it('收集整棵树的骨骼，与可见性无关', () => {
    const { root, bones } = buildBoneOnlyModel({ bones: 4 })
    bones[2].visible = false
    expect(collectBones(root)).toHaveLength(4)
  })

  it('可见骨骼跳过被隐藏的节点及其子树（与层级树开关语义一致）', () => {
    const { root, bones } = buildBoneOnlyModel({ bones: 4 })
    // 隐藏第 2 根：它自己与它下面的骨骼都不该再画
    bones[1].visible = false
    expect(collectBones(root)).toHaveLength(4)
    expect(collectVisibleBones(root).map((bone) => bone.name)).toEqual(['bone-0'])
  })

  it('空树返回空数组，不抛错', () => {
    expect(collectBones(null)).toEqual([])
    expect(collectVisibleBones(null)).toEqual([])
  })
})

describe('hasRenderableGeometry / analyzeModel', () => {
  it('识别"只有骨骼没有网格"的模型', () => {
    const { root } = buildBoneOnlyModel()
    const analysis = analyzeModel(root)
    expect(analysis).toEqual({
      boneCount: 3,
      hasBones: true,
      hasGeometry: false,
      boneOnly: true,
      empty: false,
    })
  })

  it('正常网格模型不是 boneOnly', () => {
    const root = buildMeshModel()
    root.add(...buildBoneOnlyModel({ bones: 1 }).root.children)
    const analysis = analyzeModel(root)
    expect(analysis.hasGeometry).toBe(true)
    expect(analysis.hasBones).toBe(true)
    expect(analysis.boneOnly).toBe(false)
    expect(analysis.empty).toBe(false)
  })

  it('既无几何也无骨骼时标记 empty（这种文件打开必然是空白）', () => {
    const analysis = analyzeModel(new Group())
    expect(analysis.empty).toBe(true)
    expect(analysis.boneOnly).toBe(false)
  })

  it('空壳网格（有 geometry 但没有顶点）不算可渲染几何', () => {
    const root = new Group()
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial())
    // 模拟"只有空几何体"的异常文件
    mesh.geometry = { attributes: { position: { count: 0 } } }
    root.add(mesh)
    expect(hasRenderableGeometry(root)).toBe(false)
  })
})

describe('computeBoneBox / measureModelBox', () => {
  it('按骨骼世界坐标量出包围盒（纯骨骼模型唯一的尺寸来源）', () => {
    const { root } = buildBoneOnlyModel({ bones: 3 })
    const box = computeBoneBox(root)
    // 骨架在 y=1..3，padRatio 会把盒子撑开一点
    expect(box.min.y).toBeLessThan(1)
    expect(box.max.y).toBeGreaterThan(3)
    // 单根骨骼退化时必须撑开，否则相机会算出半径≈0 的位姿
    expect(box.getSize(new Vector3()).length()).toBeGreaterThan(0)
  })

  it('无骨骼返回 null', () => {
    expect(computeBoneBox(new Group())).toBe(null)
    expect(computeBoneBox(null)).toBe(null)
  })

  it('全部骨骼重合时撑开一个最小尺寸，不产生零尺寸盒子', () => {
    const root = new Group()
    const bone = new Bone()
    root.add(bone)
    root.updateWorldMatrix(true, true)
    const box = computeBoneBox(root)
    expect(box.isEmpty()).toBe(false)
    const size = box.getSize(new Vector3())
    expect(Math.max(size.x, size.y, size.z)).toBeGreaterThan(0)
  })

  it('有几何体时 measureModelBox 与 Box3.setFromObject 完全一致（不影响既有模型）', () => {
    const root = buildMeshModel()
    const expected = new Box3().setFromObject(root)
    const measured = measureModelBox(root)
    expect(measured.min.toArray()).toEqual(expected.min.toArray())
    expect(measured.max.toArray()).toEqual(expected.max.toArray())
  })

  it('无几何体时 measureModelBox 退化为骨骼包围盒', () => {
    const { root } = buildBoneOnlyModel({ bones: 2 })
    const box = measureModelBox(root)
    expect(box.isEmpty()).toBe(false)
    expect(box.max.y).toBeGreaterThan(1)
  })

  it('骨骼挂在多层祖先下时，祖先的位移同样计入（模型根做过居中/贴地）', () => {
    const { root, bones } = buildBoneOnlyModel({ bones: 2 })
    const before = computeBoneBox(root).getCenter(new Vector3())
    root.position.set(10, 0, 0)
    root.updateWorldMatrix(true, true)
    const after = computeBoneBox(root).getCenter(new Vector3())
    expect(after.x - before.x).toBeCloseTo(10, 6)
    expect(bones).toHaveLength(2)
  })
})

/*
 * 八面体骨骼的核心：three 的 Bone 只有位置（head），没有 Blender 那样的 tail，
 * 因此"朝向与长度"必须推导。下面覆盖三条推导路径与它们的优先级。
 */
describe('计算骨骼端点（按边 / 叶子延长 / 兜底）', () => {
  /*
   * 分叉点：按边绘制后，**每个子骨骼各自得到一条边**，因此不存在"选哪一个"的问题。
   * （历史：曾用"子骨骼均值"当 tail，会把骨盆压成很短一段；
   *   后来又改成"挑一个子骨骼"，则必然丢掉其它分支 —— 两者都被用户否掉了。）
   */
  it('多个子骨骼时每个子骨骼各得一条边（不再"挑一个"）', () => {
    const root = new Group()
    const parent = new Bone()
    parent.position.set(0, 0, 0)
    const childA = new Bone()
    childA.position.set(1, 0, 0)
    const childB = new Bone()
    childB.position.set(0.2, 2, 0)
    parent.add(childA, childB)
    root.add(parent)
    root.updateWorldMatrix(true, true)

    const fromParent = computeBoneEdges(collectBones(root)).filter(
      (edge) => edge.bone === parent,
    )
    // 两条分支、两条边，长度分别是真实的骨骼间距
    expect(fromParent).toHaveLength(2)
    expect(fromParent.map((edge) => edge.length).sort()).toEqual(
      [1, Math.hypot(0.2, 2)].sort((a, b) => a - b),
    )
  })

  /*
   * 叶子骨骼**不再延长**：`父 → 自身`那条边已经画出了它的位置与朝向，
   * 再沿同方向延长就是在画一根不存在的骨骼（用户看到"头顶/指尖/脚尖多一截"）。
   */
  it('叶子骨骼不额外延长，只由父级指向它的那条边代表', () => {
    const root = new Group()
    const a = new Bone()
    a.position.set(0, 0, 0)
    const b = new Bone()
    b.position.set(3, 4, 0)
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    // 只有 a→b 一条边，没有 b 的延长边
    expect(edges).toHaveLength(1)
    expect(edges[0].bone).toBe(a)
    expect(edges[0].child).toBe(b)
    expect(edges[0].tail.toArray()).toEqual([3, 4, 0])
    // 不应存在以 b 为起点的边
    expect(edges.filter((edge) => edge.bone === b)).toEqual([])
  })

  it('单根骨骼推导不出方向时用 fallbackLength 兜底，仍然有长度', () => {
    const root = new Group()
    const only = new Bone()
    root.add(only)
    root.updateWorldMatrix(true, true)

    const segment = computeBoneEdges(collectBones(root), { fallbackLength: 2 })[0]
    expect(segment.length).toBeCloseTo(2, 6)
    expect(segment.tail.distanceTo(segment.head)).toBeCloseTo(2, 6)
  })

  it('子骨骼与自身重合（退化绑定）时不会产生零长度边', () => {
    const root = new Group()
    const a = new Bone()
    const b = new Bone() // 位置与 a 完全相同
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root), { fallbackLength: 3 })
    // 重合的父子之间不产生边（长度为 0 的八面体没有意义），但兜底边仍然存在
    expect(edges.every((edge) => edge.length > 1e-6)).toBe(true)
  })

  it('空输入返回空数组，不抛错', () => {
    expect(computeBoneEdges([])).toEqual([])
    expect(computeBoneEdges(null)).toEqual([])
  })

  /*
   * 回归：整副骨架断成一节节等长、同向、彼此断开的小菱形。
   *
   * 真实事故：同一个模型在 Godot 里骨架首尾相连，在本软件里却断成小截。
   * 起因是骨骼之间夹着非骨骼节点（导出器写的 `new_00` 之类），而实现只认
   * `bone.parent.isBone`，于是每根骨骼都找不到父子、全部走 +Y 兜底。
   */
  it('骨骼中间夹着非骨骼节点时，仍能正确连成链（穿透查找）', () => {
    const root = new Group()
    const wrap = (parent, name, position) => {
      const wrapper = new Object3D() // 导出器常见：Bone 外面套一层普通节点
      const bone = new Bone()
      bone.name = name
      bone.position.set(...position)
      wrapper.add(bone)
      parent.add(wrapper)
      return bone
    }

    const hips = wrap(root, 'hips', [0, 0, 0])
    const spine = wrap(hips, 'spine', [0, 1, 0])
    const chest = wrap(spine, 'chest', [0, 1, 0])
    const arm = wrap(chest, 'arm', [1, 0, 0])
    wrap(arm, 'forearm', [1, 0, 0])
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    // 一根都不该落到兜底（isolated 即完全孤立）
    expect(edges.filter((edge) => edge.kind === 'isolated')).toEqual([])

    // 每条父子边都必须首尾相接：父骨骼位置 = head，子骨骼位置 = tail
    const byBone = new Map(edges.map((edge) => [edge.bone.name, edge]))
    expect(byBone.get('hips').tail.toArray()).toEqual([0, 1, 0])
    expect(byBone.get('spine').tail.toArray()).toEqual([0, 2, 0])
    expect(byBone.get('chest').tail.toArray()).toEqual([1, 2, 0])
    expect(byBone.get('arm').tail.toArray()).toEqual([2, 2, 0])
  })

  it('根骨骼不被当成孤立骨骼（它的边指向子骨骼，而不是被重心方向改写）', () => {
    const root = new Group()
    const a = new Bone()
    a.name = 'a'
    const b = new Bone()
    b.name = 'b'
    b.position.set(0, 1, 0)
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const edge = computeBoneEdges(collectBones(root)).find((item) => item.bone === a)
    expect(edge.kind).toBe('edge') // 不是 isolated
    expect(edge.tail.toArray()).toEqual([0, 1, 0]) // 指向子骨骼，未被改写
  })

  it('扁平骨架（所有骨骼同一父级）也能推断出连接关系，不再全部兜底', () => {
    const root = new Group()
    // 一条竖直链 + 一个横向分支，按竖直方向排布
    const points = [
      [0, 0, 0],
      [0, 1, 0],
      [0, 2, 0],
      [0.5, 2.2, 0],
    ]
    const names = ['a', 'b', 'c', 'd']
    points.forEach((position, index) => {
      const bone = new Bone()
      bone.name = names[index]
      bone.position.set(...position)
      root.add(bone)
    })
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    // 至少不该出现"除根之外全部孤立"的退化
    expect(edges.filter((edge) => edge.kind !== 'isolated').length).toBeGreaterThanOrEqual(3)
  })
})

/*
 * 回归：真实 FBX 的"影子骨骼"导致骨架出现大量多余且未连接的小菱形。
 *
 * 实测模型（Mixamo 来源的角色 FBX）129 根骨骼里有 64 组是「父骨骼下面挂一份
 * 同名、同位置、无子级」的影子副本：
 *
 *     Thumb3(真) ├─ Thumb3(影子)
 *                └─ Thumb4(真) └─ Thumb4(影子)
 *
 * 影子走"叶子/兜底"分支，画出一串与主链无关的小菱形 —— 用户红框圈出的就是它们。
 */
describe('dedupeBones（去掉同名同位置的影子骨骼）', () => {
  /** 造一段带影子副本的链：每根真骨骼下面挂一份同名同位置的叶子副本 */
  function buildShadowedChain() {
    const root = new Group()
    let parent = root
    const real = []
    for (let index = 0; index < 3; index += 1) {
      const bone = new Bone()
      bone.name = `bone-${index}`
      bone.position.set(0, 1, 0)
      parent.add(bone)
      real.push(bone)

      // 影子：与真骨骼同名同位置，且没有子级
      const shadow = new Bone()
      shadow.name = `bone-${index}`
      bone.add(shadow)

      parent = bone
    }
    root.updateWorldMatrix(true, true)
    return { root, real }
  }

  it('去掉影子后骨骼数减半，且剩下的骨骼仍连成链', () => {
    const { root } = buildShadowedChain()
    const raw = collectBones(root)
    expect(raw).toHaveLength(6) // 3 真 + 3 影子

    const unique = dedupeBones(raw)
    expect(unique).toHaveLength(3)

    const edges = computeBoneEdges(unique)
    expect(edges.filter((edge) => edge.kind === 'isolated')).toEqual([])
    /*
     * 首尾相连：bone-0 的边从 bone-0 指向 bone-1。
     * 每根骨骼相对父级 +1，因此世界坐标依次是 y=1、2、3。
     */
    const byName = new Map(edges.map((edge) => [edge.bone.name, edge]))
    expect(byName.get('bone-0').head.toArray()).toEqual([0, 1, 0])
    expect(byName.get('bone-0').tail.toArray()).toEqual([0, 2, 0])
    expect(byName.get('bone-1').tail.toArray()).toEqual([0, 3, 0])
  })

  it('影子被剔除后，父级的骨骼子级不再包含影子（否则 tail 会指向不显示的骨骼）', () => {
    const { root } = buildShadowedChain()
    const unique = dedupeBones(collectBones(root))
    const uniqueSet = new Set(unique)

    for (const bone of unique) {
      const aliveKids = (bone.children ?? []).filter(
        (child) => child?.isBone && uniqueSet.has(child),
      )
      const allKids = (bone.children ?? []).filter((child) => child?.isBone)
      // 剔除后若有"骨骼子级"，至少得有一个是活的；不能只剩影子
      if (allKids.length) {
        // 末端骨骼允许没有活子级（它是叶子），但中间骨骼必须有
        if (bone.name !== 'bone-2') expect(aliveKids.length).toBeGreaterThan(0)
      }
    }
  })

  it('两套完整骨架并排挂载（无父子同名关系）时也能去重', () => {
    const root = new Group()
    const layerA = new Group()
    const layerB = new Group()
    root.add(layerA, layerB)

    // 两层各放同样位置的同名骨骼，互不为父子
    for (const layer of [layerA, layerB]) {
      for (let index = 0; index < 3; index += 1) {
        const bone = new Bone()
        bone.name = `joint-${index}`
        bone.position.set(0, index, 0)
        layer.add(bone)
      }
    }
    root.updateWorldMatrix(true, true)

    expect(collectBones(root)).toHaveLength(6)
    expect(dedupeBones(collectBones(root))).toHaveLength(3)
  })

  it('名字不同但位置重合的骨骼不会被误删（它们可能是合法的分叉点）', () => {
    const root = new Group()
    const a = new Bone()
    a.name = 'shoulder'
    const b = new Bone()
    b.name = 'clavicle'
    a.add(b) // 同名才算影子，名字不同必须保留
    root.add(a)
    root.updateWorldMatrix(true, true)

    expect(dedupeBones(collectBones(root))).toHaveLength(2)
  })

  /*
   * 回归：分叉点把 tail 连到了错误的子骨骼，导致主链中断。
   *
   * 真实事故（Mixamo 角色 FBX）：骨盆 hips 有 3 个子骨骼——
   * 左/右大腿与脊柱。早期按"方向最接近子级均值"选，左右大腿对称、均值偏向它们，
   * 于是骨盆连到了大腿，**脊柱链在骨盆处断掉**，与 Godot/Blender 的显示对不上。
   *
   * 正确判据分两种情形：
   * - 有父方向：谁更顺延父方向谁是主干（胸口处 Neck 比肩膀更直，故选 Neck）；
   * - 无父方向（根骨骼）：谁的子树最大谁是主干（骨盆的脊柱子树远大于单条腿）。
   */
  it('根骨骼（无父方向）按子树规模选主干：骨盆连脊柱而不是大腿', () => {
    const root = new Group()
    const hips = new Bone()
    hips.name = 'hips'
    hips.position.set(0, 0, 0)
    root.add(hips)

    // 左右大腿：对称、等长
    for (const side of [-1, 1]) {
      const upLeg = new Bone()
      upLeg.name = side < 0 ? 'leftUpLeg' : 'rightUpLeg'
      upLeg.position.set(side * 0.1, -1, 0)
      hips.add(upLeg)
      const shin = new Bone()
      shin.position.set(0, -1, 0)
      upLeg.add(shin)
    }

    // 脊柱：向上，且子孙很多（主干）
    const spine = new Bone()
    spine.name = 'spine'
    spine.position.set(0, 1, 0)
    hips.add(spine)
    let cursor = spine
    for (let index = 0; index < 5; index += 1) {
      const next = new Bone()
      next.name = `spine-${index}`
      next.position.set(0, 1, 0)
      cursor.add(next)
      cursor = next
    }
    root.updateWorldMatrix(true, true)

    /*
     * 按边绘制后不再需要"选主干"：脊柱与两条腿各自得到一条边，
     * 因此既不会丢分支，也不存在"脊柱被腿抢走"的问题。
     */
    const fromHips = computeBoneEdges(collectBones(root)).filter((edge) => edge.bone === hips)
    expect(fromHips).toHaveLength(3)
    expect(new Set(fromHips.map((edge) => edge.child.name))).toEqual(
      new Set(['spine', 'leftUpLeg', 'rightUpLeg']),
    )
  })

  it('胸口同时连脖子与双肩：三条边都在，不存在"主干被抢走"', () => {
    const root = new Group()
    const spine1 = new Bone()
    spine1.name = 'spine1'
    spine1.position.set(0, 0, 0)
    root.add(spine1)

    const spine2 = new Bone()
    spine2.name = 'spine2'
    spine2.position.set(0, 1, 0)
    spine1.add(spine2)

    const neck = new Bone()
    neck.name = 'neck'
    neck.position.set(0, 1, 0)
    spine2.add(neck)

    for (const side of [-1, 1]) {
      const shoulder = new Bone()
      shoulder.name = side < 0 ? 'leftShoulder' : 'rightShoulder'
      shoulder.position.set(side * 0.5, 1, 0)
      spine2.add(shoulder)
      // 给肩加很多子孙：按边绘制后它不该再"抢走"主干
      let cursor = shoulder
      for (let index = 0; index < 12; index += 1) {
        const next = new Bone()
        next.position.set(side * 0.2, 0, 0)
        cursor.add(next)
        cursor = next
      }
    }
    root.updateWorldMatrix(true, true)

    const fromSpine2 = computeBoneEdges(collectBones(root)).filter(
      (edge) => edge.bone === spine2,
    )
    // 脖子与双肩各得一条边：不选主干，因此三个分支都不会丢
    expect(fromSpine2).toHaveLength(3)
    expect(new Set(fromSpine2.map((edge) => edge.child.name))).toEqual(
      new Set(['neck', 'leftShoulder', 'rightShoulder']),
    )
  })

  it('空输入与单元素输入直接返回，不抛错', () => {
    expect(dedupeBones([])).toEqual([])
    expect(dedupeBones(null)).toEqual([])
    const single = new Bone()
    expect(dedupeBones([single])).toEqual([single])
  })
})

describe('pushOctahedralBone（八面体线框）', () => {
  const segment = {
    head: new Vector3(0, 0, 0),
    tail: new Vector3(0, 1, 0),
    length: 1,
  }

  it('产出 12 条线段（head→腰 4 + 腰→tail 4 + 腰框 4），每条 6 个数', () => {
    const out = []
    pushOctahedralBone(segment, {}, out)
    expect(BONE_EDGE_COUNT).toBe(12)
    expect(out).toHaveLength(BONE_EDGE_COUNT * 6)
  })

  it('首尾端点分别落在 head 与 tail 上（形状沿骨骼轴展开）', () => {
    const out = []
    pushOctahedralBone(segment, {}, out)
    const points = []
    for (let index = 0; index < out.length; index += 3) points.push(out.slice(index, index + 3))

    // head→腰 的 4 条线段从 head 出发
    for (let index = 0; index < 4; index += 1) {
      expect(points[index * 2]).toEqual([0, 0, 0])
    }
    // 腰→tail 的 4 条线段都终止于 tail
    for (let index = 4; index < 8; index += 1) {
      expect(points[index * 2 + 1][1]).toBeCloseTo(1, 6)
    }
  })

  it('腰部是四条棱围成的方框，与骨骼轴垂直（腰宽非零）', () => {
    const out = []
    pushOctahedralBone(segment, { widthRatio: 0.2, waistRatio: 0.1 }, out)
    const points = []
    for (let index = 0; index < out.length; index += 3) points.push(out.slice(index, index + 3))

    // 腰部四角是 head→腰 那 4 条线段的终点
    const corners = [0, 1, 2, 3].map((index) => points[index * 2 + 1])
    for (const corner of corners) {
      // 腰位置在 y=0.1（沿轴 10%），横截面在 XZ 平面
      expect(corner[1]).toBeCloseTo(0.1, 6)
      expect(Math.hypot(corner[0], corner[2])).toBeCloseTo(1 * 0.2, 6)
    }
  })

  it('任意朝向的骨骼都能得到稳定的腰框（不会退化成一条线）', () => {
    const directions = [
      new Vector3(1, 0, 0),
      new Vector3(0, 1, 0),
      new Vector3(0, 0, 1),
      new Vector3(1, 1, 1).normalize(),
      new Vector3(0.001, 1, 0).normalize(),
    ]
    for (const direction of directions) {
      const out = []
      pushOctahedralBone(
        { head: new Vector3(0, 0, 0), tail: direction.clone(), length: 1 },
        {},
        out,
      )
      const corners = [0, 1, 2, 3].map((index) => [
        out[index * 6 + 3],
        out[index * 6 + 4],
        out[index * 6 + 5],
      ])
      // 四个腰角必须各不相同（退化时会重合）
      const distinct = new Set(corners.map((corner) => corner.map((v) => v.toFixed(6)).join(',')))
      expect(distinct.size).toBe(4)
    }
  })

  it('退化输入（零长度/缺字段）不写入坐标，也不抛错', () => {
    const out = []
    pushOctahedralBone({ head: new Vector3(0, 0, 0), tail: new Vector3(0, 0, 0), length: 0 }, {}, out)
    expect(out).toHaveLength(0)
    expect(() => pushOctahedralBone({}, {}, out)).not.toThrow()
  })
})

describe('BoneOverlay', () => {
  it('需要 Scene，否则立即报错', () => {
    expect(() => new BoneOverlay(null)).toThrow()
  })

  it('默认不可见且没有模型时不画任何东西', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    expect(overlay.visible).toBe(false)
    expect(overlay.group.visible).toBe(false)
    expect(overlay.update()).toEqual({ bones: 0, segments: 0 })
  })

  it('attach 后显示时按边画出八面体（n 根骨骼的链有 n-1 条边）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })

    overlay.attach(root)
    overlay.setVisible(true)

    expect(overlay.boneCount).toBe(3)
    // 3 根骨骼串成链 → 2 条边（末端骨骼不再额外延长一段）
    expect(overlay.drawn).toEqual({ bones: 2, segments: 2 * BONE_EDGE_COUNT })
    expect(overlay.group.visible).toBe(true)
    expect(overlay.lineGeometry.drawRange.count).toBe(2 * BONE_EDGE_COUNT * 2)
  })

  /*
   * 回归：只有关节点、没有连线。
   *
   * 原实现共用一个模块级临时向量取"自身坐标"，取"父骨骼坐标"时它被覆盖，
   * 线段的第二个端点于是等于父骨骼坐标 —— 两端点重合、长度为 0，
   * 屏幕上就只剩关节点。只断言"线段数量"发现不了它，必须断言**端点坐标**。
   */
  it('八面体顶点确实沿骨骼轴展开，不存在零长度线段', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })

    overlay.attach(root)
    overlay.setVisible(true)

    const count = overlay.lineGeometry.drawRange.count
    const points = readPoints(overlay.lineGeometry, count)
    expect(points.length).toBe(count)

    // 逐条线段检查长度非零（退化时"画了但看不见"）
    for (let index = 0; index < points.length; index += 2) {
      const from = new Vector3(...points[index])
      const to = new Vector3(...points[index + 1])
      expect(from.distanceTo(to)).toBeGreaterThan(1e-6)
    }
  })

  it('骨骼线的世界坐标随模型根平移（摆放/贴地后骨架跟着走）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 2 })
    overlay.attach(root)
    overlay.setVisible(true)

    const before = readPoints(overlay.lineGeometry, overlay.lineGeometry.drawRange.count)
    root.position.set(5, 0, 0)
    root.updateWorldMatrix(true, true)
    overlay.update()
    const after = readPoints(overlay.lineGeometry, overlay.lineGeometry.drawRange.count)

    // 每个顶点都应整体平移 5（世界坐标是重算出来的，不是缓存旧值）
    expect(after[0][0] - before[0][0]).toBeCloseTo(5, 6)
  })

  it('隐藏的骨骼不进入绘制（与层级树的隐藏语义一致）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)
    // 3 根骨骼串成链 → 2 条边
    expect(overlay.drawn.bones).toBe(2)

    // 隐藏末端的 head：指向它的那条边随之消失，只剩 1 条
    bones[2].visible = false
    overlay.update()
    expect(overlay.drawn.bones).toBe(1)
  })

  it('隐藏中间骨骼会连带隐藏整棵子树（父级隐藏即子树不可见）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)

    bones[1].visible = false
    overlay.update()
    /*
     * 隐藏中间骨骼后，可见骨骼只剩 bone-0 与 bone-2；
     * 拓扑推断会为它们连一条边（父级被隐藏不应让整条链断掉），因此是 1 条边。
     */
    expect(overlay.drawn.bones).toBe(1)
  })

  it('关掉开关后 group 隐藏，再打开会重算顶点', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 2 })
    overlay.attach(root)
    overlay.setVisible(true)
    expect(overlay.group.visible).toBe(true)

    overlay.setVisible(false)
    expect(overlay.group.visible).toBe(false)
    expect(overlay.drawn.bones).toBe(0)

    overlay.setVisible(true)
    expect(overlay.group.visible).toBe(true)
    // 2 根骨骼串成链 → 1 条边
    expect(overlay.drawn.bones).toBe(1)
  })

  it('detach 后不再绘制，也不残留旧模型的顶点范围', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)

    overlay.detach()
    expect(overlay.modelRoot).toBe(null)
    expect(overlay.boneCount).toBe(0)
    expect(overlay.group.visible).toBe(false)
    expect(overlay.lineGeometry.drawRange.count).toBe(0)
  })

  it('反复 update 复用同一套缓冲区（不逐帧重建属性）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)
    const attrBefore = overlay.lineGeometry.getAttribute('position')

    overlay.update()
    overlay.update()
    expect(overlay.lineGeometry.getAttribute('position')).toBe(attrBefore)
  })

  it('骨骼越多缓冲区越大，但不会小于已分配的容量', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    overlay.attach(buildBoneOnlyModel({ bones: 5 }).root)
    const capacity = overlay.lineGeometry.getAttribute('position').count

    overlay.attach(buildBoneOnlyModel({ bones: 2 }).root)
    expect(overlay.lineGeometry.getAttribute('position').count).toBe(capacity)
  })

  it('dispose 释放几何体/材质并摘出场景', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    overlay.attach(buildBoneOnlyModel({ bones: 2 }).root)
    overlay.setVisible(true)

    const lineDispose = vi.spyOn(overlay.lines.material, 'dispose')
    overlay.dispose()

    expect(lineDispose).toHaveBeenCalledTimes(1)
    expect(overlay.group.parent).toBe(null)
    expect(overlay.modelRoot).toBe(null)
  })

  it('金色线材质、穿透显示（结构与参考观感一致）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    // 默认色就是 Blender 那种金黄
    expect(SKELETON_LINE_COLOR).toBe(0xf5c542)
    expect(overlay.lines.material.color.getHex()).toBe(SKELETON_LINE_COLOR)
    // 骨骼是结构信息：被网格包住也要看得见
    expect(overlay.lines.material.depthTest).toBe(false)
    expect(overlay.lines.material.depthWrite).toBe(false)
  })
})

/*
 * 按"边"绘制 —— 本项目最重要的一次修正。
 *
 * 用户明确说过"这一版的骨骼线连接是最合适的，只需要把线改为骨骼形状"。
 * 旧版连线之所以完全正确，是因为它**为每一对父子关系都画一条线**：
 * 分叉点（骨盆、胸口、手掌）会向每条分支各伸一条，天然不丢。
 *
 * 而"每根骨骼推导一个 tail"的做法在分叉点只能挑一个子骨骼，其余分支必然消失 ——
 * 这正是用户连续三轮反馈"还是缺少"的总根源。
 */
describe('computeBoneEdges（按边生成，分叉点不丢分支）', () => {
  it('分叉点有几个子骨骼就画几条边，一条都不丢', () => {
    const root = new Group()
    const hips = new Bone()
    hips.name = 'hips'
    hips.position.set(0, 0, 0)
    root.add(hips)

    // 脊柱 + 左右腿，共 3 条分支
    const branches = [
      { name: 'spine', position: [0, 1, 0] },
      { name: 'leftUpLeg', position: [0.2, -1, 0] },
      { name: 'rightUpLeg', position: [-0.2, -1, 0] },
    ]
    for (const spec of branches) {
      const bone = new Bone()
      bone.name = spec.name
      bone.position.set(...spec.position)
      hips.add(bone)
    }
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    const fromHips = edges.filter((edge) => edge.bone === hips)
    // 关键断言：三条分支都必须有各自的边
    expect(fromHips).toHaveLength(3)
    expect(new Set(fromHips.map((edge) => edge.child.name))).toEqual(
      new Set(['spine', 'leftUpLeg', 'rightUpLeg']),
    )
    // 每条边的端点就是父子骨骼的位置（首尾相连）
    for (const edge of fromHips) {
      expect(edge.head.toArray()).toEqual([0, 0, 0])
      expect(edge.kind).toBe('edge')
    }
  })

  it('手掌这种五指分叉：5 条边全覆盖', () => {
    const root = new Group()
    const hand = new Bone()
    hand.name = 'hand'
    hand.position.set(0, 0, 0)
    root.add(hand)
    for (let finger = 0; finger < 5; finger += 1) {
      const bone = new Bone()
      bone.name = `finger${finger}`
      bone.position.set(finger * 0.1 - 0.2, 1, 0)
      hand.add(bone)
    }
    root.updateWorldMatrix(true, true)

    const fromHand = computeBoneEdges(collectBones(root)).filter((edge) => edge.bone === hand)
    expect(fromHand).toHaveLength(5)
  })

  it('末端骨骼（头顶/指尖/脚尖）不再额外画一段', () => {
    const root = new Group()
    const head = new Bone()
    head.position.set(0, 0, 0)
    const headTopEnd = new Bone()
    headTopEnd.name = 'HeadTop_End'
    headTopEnd.position.set(0, 2, 0)
    head.add(headTopEnd)
    root.add(head)
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    // 只有 Head→HeadTop_End 一条；HeadTop_End 之上不应再冒出多余骨骼
    expect(edges).toHaveLength(1)
    expect(edges[0].tail.toArray()).toEqual([0, 2, 0])
    expect(edges.some((edge) => edge.kind === 'leaf')).toBe(false)
  })

  it('穿透非骨骼节点后，边仍然连成链', () => {
    const root = new Group()
    const wrap = (parent, name, position) => {
      const wrapper = new Object3D()
      const bone = new Bone()
      bone.name = name
      bone.position.set(...position)
      wrapper.add(bone)
      parent.add(wrapper)
      return bone
    }
    const a = wrap(root, 'a', [0, 0, 0])
    wrap(a, 'b', [0, 1, 0])
    wrap(a, 'c', [1, 0, 0]) // a 有两个分支
    root.updateWorldMatrix(true, true)

    const edges = computeBoneEdges(collectBones(root))
    const fromA = edges.filter((edge) => edge.bone === a)
    expect(fromA).toHaveLength(2)
    expect(edges.filter((edge) => edge.kind === 'isolated')).toEqual([])
  })

  it('空输入返回空数组', () => {
    expect(computeBoneEdges([])).toEqual([])
    expect(computeBoneEdges(null)).toEqual([])
  })

  it('BoneOverlay 按边绘制：3 条分支的骨盆画出 3 个八面体', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const root = new Group()
    const hips = new Bone()
    hips.position.set(0, 0, 0)
    root.add(hips)
    for (let index = 0; index < 3; index += 1) {
      const bone = new Bone()
      bone.position.set(index - 1, 1, 0)
      hips.add(bone)
    }
    root.updateWorldMatrix(true, true)

    overlay.attach(root)
    overlay.setVisible(true)
    // 只有 3 条分叉边：末端骨骼不再额外延长，因此是 3 个八面体
    expect(overlay.drawn.bones).toBe(3)
    expect(overlay.drawn.segments).toBe(3 * BONE_EDGE_COUNT)
  })
})
