import { Bone, BoxGeometry, Box3, Group, Mesh, MeshStandardMaterial, Scene, Vector3 } from 'three'
import { describe, expect, it, vi } from 'vitest'

import {
  BoneOverlay,
  SKELETON_JOINT_SIZE,
  analyzeModel,
  collectBones,
  collectVisibleBones,
  computeBoneBox,
  hasRenderableGeometry,
  measureModelBox,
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

describe('BoneOverlay', () => {
  it('需要 Scene，否则立即报错', () => {
    expect(() => new BoneOverlay(null)).toThrow()
  })

  it('默认不可见且没有模型时不画任何东西', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    expect(overlay.visible).toBe(false)
    expect(overlay.group.visible).toBe(false)
    expect(overlay.update()).toEqual({ segments: 0, joints: 0 })
  })

  it('attach 后显示时按父子关系画出线段与关节', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 3 })

    overlay.attach(root)
    overlay.setVisible(true)

    // 3 根骨骼 → 3 个关节；根骨骼没有骨骼父级 → 2 条线段
    expect(overlay.boneCount).toBe(3)
    expect(overlay.drawn).toEqual({ segments: 2, joints: 3 })
    expect(overlay.group.visible).toBe(true)
    expect(overlay.lineGeometry.drawRange.count).toBe(4)
    expect(overlay.jointGeometry.drawRange.count).toBe(3)
  })

  /*
   * 回归：只有关节点、没有连线。
   *
   * 原实现共用一个模块级临时向量取"自身坐标"，取"父骨骼坐标"时它被覆盖，
   * 线段的第二个端点于是等于父骨骼坐标 —— 两端点重合、长度为 0，
   * 屏幕上就只剩关节点。只断言"线段数量"发现不了它，必须断言**端点坐标**。
   */
  it('每条线段的两个端点分别落在父骨骼与子骨骼上（不能重合）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })

    overlay.attach(root)
    overlay.setVisible(true)

    // buildBoneOnlyModel 里每根骨骼相对父级 y+1，根骨骼位于 y=1
    const expected = [
      { parent: [0, 1, 0], child: [0, 2, 0] }, // bone-0 → bone-1
      { parent: [0, 2, 0], child: [0, 3, 0] }, // bone-1 → bone-2
    ]

    const attr = overlay.lineGeometry.getAttribute('position')
    expected.forEach((segment, index) => {
      const offset = index * 2
      expect([attr.getX(offset), attr.getY(offset), attr.getZ(offset)]).toEqual(segment.parent)
      expect([
        attr.getX(offset + 1),
        attr.getY(offset + 1),
        attr.getZ(offset + 1),
      ]).toEqual(segment.child)
      // 线段长度必须非零，否则"画了但看不见"
      expect(attr.getY(offset)).not.toBeCloseTo(attr.getY(offset + 1), 6)
    })

    // 关节点同样落在各自的骨骼上
    const jointAttr = overlay.jointGeometry.getAttribute('position')
    const jointPositions = [0, 1, 2].map((index) => [
      jointAttr.getX(index),
      jointAttr.getY(index),
      jointAttr.getZ(index),
    ])
    expect(jointPositions).toEqual([
      [0, 1, 0],
      [0, 2, 0],
      [0, 3, 0],
    ])
    expect(bones).toHaveLength(3)
  })

  it('只有一根骨骼时仍画得出关节（SkeletonHelper 在这里会一段线都没有）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root } = buildBoneOnlyModel({ bones: 1 })
    overlay.attach(root)
    overlay.setVisible(true)

    expect(overlay.drawn.segments).toBe(0)
    expect(overlay.drawn.joints).toBe(1)
    expect(overlay.jointGeometry.drawRange.count).toBe(1)
  })

  it('隐藏的骨骼不进入绘制（与层级树的隐藏语义一致）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)
    expect(overlay.drawn.joints).toBe(3)

    // 隐藏末端的 head：它自己不再画，前面两根骨骼与它们之间的连线保留
    bones[2].visible = false
    overlay.update()
    expect(overlay.drawn).toEqual({ segments: 1, joints: 2 })
  })

  it('隐藏中间骨骼会连带隐藏整棵子树（父级隐藏即子树不可见）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    const { root, bones } = buildBoneOnlyModel({ bones: 3 })
    overlay.attach(root)
    overlay.setVisible(true)

    bones[1].visible = false
    overlay.update()
    // 只剩根骨骼：1 个关节、没有连线（它的父级不是骨骼）
    expect(overlay.drawn).toEqual({ segments: 0, joints: 1 })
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
    expect(overlay.drawn.joints).toBe(0)

    overlay.setVisible(true)
    expect(overlay.group.visible).toBe(true)
    expect(overlay.drawn.joints).toBe(2)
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
    expect(overlay.jointGeometry.drawRange.count).toBe(0)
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
    const jointDispose = vi.spyOn(overlay.joints.material, 'dispose')
    overlay.dispose()

    expect(lineDispose).toHaveBeenCalledTimes(1)
    expect(jointDispose).toHaveBeenCalledTimes(1)
    expect(overlay.group.parent).toBe(null)
    expect(overlay.modelRoot).toBe(null)
  })

  it('关节标记按屏幕像素绘制（模型尺度差异不影响可见性）', () => {
    const scene = new Scene()
    const overlay = new BoneOverlay(scene)
    expect(overlay.joints.material.sizeAttenuation).toBe(false)
    expect(overlay.joints.material.size).toBe(SKELETON_JOINT_SIZE)
    // 骨骼是结构信息：被网格包住也要看得见
    expect(overlay.joints.material.depthTest).toBe(false)
    expect(overlay.lines.material.depthTest).toBe(false)
  })
})
