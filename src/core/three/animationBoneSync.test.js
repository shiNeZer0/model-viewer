/**
 * 骨架刷新契约测试（回归：拖时间轴 / 点停止后骨骼不刷新）。
 *
 * 为什么要单独测这一层：骨架叠加层的顶点是**一次性按世界坐标写进缓冲**的，
 * 所以"模型姿势变了 → 必须重算骨架"这条因果链一旦断掉，画面就会是
 * "模型动了、骨架停在旧位置"。而这个断点出现在**引擎的调度判断**里，
 * 不在动画控制器也不在骨架本身 —— 两边各自都测过了，链路仍然可以断。
 *
 * 真实事故：`updateAnimation` 用 `animation.playing` 当判据，而拖动时间轴、
 * 点停止、切换片段这三条路径都在**动作已暂停**的前提下靠 `mixer.update(0)`
 * 立即改写姿态 —— playing 是 false，于是骨架永远不更新。
 *
 * 这里不建 ViewerEngine（它需要 WebGL 上下文），而是把 `syncBonesToPose`
 * 挂到一个最小对象上跑：该方法是纯调度逻辑，只读 poseRevision 与调 bones.update()。
 */

import { AnimationClip, Group, VectorKeyframeTrack } from 'three'
import { describe, expect, it, vi } from 'vitest'

import { AnimationController } from './animation.js'
import { ViewerEngine } from './ViewerEngine.js'

/** 造一个 2 秒内 x: 0 → 10 → 0 的真实动画 */
function buildController() {
  const root = new Group()
  const track = new VectorKeyframeTrack('.position', [0, 1, 2], [0, 0, 0, 10, 0, 0, 0, 0, 0])
  const clip = new AnimationClip('位移测试', 2, [track])
  return { root, controller: new AnimationController(root, [clip]) }
}

/**
 * 造一个只具备 syncBonesToPose 所需字段的"引擎壳子"。
 * 直接复用真实原型上的方法，避免测试复制一份实现（否则测的是副本而不是真代码）。
 */
function buildEngineShell(controller) {
  const update = vi.fn()
  const shell = Object.create(ViewerEngine.prototype)
  shell.animation = controller
  shell.lastBonePoseRevision = -1
  shell.bones = { update }
  shell.markShadowDirty = vi.fn()
  return { shell, update, markShadowDirty: shell.markShadowDirty }
}

describe('骨架与姿势同步（syncBonesToPose）', () => {
  it('拖动时间轴后重算骨架（此时 playing 为 false，正是原缺陷场景）', () => {
    const { controller } = buildController()
    controller.selectClip(0)
    const { shell, update, markShadowDirty } = buildEngineShell(controller)

    // 首次同步把状态拉到当前姿势，清掉调用记录后只看拖动引起的重算
    shell.syncBonesToPose()
    update.mockClear()
    markShadowDirty.mockClear()

    controller.seekNormalized(0.75)
    expect(controller.getState().playing).toBe(false)

    expect(shell.syncBonesToPose()).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
    expect(markShadowDirty).toHaveBeenCalledTimes(1)
  })

  it('点停止后重算骨架（回到第 0 帧同样是改写姿态）', () => {
    const { controller } = buildController()
    controller.selectClip(0)
    controller.play()
    controller.update(0.6)
    const { shell, update } = buildEngineShell(controller)
    shell.syncBonesToPose()
    update.mockClear()

    controller.stop()
    expect(controller.getState().playing).toBe(false)

    expect(shell.syncBonesToPose()).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('切换片段后重算骨架', () => {
    const root = new Group()
    const first = new AnimationClip('第一段', 2, [
      new VectorKeyframeTrack('.position', [0, 2], [0, 0, 0, 10, 0, 0]),
    ])
    const second = new AnimationClip('第二段', 1, [
      new VectorKeyframeTrack('.position', [0, 1], [0, 0, 0, 5, 5, 5]),
    ])
    const controller = new AnimationController(root, [first, second])
    controller.selectClip(0)

    const { shell, update } = buildEngineShell(controller)
    shell.syncBonesToPose()
    update.mockClear()

    controller.selectClip(1)
    expect(shell.syncBonesToPose()).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('暂停空转不重算骨架（否则每帧白写 O(骨骼数) 的顶点缓冲）', () => {
    const { controller } = buildController()
    controller.selectClip(0)
    controller.play()
    controller.update(0.2)
    controller.pause()

    const { shell, update } = buildEngineShell(controller)
    shell.syncBonesToPose()
    update.mockClear()

    // 引擎在非播放态每帧喂 0，连续多帧都应短路
    for (let frame = 0; frame < 5; frame += 1) {
      controller.update(0)
      shell.syncBonesToPose()
    }
    expect(update).not.toHaveBeenCalled()
  })

  it('播放推进中每次都重算骨架（避免骨架滞后于模型）', () => {
    const { controller } = buildController()
    controller.selectClip(0)
    controller.play()

    const { shell, update } = buildEngineShell(controller)
    shell.syncBonesToPose()
    update.mockClear()

    controller.update(0.1)
    expect(shell.syncBonesToPose()).toBe(true)
    controller.update(0.1)
    expect(shell.syncBonesToPose()).toBe(true)
    expect(update).toHaveBeenCalledTimes(2)
  })

  it('force=true 时即使版本号没变也重算（摆放 / 可见性变化用）', () => {
    const { controller } = buildController()
    controller.selectClip(0)
    const { shell, update } = buildEngineShell(controller)
    shell.syncBonesToPose()
    update.mockClear()

    expect(shell.syncBonesToPose(true)).toBe(true)
    expect(update).toHaveBeenCalledTimes(1)
  })

  it('没有动画控制器时也能安全调用（纯骨骼 / 无动画模型）', () => {
    const shell = Object.create(ViewerEngine.prototype)
    shell.animation = null
    shell.lastBonePoseRevision = -1
    shell.bones = { update: vi.fn() }
    shell.markShadowDirty = vi.fn()

    expect(() => shell.syncBonesToPose()).not.toThrow()
    expect(shell.bones.update).toHaveBeenCalledTimes(1)
    // 第二次因为版本号未变而短路
    shell.bones.update.mockClear()
    shell.syncBonesToPose()
    expect(shell.bones.update).not.toHaveBeenCalled()
  })
})
