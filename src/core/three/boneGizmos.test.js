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
  computeBoneSegments,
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
describe('computeBoneSegments（推导 head/tail）', () => {
  it('有子骨骼时 tail 落在子骨骼位置（骨骼为驱动子骨骼而存在）', () => {
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    const segments = computeBoneSegments(collectBones(root))
    const [first, second, third] = segments

    // bone-0 在 y=1，其子 bone-1 在 y=2
    expect(first.head.toArray()).toEqual([0, 1, 0])
    expect(first.tail.toArray()).toEqual([0, 2, 0])
    expect(first.length).toBeCloseTo(1, 6)
    expect(second.tail.toArray()).toEqual([0, 3, 0])
    // 末端的 bone-2 无子骨骼，走"沿父方向延长"
    expect(third.head.toArray()).toEqual([0, 3, 0])
    expect(third.tail.toArray()).toEqual([0, 4, 0])
    expect(bones).toHaveLength(3)
  })

  /*
   * 早期实现用"子骨骼位置均值"当 tail，实测在真实绑定骨架上不合格：
   * 骨盆这类分叉节点的均值会落在各子骨骼中间，长度被压得很短甚至趋近 0，
   * 看起来像骨骼缩成一团。现在改成取**方向最接近均值方向的那个真实子骨骼**，
   * 长度与朝向都稳定，且 tail 落在真实骨骼位置上（首尾相连）。
   */
  it('多个子骨骼时 tail 落在最接近平均方向的那个子骨骼上（不是算术均值）', () => {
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

    const segment = computeBoneSegments(collectBones(root)).find((item) => item.bone === parent)
    // 均值方向约 (0.49, 0.87)；childB (0.2,2) 与它更一致，故 tail 落在 childB
    expect(segment.tail.x).toBeCloseTo(0.2, 6)
    expect(segment.tail.y).toBeCloseTo(2, 6)
    // 长度必须是真实骨骼间距，而不是趋于 0 的一小段
    expect(segment.length).toBeCloseTo(Math.hypot(0.2, 2), 6)
  })

  it('叶子骨骼沿自身相对父骨骼的方向等长延长', () => {
    const root = new Group()
    const a = new Bone()
    a.position.set(0, 0, 0)
    const b = new Bone()
    b.position.set(3, 4, 0) // 长度 5，方向 (0.6, 0.8, 0)
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const leaf = computeBoneSegments(collectBones(root)).find((item) => item.bone === b)
    // 沿同一方向再延长 5 → (6, 8, 0)
    expect(leaf.tail.x).toBeCloseTo(6, 6)
    expect(leaf.tail.y).toBeCloseTo(8, 6)
    expect(leaf.length).toBeCloseTo(5, 6)
  })

  it('单根骨骼推导不出方向时用 fallbackLength 兜底，仍然有长度', () => {
    const root = new Group()
    const only = new Bone()
    root.add(only)
    root.updateWorldMatrix(true, true)

    const segment = computeBoneSegments(collectBones(root), { fallbackLength: 2 })[0]
    expect(segment.length).toBeCloseTo(2, 6)
    expect(segment.tail.distanceTo(segment.head)).toBeCloseTo(2, 6)
  })

  it('子骨骼与自身重合（退化绑定）时不当成有效子骨骼，继续走兜底', () => {
    const root = new Group()
    const a = new Bone()
    const b = new Bone() // 位置与 a 完全相同
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const segment = computeBoneSegments(collectBones(root), { fallbackLength: 3 }).find(
      (item) => item.bone === a,
    )
    expect(segment.length).toBeCloseTo(3, 6)
  })

  it('空输入返回空数组，不抛错', () => {
    expect(computeBoneSegments([])).toEqual([])
    expect(computeBoneSegments(null)).toEqual([])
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

    const segments = computeBoneSegments(collectBones(root))
    // 一根都不该落到兜底（hasChain=false 即孤立）
    expect(segments.filter((item) => !item.hasChain)).toEqual([])

    const byName = new Map(segments.map((item) => [item.bone.name, item]))
    // 每根骨骼的 tail 必须正好落在子骨骼的 head 上（首尾相连）
    expect(byName.get('hips').tail.toArray()).toEqual([0, 1, 0])
    expect(byName.get('spine').tail.toArray()).toEqual([0, 2, 0])
    expect(byName.get('chest').tail.toArray()).toEqual([1, 2, 0])
    expect(byName.get('arm').tail.toArray()).toEqual([2, 2, 0])
  })

  it('根骨骼即使 chainDepth=0 也不被当成孤立骨骼（否则正确 tail 会被重心方向覆盖）', () => {
    const root = new Group()
    const a = new Bone()
    a.name = 'a'
    const b = new Bone()
    b.name = 'b'
    b.position.set(0, 1, 0)
    a.add(b)
    root.add(a)
    root.updateWorldMatrix(true, true)

    const segment = computeBoneSegments(collectBones(root)).find((item) => item.bone === a)
    expect(segment.chainDepth).toBe(0) // 根骨骼本来就没有父级
    expect(segment.hasChain).toBe(true) // 但它有子级，是有连接的一环
    expect(segment.tail.toArray()).toEqual([0, 1, 0]) // 不能被"从重心向外"改写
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

    const segments = computeBoneSegments(collectBones(root))
    // 至少不该出现"除根之外全部孤立"的退化
    expect(segments.filter((item) => item.hasChain).length).toBeGreaterThanOrEqual(3)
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

    const segments = computeBoneSegments(unique)
    expect(segments.filter((item) => !item.hasChain)).toEqual([])
    /*
     * 首尾相连：bone-0 的 tail 落在 bone-1 的 head 上。
     * 每根骨骼相对父级 +1，因此世界坐标依次是 y=1、2、3。
     */
    const byName = new Map(segments.map((item) => [item.bone.name, item]))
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

    const segment = computeBoneSegments(collectBones(root)).find((item) => item.bone === hips)
    // tail 必须落在脊柱上（主干），而不是任一条腿
    expect(segment.tail.toArray()).toEqual([0, 1, 0])
  })

  it('有父方向时按"更顺延父方向"选主干：胸口连脖子而不是肩膀', () => {
    const root = new Group()
    /*
     * 必须让 spine2 处在链条中间（有父方向），否则它会走"根骨骼按子树规模"分支，
     * 测不到这里想验证的"顺延父方向"逻辑。
     */
    const spine1 = new Bone()
    spine1.name = 'spine1'
    spine1.position.set(0, 0, 0)
    root.add(spine1)

    const spine2 = new Bone()
    spine2.name = 'spine2'
    spine2.position.set(0, 1, 0) // 相对 spine1 正上方 → 父方向是 +Y
    spine1.add(spine2)

    // 脖子：正上方，完全顺延（dot = 1）
    const neck = new Bone()
    neck.name = 'neck'
    neck.position.set(0, 1, 0)
    spine2.add(neck)

    // 左右肩：横向偏一点（dot ≈ 0.87），但子树更大
    for (const side of [-1, 1]) {
      const shoulder = new Bone()
      shoulder.name = side < 0 ? 'leftShoulder' : 'rightShoulder'
      shoulder.position.set(side * 0.5, 1, 0)
      spine2.add(shoulder)
      // 给肩加很多子孙，模拟"子树更大"，验证它不会因此抢走主干
      let cursor = shoulder
      for (let index = 0; index < 12; index += 1) {
        const next = new Bone()
        next.position.set(side * 0.2, 0, 0)
        cursor.add(next)
        cursor = next
      }
    }
    root.updateWorldMatrix(true, true)

    const segment = computeBoneSegments(collectBones(root)).find((item) => item.bone === spine2)
    /*
     * tail 必须落在脖子上（更顺延），而不是子孙更多的肩膀。
     * 世界坐标：spine1 在 y=0，spine2 在 y=1，neck 相对 spine2 再 +1 → y=2。
     */
    expect(segment.tail.toArray()).toEqual([0, 2, 0])
    // 确认没有连到肩膀（肩膀的世界坐标是 x=±1.5）
    expect(Math.abs(segment.tail.x)).toBeLessThan(1e-6)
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

  it('attach 后显示时按八面体画出骨骼线（每根骨骼 12 条线段）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })

    overlay.attach(root)
    overlay.setVisible(true)

    expect(overlay.boneCount).toBe(3)
    expect(overlay.drawn).toEqual({ bones: 3, segments: 3 * BONE_EDGE_COUNT })
    expect(overlay.group.visible).toBe(true)
    expect(overlay.lineGeometry.drawRange.count).toBe(3 * BONE_EDGE_COUNT * 2)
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
    expect(overlay.drawn.bones).toBe(3)

    // 隐藏末端的 head：它自己不再画
    bones[2].visible = false
    overlay.update()
    expect(overlay.drawn.bones).toBe(2)
  })

  it('隐藏中间骨骼会连带隐藏整棵子树（父级隐藏即子树不可见）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)

    bones[1].visible = false
    overlay.update()
    // 只剩根骨骼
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
    expect(overlay.drawn.bones).toBe(2)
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
