import { describe, expect, it } from 'vitest'

import {
  RETRY_GRANT_MODE,
  canRetryMissingResources,
  describeGrantRefusal,
  describeRetryOutcome,
} from './missingResources.js'

describe('RETRY_GRANT_MODE', () => {
  it('固定用递归授权，不跟随用户当初的设置', () => {
    // 用户当初可能特意选了「仅文件本身」，而重试的目的**就是**补上目录；
    // 跟着旧口径走等于什么都没做。
    expect(RETRY_GRANT_MODE).toBe('parent-recursive')
  })
})

describe('canRetryMissingResources', () => {
  const base = { pathAccess: true, filePath: 'E:/models/robot.glb', missingCount: 2, busy: false }

  it('四个条件齐备时才给按钮', () => {
    expect(canRetryMissingResources(base)).toBe(true)
  })

  it('Web 预览不给按钮（拿不到绝对路径，点了也没用）', () => {
    expect(canRetryMissingResources({ ...base, pathAccess: false })).toBe(false)
  })

  it('没有模型路径不给按钮', () => {
    expect(canRetryMissingResources({ ...base, filePath: '' })).toBe(false)
    expect(canRetryMissingResources({ ...base, filePath: undefined })).toBe(false)
  })

  it('没有缺失资源不给按钮（没有要补的东西）', () => {
    expect(canRetryMissingResources({ ...base, missingCount: 0 })).toBe(false)
    expect(canRetryMissingResources({ ...base, missingCount: undefined })).toBe(false)
  })

  it('重试进行中不给按钮（防连点）', () => {
    expect(canRetryMissingResources({ ...base, busy: true })).toBe(false)
  })
})

describe('describeRetryOutcome', () => {
  it('授权成功且资源齐了 → success', () => {
    const outcome = describeRetryOutcome({ granted: true, remaining: 0 })
    expect(outcome.type).toBe('success')
    expect(outcome.message).toContain('已全部加载')
  })

  it('授权成功但仍有缺失 → warning，并提示可能是路径问题', () => {
    // 这一条最容易被写成 success，那会让用户以为"重试过一次就没事了"
    const outcome = describeRetryOutcome({ granted: true, remaining: 3 })
    expect(outcome.type).toBe('warning')
    expect(outcome.message).toContain('仍有 3 个资源取不到')
    expect(outcome.message).toContain('不在该目录下')
  })

  it('remaining 缺失时按 0 处理，不说"仍有 undefined 个"', () => {
    const outcome = describeRetryOutcome({ granted: true })
    expect(outcome.type).toBe('success')
    expect(outcome.message).not.toContain('undefined')
  })

  it('授权失败 → error，并带上可操作的原因', () => {
    const outcome = describeRetryOutcome({ granted: false, code: 'GRANT_LIMIT_EXCEEDED' })
    expect(outcome.type).toBe('error')
    expect(outcome.message).toContain('上限')
  })
})

describe('describeGrantRefusal', () => {
  it('受保护目录给出"移到子目录"的具体做法', () => {
    expect(describeGrantRefusal('GRANT_REFUSED_PROTECTED_DIR')).toContain('移到子目录')
  })

  it('上限给出设置页入口', () => {
    expect(describeGrantRefusal('GRANT_LIMIT_EXCEEDED')).toContain('设置页')
  })

  it('文件失效说明无法授权', () => {
    expect(describeGrantRefusal('FILE_NOT_FOUND')).toContain('无法授权所在目录')
  })

  it('Web 端说明应一次全选', () => {
    expect(describeGrantRefusal('REOPEN_UNSUPPORTED')).toContain('全选')
  })

  it('未知错误码回落到 detail，没有 detail 时给通用文案', () => {
    expect(describeGrantRefusal('SOMETHING_NEW', '磁盘炸了')).toBe('授权失败：磁盘炸了')
    expect(describeGrantRefusal('SOMETHING_NEW')).toBe('授权失败，请稍后重试')
    expect(describeGrantRefusal(undefined, undefined)).toBe('授权失败，请稍后重试')
  })
})
