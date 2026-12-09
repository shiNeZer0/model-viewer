/**
 * 「打开模型」编排的接线守卫测试（源码扫描，无需 WebGL / DOM）。
 *
 * 为什么需要这一层：`useModelOpen.js` 里的编排逻辑依赖引擎与 Element Plus，
 * 在 node 环境下无法实例化。但它有两条**静默失效**的路径，值得用断言锁住：
 *
 * 1. 大文件确认必须发生在 `beginLoading` **之前** —— 否则用户取消后还得回滚状态，
 *    容易留下"界面在加载、其实什么都没加载"的半截态；
 * 2. 取消打开时**不能换手 blob 句柄** —— Web 端的当前模型靠 `currentHandle`
 *    持有的 blob URL 存活，照旧 `previousHandle.dispose()` 会让现有模型贴图当场失效
 *    （表现为"取消打开大文件，结果当前模型花掉"）。
 *
 * 两条都是"代码看起来正常、跑起来也正常、只有特定交互下才坏"的类型，
 * 所以断言的是**语句的相对顺序**与**分支归属**，而不是返回值。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(
  fileURLToPath(new URL('./useModelOpen.js', import.meta.url)),
  'utf8',
)
const PANEL_SOURCE = readFileSync(
  fileURLToPath(new URL('../components/panels/ModelInfoPanel.vue', import.meta.url)),
  'utf8',
)

/** 去掉行注释与块注释，避免注释里的示例文字干扰顺序断言 */
const CODE = SOURCE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')

function indexOfOrFail(pattern) {
  const index = CODE.search(pattern)
  expect(index, `源码里找不到：${pattern}`).toBeGreaterThan(-1)
  return index
}

describe('超大文件确认的接线', () => {
  it('openSource 里确实调用了确认（守卫本身不能空转）', () => {
    expect(CODE).toContain('confirmLargeFile(source)')
    expect(indexOfOrFail(/shouldConfirmLargeFile\(/)).toBeGreaterThan(-1)
  })

  it('确认在 beginLoading 之前：取消时不应已经进入加载态', () => {
    const confirmIndex = indexOfOrFail(/await confirmLargeFile\(source\)/)
    const beginIndex = indexOfOrFail(/model\.beginLoading\(/)
    expect(confirmIndex).toBeLessThan(beginIndex)
  })

  it('应用了设置的阈值，而不是写死 200', () => {
    expect(CODE).toContain('settings.warnFileSizeMB')
  })

  it('取消时没有副作用：不调 beginLoading、不弹错误', () => {
    // 形如 `if (!(await confirmLargeFile(source))) return false`
    expect(CODE).toMatch(/if\s*\(\s*!\s*\(\s*await confirmLargeFile\(source\)\s*\)\s*\)\s*return false/)
  })
})

describe('缺失资源一步重试的接线（§8 #3）', () => {
  it('重试流程确实存在并导出（守卫不能空转）', () => {
    expect(CODE).toContain('retryMissingResources')
    expect(CODE).toMatch(/return\s*\{[\s\S]*retryMissingResources,/)
  })

  it('先用 parent-recursive 补授权，再重开文件', () => {
    const retryStart = indexOfOrFail(/async function retryMissingResources/)
    const grantIndex = CODE.search(/grantModelDirectory\(model\.filePath\)/)
    const reopenIndex = CODE.search(/openModelAtPath\(model\.filePath\)/)
    expect(grantIndex).toBeGreaterThan(retryStart)
    expect(reopenIndex).toBeGreaterThan(grantIndex)
  })

  it('补授权失败时**不**继续重开（不能拿没权限的路径硬load）', () => {
    // 形如 `if (!result.granted) { ...; return { granted: false } }`
    expect(CODE).toMatch(/if\s*\(\s*!result\.granted\s*\)\s*\{[\s\S]{0,320}?return\s*\{\s*granted:\s*false\s*\}/)
  })

  it('重开必须走完整加载（openFromSources），而不是只补权限就以为好了', () => {
    // 关键约束：缺失清单是加载过程中收集的、材质已按缺贴图降级，
    // 只补授权而不重载，界面不会变好 —— 用户会以为按钮没用
    // 注意要限定在本函数体内找：openFromSources 在文件前面也出现过（openPath 等）
    const body = CODE.slice(
      indexOfOrFail(/async function retryMissingResources/),
      indexOfOrFail(/function fitView/),
    )
    const reopenIndex = body.search(/openModelAtPath\(model\.filePath\)/)
    const loadIndex = body.search(/await openFromSources\(/)
    expect(reopenIndex).toBeGreaterThan(-1)
    expect(loadIndex).toBeGreaterThan(reopenIndex)
  })

  it('Web 端与无路径时明确拒绝，而不是静默无事发生', () => {
    expect(CODE).toMatch(/if\s*\(\s*!isTauri\s*\|\|\s*!model\.filePath\s*\)/)
  })

  it('面板只发事件、不自己拼授权与加载链路', () => {
    expect(PANEL_SOURCE).toContain("defineEmits(['retry-missing'])")
    expect(PANEL_SOURCE).toContain('@click="onRetryMissing"')
    // 面板里不应出现编排细节：否则会与 useModelOpen 各写一份、以后必分叉
    expect(PANEL_SOURCE).not.toContain('grantModelDirectory')
    expect(PANEL_SOURCE).not.toContain('openModelAtPath')
  })
})

describe('blob 句柄换手的时机', () => {
  it('openSource 的取消路径返回 false（让调用方知道"没开始"）', () => {
    expect(CODE).toMatch(/if\s*\(\s*!engine\s*\)[\s\S]{0,120}return false/)
    expect(CODE).toMatch(/if\s*\(\s*!\s*\(\s*await confirmLargeFile\(source\)\s*\)\s*\)\s*return false/)
  })

  it('openFromSources 依据返回值决定是否换手', () => {
    const startedIndex = indexOfOrFail(/const started = await openSource\(first\)/)
    const currentAssignIndex = indexOfOrFail(/currentHandle = handle/)
    // 赋值必须晚于 openSource 的返回值判断
    expect(startedIndex).toBeLessThan(currentAssignIndex)
    // 未开始时提前返回，且**不**执行 dispose 旧句柄
    expect(CODE).toMatch(/if\s*\(\s*!\s*started\s*\)\s*\{[\s\S]{0,200}return/)
  })

  it('取消分支里只释放新句柄、保留旧句柄', () => {
    const cancelBlock = CODE.match(/if\s*\(\s*!\s*started\s*\)\s*\{([\s\S]*?)\n\s{4}\}/)
    expect(cancelBlock, '找不到 !started 分支').not.toBeNull()
    const body = cancelBlock[1]
    // 新 handle 用不上 → 就地释放
    expect(body).toMatch(/handle\?\.dispose\?\.\(\)/)
    // 旧 handle 必须留着：它是当前模型资源的持有者
    expect(body).not.toMatch(/previousHandle\?\.dispose/)
  })
})
