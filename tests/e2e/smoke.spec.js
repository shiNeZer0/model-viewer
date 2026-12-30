/**
 * 真实 WebGL 冒烟测试（Chromium + WebGL2 软件渲染）。
 *
 * 覆盖 vitest 单测摸不到的真实集成路径：
 * 1. 通过应用自己的「打开模型」文件选择框加载 STL，HUD 显示格式与三角面；
 * 2. 画布真实出像素（不是空白/全黑）；
 * 3. 2× 截图后画布尺寸回到显示尺寸（像素比恢复的回归守卫）；
 * 4. 后处理通道按需创建：默认关闭的泛光启用后画面出现泛光，再关闭恢复；
 * 5. 层级树选中节点后描边生效，清除选中后恢复。
 *
 * 若运行环境没有可用 WebGL2（例如无 GPU 的 CI 容器且未带 SwiftShader 参数），
 * 整组用例会明确 skip 并给出原因，而不是伪装通过。
 */
import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** 最小合法 ASCII STL：一个三角形，足够触发完整加载/渲染/描边链路 */
const TRIANGLE_STL = [
  'solid tri',
  'facet normal 0 0 1',
  'outer loop',
  'vertex 0 0 0',
  'vertex 1 0 0',
  'vertex 0 1 0',
  'endloop',
  'endfacet',
  'endsolid tri',
  '',
].join('\n')

/**
 * 截图里与背景明显不同的像素占比（模型 + 地面/阴影都算）。
 *
 * 只统计画布左侧不被侧栏 / HUD / 工具栏遮挡的区域：侧栏展开后会盖住画布右侧，
 * 若统计整页会把侧栏的白色文字也算进去，导致开关前后的占比不可比。
 */
const CANVAS_CLIP = { x: 360, y: 80, width: 250, height: 480 }

async function analyzeScreenshot(page) {
  const png = await page.screenshot({ clip: CANVAS_CLIP })
  return page.evaluate(async (base64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${base64}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let bright = 0
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] + data[i + 1] + data[i + 2] > 120) bright += 1
    }
    return { width: img.width, height: img.height, ratio: bright / (data.length / 4) }
  }, png.toString('base64'))
}

/**
 * 等待画面稳定后再返回像素占比：SwiftShader 软件渲染帧率低（约 2 fps），
 * 固定等待可能在补间/重绘尚未落定时采样；连续两次采样接近才认为画面稳定。
 */
async function stableRatio(page, { maxSamples = 12, tolerance = 0.004, intervalMs = 350 } = {}) {
  let previous = null
  for (let i = 0; i < maxSamples; i += 1) {
    const { ratio } = await analyzeScreenshot(page)
    if (previous !== null && Math.abs(ratio - previous) < tolerance) return ratio
    previous = ratio
    await page.waitForTimeout(intervalMs)
  }
  return previous
}

/** 取画布截图的平均亮度（用于判断环境贴图/材质是否真的改变了画面） */
async function analyzeAverage(page) {
  const png = await page.screenshot({ clip: CANVAS_CLIP })
  return page.evaluate(async (base64) => {
    const img = new Image()
    img.src = `data:image/png;base64,${base64}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')
    ctx.drawImage(img, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let sum = 0
    for (let i = 0; i < data.length; i += 4) sum += data[i] + data[i + 1] + data[i + 2]
    return sum / (data.length / 4)
  }, png.toString('base64'))
}

async function openModel(page, filePath) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser', { timeout: 15_000 }),
    page.getByRole('button', { name: /打开模型/ }).first().click(),
  ])
  await chooser.setFiles(filePath)
}

test.describe('真实 WebGL 冒烟', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    const webgl2 = await page.evaluate(() => {
      const canvas = document.createElement('canvas')
      return Boolean(canvas.getContext('webgl2'))
    })
    test.skip(!webgl2, '当前运行环境没有可用的 WebGL2 上下文')
  })

  test('打开模型 → 非空渲染 → 2× 截图后像素比恢复', async ({ page }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'model-viewer-e2e-'))
    const modelPath = join(tmp, 'tri.stl')
    writeFileSync(modelPath, TRIANGLE_STL)

    const consoleErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

    // 1. 通过应用自己的文件选择框打开模型
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15_000 }),
      page.getByRole('button', { name: /打开模型/ }).first().click(),
    ])
    await chooser.setFiles(modelPath)

    // 2. HUD 出现并显示真实统计（说明加载、解析、上屏整条链路走通）
    const hud = page.locator('.info-hud__panel')
    await expect(hud).toContainText('tri.stl', { timeout: 20_000 })
    await expect(hud).toContainText('STL')
    await expect(hud).toContainText('WebGL2')

    // 3. 画面真实出像素（不是空白/全黑）
    const beforeRatio = await stableRatio(page)
    expect(beforeRatio, '模型应渲染出可见像素').toBeGreaterThan(0.02)

    const canvasSize = () =>
      page.evaluate(() => {
        const canvas = document.querySelector('canvas.mv-canvas')
        return { width: canvas.width, height: canvas.height, cssWidth: canvas.clientWidth }
      })
    const display = await canvasSize()

    // 4. 2× 截图：导出期间画布放大到 2 倍，结束后必须回到显示尺寸
    await page.keyboard.press('s')
    await expect(page.locator('.el-message').last()).toContainText('截图已保存')
    const restored = await canvasSize()
    expect(restored.width, '截图后画布宽度应恢复到显示像素比').toBe(display.width)
    expect(restored.height, '截图后画布高度应恢复到显示像素比').toBe(display.height)

    // 5. 截图之后渲染仍正常（不是停在导出分辨率或黑屏）
    const afterRatio = await stableRatio(page)
    expect(afterRatio).toBeGreaterThan(0.02)

    expect(consoleErrors, '渲染过程不应出现控制台错误').toEqual([])
  })

  test('环境贴图切换：内置 HDR 全景 → 另一张 → 导入 HDR → 无环境', async ({ page }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'model-viewer-e2e-'))
    const modelPath = join(tmp, 'tri.stl')
    writeFileSync(modelPath, TRIANGLE_STL)

    const consoleErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

    await openModel(page, modelPath)
    await expect(page.locator('.info-hud__panel')).toContainText('tri.stl', { timeout: 20_000 })
    await stableRatio(page)

    // 打开侧栏「光照」页
    await page.locator('.viewer__aside-toggle').click()
    await page.getByRole('tab', { name: /光照/ }).click()
    const panel = page.locator('.lighting-panel')
    await expect(panel).toBeVisible()

    const gradientAvg = await analyzeAverage(page)

    /*
     * Element Plus 的 el-radio-button 把真正的 <input type="radio"> 藏在可视的 label 之下
     * （opacity: 0），点击隐藏 input 不会切换状态；必须点击可见的 label 文本。
     */
    const chooseSource = (label) => panel.locator('.el-radio-button__inner', { hasText: label }).click()

    // 1. 切到内置 HDR：首次切到内置会补默认 id（studio-1），并异步加载 1.3MB HDR + 生成 PMREM
    await chooseSource('内置')
    // 「全景图」下拉：光照面板里还有光照预设下拉，按表单标签精确定位
    const panoramaSelect = panel.locator('.el-form-item', { hasText: '全景图' }).locator('.el-select')
    await expect(panoramaSelect).toBeVisible()
    await expect
      .poll(() => analyzeAverage(page), { timeout: 30_000, intervals: [500] })
      .not.toBeCloseTo(gradientAvg, 1)

    const builtinAvg = await analyzeAverage(page)
    // 2. 换另一张内置全景：确认切换生效（不崩溃、画面再变化）
    await panoramaSelect.click()
    await page.getByRole('option', { name: '山地' }).click()
    await expect
      .poll(() => analyzeAverage(page), { timeout: 30_000, intervals: [500] })
      .not.toBeCloseTo(builtinAvg, 1)

    // 3. 导入自己的 HDR：通过应用自己的文件选择框
    const hdrPath = fileURLToPath(new URL('../../public/hdr/studio-2.hdr', import.meta.url))
    expect(readFileSync(hdrPath).length).toBeGreaterThan(1000)
    await chooseSource('导入')
    const [hdrChooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15_000 }),
      panel.getByRole('button', { name: /选择 HDR/ }).click(),
    ])
    await hdrChooser.setFiles(hdrPath)
    await expect(panel.locator('.lighting-panel__hdr-name')).toContainText('studio-2.hdr', {
      timeout: 15_000,
    })

    // 4. 切到「无环境」：环境关闭，画面回到无 IBL 的观感，且不应报错
    await chooseSource('无')
    await page.waitForTimeout(600)
    const noneAvg = await analyzeAverage(page)
    expect(noneAvg).not.toBeCloseTo(gradientAvg, 3)

    expect(consoleErrors, '环境贴图切换过程不应出现控制台错误').toEqual([])
  })

  test('OBJ + MTL 多文件加载：材质提示与模型渲染正常', async ({ page }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'model-viewer-e2e-'))
    // 一个三角形 OBJ + 同名 MTL（漫反射色偏红，便于确认 MTL 真的被应用）
    const obj = [
      'mtllib tri.mtl',
      'o tri',
      'v 0 0 0',
      'v 1 0 0',
      'v 0 1 0',
      'vt 0 0',
      'vt 1 0',
      'vt 0 1',
      'vn 0 0 1',
      'usemtl red',
      'f 1/1/1 2/2/1 3/3/1',
      '',
    ].join('\n')
    const mtl = ['newmtl red', 'Ka 0.1 0 0', 'Kd 1 0 0', 'Ks 0 0 0', 'd 1', 'illum 2', ''].join('\n')
    const objPath = join(tmp, 'tri.obj')
    const mtlPath = join(tmp, 'tri.mtl')
    writeFileSync(objPath, obj)
    writeFileSync(mtlPath, mtl)

    const consoleErrors = []
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', (error) => consoleErrors.push(`pageerror: ${error.message}`))

    // 多文件格式需要一次全选 OBJ + MTL
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15_000 }),
      page.getByRole('button', { name: /打开模型/ }).first().click(),
    ])
    await chooser.setFiles([objPath, mtlPath])

    const hud = page.locator('.info-hud__panel')
    await expect(hud).toContainText('tri.obj', { timeout: 20_000 })
    await expect(hud).toContainText('OBJ')
    // 成功加载 OBJ+MTL 不应出现“未找到或无法解析 .mtl”的降级提示
    await expect(page.locator('.info-hud__panel')).not.toContainText('无法解析同目录')
    const ratio = await stableRatio(page)
    expect(ratio, 'OBJ 模型应渲染出可见像素').toBeGreaterThan(0.02)
    expect(consoleErrors, 'OBJ+MTL 加载过程不应出现控制台错误').toEqual([])
  })

  test('后处理通道按需创建：开启泛光画面变化，关闭后恢复；选中节点描边生效', async ({ page }) => {
    const tmp = mkdtempSync(join(tmpdir(), 'model-viewer-e2e-'))
    const modelPath = join(tmp, 'tri.stl')
    writeFileSync(modelPath, TRIANGLE_STL)

    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 15_000 }),
      page.getByRole('button', { name: /打开模型/ }).first().click(),
    ])
    await chooser.setFiles(modelPath)
    await expect(page.locator('.info-hud__panel')).toContainText('tri.stl', { timeout: 20_000 })
    const baseRatio = await stableRatio(page)

    // 打开侧栏「显示」页：默认关闭的泛光 pass 在启用时才创建
    await page.locator('.viewer__aside-toggle').click()
    await page.getByRole('tab', { name: /显示/ }).click()
    const bloomRow = page.locator('.display-panel__channel', { hasText: '泛光' })
    await expect(bloomRow).toBeVisible()

    await bloomRow.locator('.el-switch').click()
    const bloomRatio = await stableRatio(page)
    expect(bloomRatio, '开启泛光后画面应明显变化').not.toBeCloseTo(baseRatio, 3)

    // 关闭泛光：pass 已缓存，只禁用不重建；画面恢复
    await bloomRow.locator('.el-switch').click()
    const closedRatio = await stableRatio(page)
    expect(closedRatio).toBeCloseTo(baseRatio, 2)

    // 层级树选中节点 → 描边 pass 按需创建并生效
    await page.getByRole('tab', { name: /层级/ }).click()
    const firstNode = page.locator('.tree-panel__tree .tree-node__label').first()
    await expect(firstNode).toBeVisible({ timeout: 10_000 })
    await firstNode.click()
    const selectedRatio = await stableRatio(page)
    expect(selectedRatio, '选中节点后描边应改变画面').not.toBeCloseTo(closedRatio, 3)

    // 清除选中：描边关闭
    await page.getByRole('button', { name: '清除选中高亮' }).click()
    const clearedRatio = await stableRatio(page)
    expect(clearedRatio).toBeCloseTo(baseRatio, 2)
  })
})
