import { createPinia } from 'pinia'
import { createApp } from 'vue'
// 查看器以暗色为主（同微软 3D 查看器的观感），index.html 的 <html class="dark"> 已开启
import 'element-plus/theme-chalk/dark/css-vars.css'
/*
 * Element Plus 已改为**按需引入**（unplugin-vue-components + ElementPlusResolver）：
 * 模板里的 <el-*> 由自动导入负责，样式随组件带入。
 *
 * 因此这里**不再** `import ElementPlus` / `app.use(ElementPlus)`：
 * 全量注册会把每个组件都打进包并由 vue 注册一遍，按需引入就白做了
 * （实测：留着 app.use 时入口 chunk 里仍能找到 ElCascader / ElUpload 等未用组件）。
 * 同理也不 import 全量 `element-plus/dist/index.css`（363 KB → 按需后约 186 KB）。
 *
 * 但**函数式**组件不经模板、解析器收集不到，样式必须手动引入，否则表现为
 * "能弹出消息但没有样式"，非常隐蔽：
 *   ElMessage     → message/style/css
 *   ElMessageBox  → message-box/style/css（遮罩/弹窗依赖的 overlay 与 dialog 样式由自身带入）
 */
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'

import App from './App.vue'
import router from './router'
import './style.css'
import { installGlobalErrorHandlers } from './utils/logger.js'

const app = createApp(App)

/*
 * 全局错误兜底必须在 mount 之前装：组件渲染异常、未捕获异常、浮动 Promise 拒绝
 * 都会走这里，并（在桌面端）写进 app.log。否则用户报"白屏 / 打不开"时后端日志里什么都没有。
 */
installGlobalErrorHandlers(app)

app.use(createPinia())
app.use(router)
app.mount('#app')
