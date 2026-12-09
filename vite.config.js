import { readFileSync } from 'node:fs'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import Icons from 'unplugin-icons/vite'

/*
 * 应用版本号的唯一前端来源。
 *
 * 为什么在构建期注入而不是运行时调 `getVersion()`：
 * - 桌面端 `getVersion()` 是异步的，界面里"关于"卡片就得处理 loading 态，为一个字符串不值；
 * - Web 预览下根本没有 Tauri API，还得再写一条降级分支。
 * 构建期注入对两端一视同仁，且 `package.json` 是版本号的事实源 ——
 * 以前这里是硬编码的 `0.1.0`，升版本时最容易漏掉它。
 */
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version

// https://vite.dev/config/
export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(appVersion),
  },
  plugins: [
    vue(),
    /*
     * 图标在**编译期**编译成 Vue 组件，只打包真正 import 的那几个 SVG。
     * 刻意不用 Iconify 的运行时 API：桌面版必须离线可用，而把整个
     * Material Symbols 图标集（数千个）塞进安装包是不可接受的。
     */
    Icons({ compiler: 'vue3' }),
  ],
  // Tauri 会在同一个终端打印 cargo 编译信息，清屏会把这些日志冲掉
  clearScreen: false,
  server: {
    // tauri.conf.json 的 devUrl 固定为 5173，端口漂移会让 Tauri 连不上开发服务器
    port: 5173,
    strictPort: true,
    watch: {
      // src-tauri 的改动由 cargo 自己监听，vite 无需重复扫描（避免无谓的重启）
      ignored: ['**/src-tauri/**'],
    },
  },
})
