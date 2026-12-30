#!/usr/bin/env node
/**
 * 真实 WebGL 冒烟测试入口（`pnpm test:e2e`）。
 *
 * 为什么不直接写 `playwright test`：测试对象是**构建产物**，必须先 `pnpm build:web`；
 * 而浏览器装在项目内 `.cache/ms-playwright`，需要把 PLAYWRIGHT_BROWSERS_PATH 指过去。
 * 这里串起来：构建 Web 产物 → 确保浏览器存在（缺失时给出安装命令）→ 跑 Playwright。
 * 不自动下载浏览器：联网安装属于环境变更，应由开发者显式执行一次。
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const browsersPath = process.env.PLAYWRIGHT_BROWSERS_PATH || join(root, '.cache', 'ms-playwright')
const isWindows = process.platform === 'win32'

function run(command, args, extraEnv = {}) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    // Windows 上 pnpm 是 .cmd，Node 需要 shell 才能解析
    shell: isWindows,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: browsersPath, ...extraEnv },
  })
  if (result.status !== 0) process.exit(result.status ?? 1)
}

if (!existsSync(join(root, 'node_modules', '@playwright', 'test'))) {
  console.error('[e2e] 缺少 @playwright/test，请先执行 pnpm install')
  process.exit(1)
}

function hasChromium(dir) {
  if (!existsSync(dir)) return false
  try {
    // 不绑定具体修订号：升级 @playwright/test 后目录名里的数字会变
    return readdirSync(dir).some((name) => name.startsWith('chromium_headless_shell-'))
  } catch {
    return false
  }
}

if (!hasChromium(browsersPath)) {
  console.error('[e2e] 未找到项目内的 Playwright 浏览器。请先安装一次（只装在项目目录内）：')
  console.error('       pnpm exec playwright install chromium')
  console.error(`       （浏览器路径：${browsersPath}）`)
  process.exit(1)
}

run('pnpm', ['build:web'])
run('pnpm', ['exec', 'playwright', 'test'])
