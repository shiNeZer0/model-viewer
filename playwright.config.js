/**
 * 真实 WebGL 冒烟测试的 Playwright 配置。
 *
 * 与 vitest 的分工：
 * - vitest（`pnpm test`）跑纯逻辑单测，Node 环境、不创建 WebGL 上下文；
 * - Playwright（`pnpm test:e2e`）在真实 Chromium 中打开构建后的 Web 应用，覆盖
 *   单测盲区：WebGL2 渲染是否真的出像素、截图后像素比是否恢复、后处理通道的按需创建、
 *   选中描边等跨 Vue/three/DOM 的集成行为。
 *
 * 浏览器装到项目本地 `.cache/ms-playwright`（已 gitignore），不污染用户目录：
 *   PLAYWRIGHT_BROWSERS_PATH=.cache/ms-playwright pnpm exec playwright install chromium
 * 之后直接 `pnpm test:e2e` 即可（本配置会自动把浏览器路径指向项目内缓存）。
 */
import { defineConfig } from '@playwright/test'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = dirname(fileURLToPath(import.meta.url))

// 不依赖 shell 环境变量：只要浏览器装在项目内缓存目录，开箱即用
if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = join(projectRoot, '.cache', 'ms-playwright')
}

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  // 本机同时只跑一个浏览器实例：WebGL 软件渲染占 CPU，并行会互相拖慢
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:4173',
    viewport: { width: 960, height: 640 },
    deviceScaleFactor: 1,
    // 跳过相机入场补间：软件渲染下帧率很低，动画中的截图不可比；也顺带覆盖「减少动效」路径
    reducedMotion: 'reduce',
    trace: 'off',
    /*
     * 无 GPU 环境（CI / 本机无头）用 SwiftShader 软件 WebGL2：
     * 真实走通 three 的 WebGLRenderer 与全部后处理着色器，只是帧率不具参考意义。
     */
    launchOptions: {
      args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
    },
  },
  webServer: {
    // 测试对象是构建产物：先 `pnpm build:web`，再预览 dist/
    command: 'pnpm exec vite preview --port 4173 --strictPort --host 127.0.0.1',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
})
