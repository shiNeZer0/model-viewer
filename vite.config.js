import { readFileSync } from 'node:fs'

import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import Icons from 'unplugin-icons/vite'
import Components from 'unplugin-vue-components/vite'
import { ElementPlusResolver } from 'unplugin-vue-components/resolvers'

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

/*
 * 剔除「three 在模块级用 `new URL('../libs/...', import.meta.url)` 声明默认解码器路径」
 * 连带产生的那批 hashed 产物。
 *
 * 为什么会多出来：DRACOLoader.js / KTX2Loader.js 顶部就写着
 *   const WASM_BIN_URL = new URL('../libs/draco/draco_decoder.wasm', import.meta.url)
 * Vite 看到 `new URL(..., import.meta.url)` 就把目标文件 emit 成 `assets/<name>-<hash>.<ext>`。
 * 但本项目运行时**从不**用这些默认值：ModelLoader 已用
 *   dracoLoader.setDecoderPath(DRACO_DECODER_PATH)   // → /draco/
 *   ktx2Loader.setTranscoderPath(KTX2_TRANSCODER_PATH) // → /basis/
 * 指向 public/ 下那份，所以这些产物是**纯重复载荷**（实测与 public/ 下文件 MD5 相同），
 * 合计约 1.8 MB，全部会进安装包。
 *
 * 安全性：只删除 `assets/(draco_|basis_)` 前缀的产物，public/draco 与 public/basis 不受影响。
 * 万一将来 three 改成"运行时才取默认 URL"，这条过滤会让 Draco/KTX2 加载失败 ——
 * 因此改完必须实测打开一个 Draco 压缩模型（见设计文档的验收清单）。
 */
function dropDuplicateDecoderAssets() {
  return {
    name: 'drop-duplicate-decoder-assets',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const removed = []
      for (const fileName of Object.keys(bundle)) {
        // bundle 的 key 形如 `assets/draco_decoder-C32yEggz.wasm`
        if (/^assets\/(draco_|basis_)/.test(fileName)) {
          delete bundle[fileName]
          removed.push(fileName)
        }
      }
      if (removed.length) {
        console.log(
          `[drop-duplicate-decoder-assets] 已剔除 ${removed.length} 个重复解码器产物（运行时改用 public/ 下那份）`,
        )
      }
    },
  }
}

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
    /*
     * Element Plus 按需引入。
     *
     * 之前是 `app.use(ElementPlus)` 全量注册：入口 chunk 里塞进了 176 个 El* 组件
     * （含本项目从不使用的 cascader/upload/calendar/carousel/timeline/transfer…），
     * 全量 CSS 也有 363 KB。本项目实际只用 35 个标签。
     *
     * importStyle: 'css' 让每个组件自动带入自己的样式（含 base.css 里的 CSS 变量），
     * 因此 `element-plus/dist/index.css` 可以删掉；但
     * `element-plus/theme-chalk/dark/css-vars.css` **必须保留**（暗色主题的唯一来源）。
     *
     * 函数式组件（ElMessage / ElMessageBox）不经模板、不会被解析器收集，
     * 它们的样式要手动 import —— 见 main.js。
     */
    Components({
      resolvers: [ElementPlusResolver({ importStyle: 'css' })],
      // 只处理 .vue 与显式导入；不生成类型声明（纯 JS 项目）
      dts: false,
    }),
    dropDuplicateDecoderAssets(),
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
