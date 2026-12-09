# 项目持久记忆 Project Memory

> 本文件由 dsh-memoir 插件维护：记录本项目历次会话的工作归纳、经验教训与行动指南，
> 作为未来 AGENTS 接手本项目时的行动指南；它是人类可读的投影，不是 system prompt 的完整注入内容。
> 新会话只注入有界的 Hot Memory，完整历史通过 memoir_read 按需检索。

## 工作记录 Work Log

- [2026-09-16 14:27] [工作记录] model-viewer 可行性方案完成（设计文档已落盘 docs/设计文档.md） — 在 E:\AI-Coding\model-viewer（Tauri2+Vue3+ElementPlus 模板，含 tasks 示例与 tauri-plugin-sql fork）完成三维模型查看器方案，落盘 docs/设计文档.md（v1.0，含 mermaid 流程图、Command JSON 契约、SQL 表结构、边界情况、验收矩阵、M0~M6 约 27 人日）。核心结论：7 种格式（FBX/OBJ/STL/PLY/GLB/GLTF/3MF）Three.js 官方 loader 全覆盖，可行无阻塞。关键设计：文件读取走 Tauri asset 协议（不引 tauri-plugin-fs，不走 base64 IPC）；授权用 Rust command `allow_asset_paths` 运行时调 `app.asset_protocol_scope().allow_directory(dir, true)`（需 Cargo feature `protocol-asset`），grantMode 默认 parent-recursive 以覆盖 OBJ+MTL+贴图；拖放用 `getCurrentWebview().onDragDropEvent()`（默认 dragDropEnabled=true 会吞 HTML5 拖放）；魔数嗅探用 Rust `probe_model_file` 读前 16 字节而非 Range fetch；Draco/KTX2 wasm 由 scripts/copy-decoders.mjs 复制到 public/；环境贴图程序化 PMREM 生成（不打包 HDR，规避许可/体积）；饱和度靠 EffectComposer+ShaderPass。表结构四张：viewer_settings/lighting_themes/recent_files/granted_dirs（单个 migration version=2）。尚未写任何业务代码。
- [2026-09-16 14:48] [工作记录] model-viewer M0 完成：可打开 GLB/GLTF/STL 的最小闭环（测试全绿） — E:\AI-Coding\model-viewer 的 M0 里程碑已实施并验证完成（未提交 git——该目录不是 git 仓库）。

【交付】
- 配置：pnpm 单一事实源（删 package-lock.json；新增 pnpm-workspace.yaml 的 allowBuilds: esbuild false）、.nvmrc=22.22.1、vite strictPort 5173 + 忽略 src-tauri + clearScreen false、vitest.config.js、tauri.conf.json（assetProtocol.enable=true 且静态 scope 留空、窗口 1280×800「三维模型查看器」、beforeDev/BuildCommand 改 pnpm）、capabilities 加 dialog:allow-open、Cargo.toml 加 features=["protocol-asset"] + tauri-plugin-dialog。
- Rust（src-tauri/src/）：app_state.rs（GrantedDirs：幂等插入/覆盖判定含子树覆盖/清空）、asset_scope.rs（ModelFormat、魔数嗅探 sniff_format、GrantMode::parse、plan_grant、is_protected_dir、GrantError::code）、commands/asset.rs（probe_model_file / allow_asset_paths / list_asset_grants / revoke_asset_grants，全 async + spawn_blocking + 日志）、migrations/0001_viewer.sql（viewer_settings/lighting_themes/recent_files/granted_dirs，version=2）、lib.rs 装配。
- 前端：core/three/（ViewerEngine、ModelLoader 支持 glb/gltf/stl + Draco/KTX2/Meshopt + 取消令牌、disposal、stats、materialNormalizer、material-utils）、constants/formats.js、stores/（model、settings）、composables/（useViewerEngine、useAssetScope、useModelOpen）、components/（ModelCanvas、ViewerToolbar、ViewerStatusBar、EmptyDropHint、LoadingOverlay、ModelInfoPanel）、views/（Viewer、Settings）、utils/（tauri-io、db 重写为设置 KV + 最近文件、error-messages、format）、scripts/copy-decoders.mjs、router 改为 / 与 /settings。

【验证】cargo test 23/23 通过（0 警告）；pnpm test 30/30 通过（formats/stats/format/error-messages 四个纯函数模块）；pnpm build 成功（1660 模块，GLTFLoader/KTX2Loader/DRACOLoader/STLLoader/meshopt 各自独立 chunk，draco/basis 已复制进 dist）。GUI 级验收（真正打开 GLB/STL）需用户在自己终端执行 pnpm tauri dev 完成。

【契约修订】allow_asset_paths 返回 AllowReport{grants,errors}（单条失败仍 Err）；错误码 GRANT_REFUSED_DRIVE_ROOT → GRANT_REFUSED_PROTECTED_DIR（盘根+主目录）；前端遇到该错误码自动退化为「仅授权该文件」。M0 未写 granted_dirs（持久化+启动回灌需要新增 allow_asset_directories 命令，放 M6）。模板 demo（TaskList.vue/HelloWorld.vue/tasks 表）暂未清理，属破坏性操作待用户确认。
- [2026-09-16 15:23] [工作记录] model-viewer 双端适配（Web 预览 + 桌面打包）完成：平台适配层 + 共享测试向量 — 在 M0 基础上完成「同一份代码同时支持 Web 预览与桌面打包」的平台适配改造（E:\AI-Coding\model-viewer），未新增 Tauri-only 分支到业务层。

【架构】新增 src/platform/ 一层：
- runtime.js：detectRuntime()（检测 __TAURI_INTERNALS__）+ capabilities 能力矩阵（pathAccess/reopenByPath/persistence/nativeDragDrop/runtimeLabel）
- tauri.js / web.js 两个后端（都是被 index.js **动态 import** 的，所以 Web 包不含 @tauri-apps/*，桌面包不加载 blob 逻辑）
- index.js 门面：openModelSources / sourcesFromPaths / sourcesFromFiles / subscribeModelDrop / listGrants / revokeGrants
- sources.js：统一的 ModelSource 数据模型（id/name/sizeBytes/formatId/sniffedFormatId/loadFormatId/url/assetMap/warnings）+ 纯函数（fileNameOf / extensionMismatchWarning / preferredFormatId / syntheticId）
- sniff.js：Rust sniff_format 的前端等价实现（Web 端读 File.slice(0,512) 自己嗅探）
- storage/{index,tauri-sqlite,web-local}.js：持久化门面（桌面 SQLite / Web localStorage），API 完全一致
- core/three/url-rewrite.js：assetMap 的 URL 重写（完整相对路径优先，退回 basename）

【删除/迁移】utils/tauri-io.js、utils/db.js、composables/useAssetScope.js 已删除（职责并入 platform 层）；useModelOpen 改为只依赖 platform 门面。

【防漂移机制】魔数嗅探有两份实现（Rust + JS），用例抽到 tests/fixtures/format-sniff-cases.json，Rust（include_str! + serde_json）与 JS（vitest）读同一份向量；首次运行该机制就同时抓出了两端失败——是我写的向量里二进制 STL 头写成 85 字节（应为 84），证明它有效。

【构建】package.json 新增 build:web（vite build --base=./，可部署到子目录）；桌面仍用 pnpm build（base '/'）。路由改 createWebHashHistory，静态托管无需 history fallback。解码器路径改为由 document.baseURI 推导的绝对 URL。

【验证】pnpm test 61/61（7 个文件）；cargo test 24/24（含共享向量用例）；pnpm build 与 pnpm build:web 均成功，两种 base 的 dist/index.html 资源路径已核对。
- [2026-09-16 15:35] [工作记录] model-viewer 四项待确认落地：模板清理/迁移v3删表/应用名中文/git 首次提交 — E:\AI-Coding\model-viewer 的四项待确认决策已全部落地（用户逐项选推荐方案）：

1) 模板残留清理：删除 src/views/Home.vue、src/components/TaskList.vue、HelloWorld.vue、src/assets/{hero.png,vite.svg,vue.svg}；删除前用 grep 确认无任何引用（src 已只剩查看器相关代码）。注意 public/ 下还有 dclaw.png 与 icons.svg 两个未被引用的模板资源（index.html 只引用 favicon.svg），未在确认清单内，暂留待用户决定。
2) 迁移 v3 删 tasks 表：新增 src-tauri/migrations/0002_drop_tasks.sql（DROP TABLE IF EXISTS tasks）+ lib.rs 注册 version:3，保持 append-only（0000 里建表的历史不动）。自验方法：用 miniconda 的 sqlite3.exe 在 src-tauri/target/ 下建 scratch 库，依次应用 0000/0001/0002，断言最终只剩 viewer_settings/lighting_themes/recent_files/granted_dirs 四表且 tasks 计数为 0（exit=0）。该迁移会在应用下次启动时对已有 ~/.model-viewer/app/app.db 生效。
3) productName 改为「三维模型查看器」（identifier 保持 com.model-viewer.app 不变，避免影响文件关联注册与数据目录）。
4) git 初始化：git init -b main + 首次提交 4eda0ff「feat(viewer): M0 骨架（Tauri 2 + Vue 3 + Three.js，Web/桌面双端）」，90 个文件，工作区干净。首次 add 时发现 .pnpm-store（pnpm 11 在项目根自建的本地包缓存，1.2 万文件）被裹进暂存区，已 git reset 后加入 .gitignore；同时新增 .gitattributes（* text=auto + png/ico/icns/wasm/字体等二进制标记，消除 autocrlf 的 LF→CRLF 噪声）；.gitignore 另外补了 src-tauri/gen/schemas（tauri-build 生成）。README.md 从模板文案重写为真实项目说明（双端形态、命令、结构、已实现/计划中、已知限制）。

回归：cargo test 24/24、vitest 61/61、pnpm build 与 pnpm build:web 均成功。
- [2026-09-16 17:17] [工作记录] model-viewer M1 完成：视图预设/8 种着色/背景与坐标轴/后处理/空闲停渲染（107 测试全绿） — E:\AI-Coding\model-viewer 的 M1 里程碑（相机与显示模式）已实施并提交（commit c493999，22 文件 +2448/-68，工作区干净）。

【新增纯逻辑模块（均带单测）】
- src/core/three/viewPresets.js：7 个标准视图（前/后/左/右/顶/底/等轴测）+ normalizeDirection + computeViewDistance + computeCameraPlacement。顶/底视图方向刻意带 0.0001 的 Z 偏移，避免与 up 平行导致 OrbitControls 万向锁。
- src/core/three/shadeModes.js：SHADE_MODES 共 8 种（实体/黏土/平面着色/实体+线框/仅线框/顶点色/法线/UV 棋盘格）+ ShadeController。核心约束=只换材质引用不改几何，切回时原始材质 100% 还原；记录原始 visible 状态（模型自带隐藏节点不会被切模式暴露）；线框双阈值（WIREFRAME_TRIANGLE_LIMIT=30 万 → EdgesGeometry(30°) 结构边；HARD_LIMIT=200 万 → 跳过并提示）；线框挂在 mesh 父节点并复制其局部矩阵（这样「仅线框」隐藏 mesh 时线仍在）；flat 模式克隆材质后设 flatShading，克隆材质放 transientMaterials 集合统一 dispose。
- src/core/three/postfx.js：TONE_MAPPINGS（none/linear/aces/agx/neutral，默认 neutral）+ clamp + normalizePostFxSettings + SaturationShader（Rec.709 亮度 mix）+ PostFx 类（惰性创建 EffectComposer；自建 HalfFloatType+samples=4 的 MSAA render target；双路径 render：开启走 composer，关闭走 renderer.render）。
- src/core/three/idlePolicy.js：createIdlePolicy（noteActivity/shouldRender/goIdle/setIdleMs）+ hasContinuousWork。

【其他】src/core/three/stage.js（背景纯色/渐变/真透明棋盘 + niceGridSize 自适应网格 + CSS2D 坐标轴标签）、ViewerEngine 整合（applyDisplaySettings/setViewPreset/resetView/renderNow/setAnimationPlaying；rAF 循环按「相机变化 ∪ 持续工作 ∪ 空闲窗口」决定渲染，空闲时彻底 stop()）、src/stores/displayStore.js（12 个显示设置持久化到 viewer_settings）、DisplayPanel.vue、useHotkeys.js（1-7/F/R/T/W，抽 isTypingTarget/resolveHotkey 为纯函数）、工具栏视图与着色下拉、ModelCanvas 增加透明棋盘 CSS。

【测试暴露的真实缺陷】computeViewDistance 在 fovDeg 缺省/NaN 时算出 NaN 相机坐标（undefined*Math.PI）；M0 调用点总传 camera.fov 所以没暴露，抽成模块后立刻被单测抓到。已加 0<fov<180 校验与回退 50°，并补回归用例。

【验证】pnpm test 107/107（12 文件）、pnpm build 成功、cargo test 24/24。GUI 级验收（8 种着色切换与还原、6 视图方向、背景、饱和度曝光、静止 5 秒后 CPU 归零）需用户在本机 pnpm tauri dev 确认。
- [2026-09-17 07:59] [工作记录] model-viewer 模型摆放归一化：居中世界原点 + 底部贴地（可重复应用不漂移） — E:\AI-Coding\model-viewer 新增「模型摆放归一化」（commit 4af4d86）：加载模型后计算包围盒，把模型居中到世界原点（X/Z）、底部贴到地面（y=0），网格/坐标轴随之落在模型底部，相机按摆放后的包围盒适配。

【新增 src/core/three/modelPlacement.js】
- `computePlacementOffset(box, {center, ground})` 纯函数，四种组合：居中+贴地=(-cx,-min.y,-cz)；居中不贴地=(-cx,-cy,-cz)；仅贴地=(0,-min.y,0)；都不开=(0,0,0)；空 box 返回零向量。
- `ModelPlacement` 类：构造时记住 `originalPosition`（克隆）；apply() 每次都**先还原到原始变换再测量**，然后一次性把世界空间偏移加到 object.position 上（前提：对象挂在场景根，父变换为单位矩阵）。这是"可重复应用不漂移"的关键——绝不在当前位置上累加增量。提供 isPristine / restore()。

【引擎接线】setModel 顺序：scene.add → new ModelPlacement → ShadeController.apply → placement.apply({center,ground}) → stage.fitToBox(摆放后 box) → fitToObject(root, {box})。fitToObject 新增可选的 box 参数避免重复计算。applyDisplaySettings 会比较前后 centerModel/alignToGround，变化时调用 reapplyPlacement()（重新摆放 + 刷新网格 + 重新适配相机）。新增 getModelBounds() 返回 {box,size,center,min,max} 供 M2 尺寸面板/边界框标注复用。

【设置与 UI】displayStore 新增 display.centerModel / display.alignToGround（默认 true、持久化）；DisplayPanel 新增「模型放置」分区两个开关，并明确提示"只影响显示、不改模型文件原始坐标，关掉即可看真实坐标"。

【测试】modelPlacement.test.js 13 例（四种偏移组合、幂等不漂移、开关还原、自带旋转缩放仍正确、空对象）+ displayStore 2 例；vitest 144/144、cargo 未动、双端构建通过。

【注意】摆放是场景空间平移，若用户需要查看模型文件里的真实坐标，关掉开关即可（已做成一键还原）。
- [2026-09-17 08:08] [工作记录] model-viewer M2 完成：层级树 + 边界框尺寸标注 + 单位换算（189 测试全绿） — E:\AI-Coding\model-viewer 的 M2 里程碑（模型检查：层级树 + 边界框尺寸 + 单位换算）已完成并提交（commit fb8b890，工作区干净）。

【新增纯逻辑模块（均带单测）】
- src/core/three/hierarchy.js：buildHierarchy(root) 把 Object3D 树抽成**纯数据树**（id=uuid、label、type、isMesh、visible、triangles、vertices、children），three 对象引用留在引擎侧非响应式 nodeById Map 里（避免进 Vue 响应式）；skipEmpty 跳过空叶子；节点数上限 MAX_HIERARCHY_NODES=5000 截断并置 truncated。
- src/core/three/visibility.js：**可见性解析层**。resolveNodeVisibility({isMesh,userOverride,originalVisible,hideSolids}) 纯函数；applyVisibility(root,{overrides,originals,hideSolids}) 落盘并返回变化数；captureVisibility(root) 记录模型原始可见性。
- src/core/three/units.js：LENGTH_UNITS(raw/mm/cm/m/in)+DISPLAY_UNIT_IDS(auto含)；toMeters/fromMeters/convertLength/autoPickUnit/formatLength。语义：sourceUnit='raw' 表示**不换算、按原始数值显示**（避免虚假精度）；声明真实单位后按 displayUnit（auto 按量级挑）换算。
- src/core/three/boundingBox.js：describeDimensions/describeCorner/dimensionLabelPositions 纯函数 + BoundingBoxOverlay 类（Box3Helper + CSS2D 三个轴向标签 + 最小角标签；Node 无 DOM 时自动只画线框不抛错）。

【架构性修复（重要）】原 ShadeController 直接改 mesh.visible（仅线框隐藏实体、切回按"原始可见性"整体重置）。加上层级树的手动隐藏后必然出现"用户隐藏的网格切一次着色模式就自己回来"——与 §16 辅助显示是同一类缺陷（隐式状态覆盖用户意图）。已把可见性从着色模块彻底摘出：ShadeController 只负责材质与叠加层，visible 一律由 visibility.js 解析（用户开关 ?? 模型原始值，再由 hidesSolid 决定实体隐藏）。shadeModes.test.js 相应改为断言"控制器绝不修改可见性"，并新增 visibility.test.js 锁住"用户隐藏的网格在模式来回切换后仍隐藏"。

【测试抓到的口径 bug】buildHierarchy 最初对任何带几何体的节点都计三角面 → 点云节点也报 12 面 → 逐节点面数之和 36 ≠ 整体统计 24。现只对 isMesh/isSkinnedMesh 计面数，与 stats.js 统一。

【引擎 API】getHierarchy / setNodeVisible(id,visible) / setAllNodesVisible / resetNodeVisibility（返回权威 flags 供 UI 回填）/ collectVisibilityFlags / focusNode(id)（取节点世界包围盒 → controls.target + 重新适配）/ refreshBoundsOverlay / getModelBounds（已有）。

【UI】ModelTreePanel.vue（第三标签页「层级」，逐节点隐藏开关+聚焦+全部显示/隐藏/重置）；ModelInfoPanel 新增「尺寸与单位」分区（边界框开关、模型单位、显示单位、长宽高、min/max 角坐标）；快捷键 B 切换边界框；modelStore 新增 hierarchy/bounds/selectedNodeId 与**就地补丁**方法（不替换数组，保留 el-tree 展开态；bounds 里的 Box3 用 markRaw 包住避免被深度代理）；ModelCanvas 在 root 变化与设置变化时把引擎数据同步成纯数据。

【验证】vitest 189/189（20 文件）、cargo 24/24、pnpm build 通过。GUI 验收（层级树可见性/聚焦、边界框标注、单位换算显示）需用户在本机 pnpm dev 确认。
- [2026-09-17 08:23] [工作记录] model-viewer M3 完成：三点光源 + PMREM 环境贴图 + 5 预设 + 自定义光照主题（244 测试全绿） — E:\AI-Coding\model-viewer 的 M3 里程碑（光照与环境）已完成并提交（commit ce2beaa，工作区干净）。

【新增核心模块（均带单测）】
- src/core/three/lighting.js：三盏平行光（主/补/轮廓）+ 半球环境光；computeLightPosition(方位角/仰角/半径 → 世界坐标，纯函数含越界收敛，约定 0° 指 +Z、仰角从水平面起算)；LIGHT_LIMITS(强度0~10、方位±180、仰角±90、半径0.1~100、环境强度0~5)；normalizeLightingState 固定补齐 key/fill/rim 并按内置预设兜底；主题载荷 createThemePayload/parseThemePayload(schemaVersion=1，拒绝非 JSON/非对象/更高版本)；LightingRig 类（apply 状态→three 光源，dispose 无残留）；describeLightPositions 便于测试。
- src/core/three/environment.js：createGradientEquirectData 生成等距柱状渐变（Float32Array RGBA、alpha=1、按行做天顶→地平→地面插值；颜色用 three 的 Color 解析以得到线性值）；EnvironmentManager（PMREMGenerator；gradient→fromEquirectangular(DataTexture)、room→fromScene(RoomEnvironment, 0.04)、none→scene.environment=null；scene.environmentIntensity 控强度；内部缓存键避免重复生成 PMREM；applyEquirectangularTexture 作为 HDR 导入接入点）。
- src/constants/presets/lightingPresets.js：5 个预设（影棚/黄昏/森林/全景/无环境），每个含 lights+environment+background+render；presetToState 深拷贝防止污染常量。
- src/stores/lightingStore.js：reactive 光照状态 + themes/activeThemeId；updateAmbient/updateLight/updateEnvironment（支持 {persist:false} 供滑杆拖动）；applyPreset 会同时把预设的 background/render 写回 displayStore；saveTheme（同名覆盖）/applyTheme/renameTheme/removeTheme/refreshThemes；load() 从 viewer_settings 读回 lighting.state 与 lighting.activeThemeId。

【引擎/舞台】ViewerEngine 移除 M0 的临时照明（半球+两盏平行光），改由 LightingRig + EnvironmentManager 接管；新增 applyLighting()（幂等，环境贴图仅在来源/颜色变化时重建）；stage.js 的背景新增第 4 种模式 environment（PMREM 贴图作背景 + backgroundIntensity/backgroundBlurriness），并提供 setEnvironmentBackground 由引擎注入纹理。

【持久化】viewer_settings 新增键 lighting.state / lighting.activeThemeId；光照主题走既有 lighting_themes 表（桌面 SQLite / Web localStorage，两侧同名覆盖语义一致），storage 门面新增 list/upsert/rename/delete。

【UI】新增「光照」标签页（LightingPanel.vue + LightSourceEditor.vue）：预设下拉、环境来源(影棚/渐变/无)与三色、环境强度、半球光开关与配色、三盏灯独立编辑器（强度/颜色/方位/仰角/半径，拖动不落库）、主题保存与列表（应用/重命名/删除）。

【测试抓到】① 预设里黄昏/森林的轮廓光方位角写成 190°/200° 超出 ±180°——运行时会被静默夹取不报错，是靠"预设必须落在 LIGHT_LIMITS 内"的断言暴露的；② 仰角上限原设 ±89°，与"平行光在 ±90° 仍有定义"冲突，最终放开到 ±90°。

【范围调整】HDR/EXR 导入移到 M6：需要第二条文件选取链路（平台层要支持非模型扩展名的过滤与授权），且主题引用自定义 HDR 的可复现性需要决策（桌面端复制进应用数据目录 / Web 端 blob 无法跨会话）。接入点 EnvironmentManager.applyEquirectangularTexture 已就绪，文档 §18.4 有记录。

【验证】vitest 244/244（25 文件）、cargo 24/24、pnpm build 通过。GUI 验收（预设切换观感、主题保存/应用、环境贴图当背景）待用户在本机 pnpm dev 确认。
- [2026-09-17 09:10] [工作记录] model-viewer M4 完成：动画片段选择与播放控制（真实 mixer 确定性单测，269 全绿） — E:\AI-Coding\model-viewer 的 M4 里程碑（动画片段选择与播放控制）已完成并提交（commit 29af9e7，工作区干净）。

【新增 core/three/animation.js（可单测）】
- AnimationController：封装 AnimationMixer + 每片段 action 缓存（clipAction 按 clip 对象缓存，切换片段时停住前一个）。
- 状态机约定（UI 语义依赖它，改动前先看这里）：① 选中片段后**停在 0 秒并暂停**，并立即 `mixer.update(0)` 应用第 0 帧姿势（否则模型停在上一段的姿势）；② `停止` = `action.stop()`（three 的 stop 会 reset：time=0 且 paused=false）**再显式 paused=true 且 time=0**，语义是"回到起点并暂停"，不是恢复绑定姿势；③ `播放一次`（LoopOnce + clampWhenFinished）播完时 three 会把 action 置 paused，据此判定 `finished`，重播时先 reset 再放行；④ `seekNormalized` 设 action.time 后必须 `mixer.update(0)` 才会刷新姿势，且会置 paused（拖动 = 暂停定位）。
- 纯函数：describeClips（无名片段给"片段 N"占位名）、formatClipDuration（<60s 用秒，否则 分+秒）、timeToNormalized/normalizedToTime（duration=0 返回 0，不产生 NaN）、normalizeSpeed（0.1~4）、normalizeLoopMode（非法回退 repeat）、MAX_FRAME_DELTA=0.1。

【引擎接线】setModel(root, { animations }) —— **只有 loadable 片段非空才创建控制器**；控制器必须先于 disposeObject3D 释放（否则 mixer 继续引用已销毁节点）；onFrame 内 `delta = min(now-lastFrameTime, MAX_FRAME_DELTA)` 后推进（空闲唤醒时 delta 可达数秒，不夹取会跳帧）；新增 getAnimationClips/getAnimationState/selectAnimationClip/playAnimation/pauseAnimation/stopAnimation/seekAnimation/setAnimationSpeed/setAnimationLoopMode 与 emitAnimationState。
- 回写节流：离散变化（playing/finished/clipId）立即回写，连续时间约 10Hz（100ms），否则播放中每帧都会触发 Vue 重渲染。
- animationPlaying 每帧从控制器状态同步 → hasContinuousWork 保持持续渲染；暂停后自动回到空闲停渲染。

【状态与 UI】src/stores/animationStore.js（纯数据：clips/clipId/playing/finished/time/duration/speed/loopMode + applyState 单一同步入口 + reset 保留用户偏好）；AnimationPanel.vue（片段下拉带时长、播放/暂停/停止、时间轴显示"当前/总长"、倍速滑杆标出常用档、循环模式三选、无动画空态说明纯几何格式不含动画）；偏好键 animation.speed / animation.loopMode 持久化（**时间轴位置刻意不落库**）。
- 偏好同步方向：ModelCanvas 的 watch 监听 store 的 [speed, loopMode] 单向推给引擎 → 同时覆盖"用户修改"与"设置刚从数据库读回"两条路径，且引擎把偏好缓存下来供下一个模型使用。

【验证策略】three 的动画系统不依赖 WebGL，因此用真实 AnimationMixer + AnimationClip（VectorKeyframeTrack('.position')，x 在 2 秒内 0→10→0）做**确定性数值断言**：t=0.5 时 x≈5；2× 倍速下 delta 0.25 前进 0.5s；暂停后不前进；停止归零；seekNormalized(0.75)→time 1.5 且 x≈5；越界夹取；once 播完 finished 且重播从头；loop 写回 action；按名称选片段；非法目标不改选中；多片段切换停住前一段；无片段时全部操作安全返回。

【结果】vitest 269/269（27 文件）、cargo 24/24、pnpm build 通过。GUI 验收（真实带动画模型播放、拖时间轴、倍速、循环模式）待用户在本机确认。
- [2026-09-17 09:19] [工作记录] model-viewer M5 完成：FBX/OBJ(+MTL)/PLY/3MF 全部接入（7 格式齐备，294 测试全绿） — E:\AI-Coding\model-viewer 的 M5 里程碑（补齐 FBX / OBJ(+MTL) / PLY / 3MF）已完成并提交（commit f3fa6e6，工作区干净）。至此 7 种格式全部可打开。

【新增 core/three/formatLoaders.js】四个 loader，全部按需 import；同时导出可单测的纯函数：
- siblingUrl(modelUrl, ext)：从模型 URL 推导兄弟文件 URL（保留 query/hash；只替换最后一个"文件段"的扩展名，因此 /m/v1.2/cube 不会把 v1.2 当扩展名）。
- extractLocalPath(ref)：识别绝对本地路径。Windows 盘符路径原样返回；`file:///E:/x` 去掉盘符前的斜杠；**POSIX 的 `file:///home/u/x` 必须保留前导斜杠**（我曾把期望写成去掉，测试纠正了认知）。
- normalizeReferenceUrl(requested, { assetMap, toAssetUrl })：先走 assetMap（含 basename 兜底），再识别本地绝对路径并用调用方给的转换器改写；未命中一律原样返回，保证缺失资源仍能被 LoadingManager 上报。
- loadFbx / loadObj / loadPly / loadThreeMf + EXTRA_FORMAT_LOADERS 映射表（ModelLoader 按 id 分派）。
- OBJ 关键决策：.mtl 缺失或解析失败**不报错**，换成默认黏土材质 + 一条提示（纯几何 OBJ 合法）。
- PLY：无法线则 computeVertexNormals；含 color 属性则 vertexColors 材质。
- nameOfUrl：**必须先 decodeURIComponent 再按分隔符切分**，否则 asset URL 里的 %5C 编码反斜杠会被漏掉（测试抓到）。

【新增 core/three/orientation.js（Z-up ↔ Y-up）】
- shouldConvertUpAxis：auto 模式下**只有 3mf 自动转换**（规范明确 Z-up），FBX 视导出器而定所以不猜；keep 永不转；z-up 强制转。
- createUpAxisQuaternion([-π/2,0,0])：绕世界 X 轴 -90°；分量非有限值回退 0，绝不产生 NaN 姿态。
- ModelOrientation：记住原始 quaternion，每次从原始值重算并**预乘**（世界空间旋转，语义与用户看到的一致），反复切换不累积旋转——与 ModelPlacement 同一模式。
- 引擎接线：setModel(root, { animations, formatId }) 里，轴向修正必须在**量包围盒之前**应用，否则尺寸/贴地/相机适配会全部跟着错。

【其他】formats.js 七种格式全部 loadable:true；formats.test.js 改为"七种全部可加载且都有实现"（防注册表与实现漂移）；loader 返回的 warnings 经 useModelOpen 汇总进信息面板。

【明确留到 M6 的三项（文档 §20.2 有记录）】① MTL 绝对路径重写的**接线**（纯函数已实现并单测，只差 loader 侧 URL 修饰器 + 平台层同步转换器 getLocalPathConverter）；② 手动轴向覆盖 UI（需给 displayStore 加 display.upAxis 并持久化，ModelOrientation 已就绪）；③ 新格式的字节级进度（loadAsync 未接 onProgress，只显示不确定进度）。

【结果】vitest 294/294（29 文件）、cargo 24/24、pnpm build 通过。GUI 验收（四种格式真实文件能否打开、OBJ 贴图、3MF 是否立起来）待用户在本机确认。
- [2026-09-17 10:06] [工作记录] 明暗主题已实现：暗色/亮色/跟随系统（UI 跟随、3D 视口不跟随；308 测试全绿） — E:\AI-Coding\model-viewer 实现了界面明暗主题（commit 13d15a6，工作区干净；已通过 308/308 单测 + 14 组件 SFC 绑定检查 + 双端构建）。**替代此前"不具备明暗切换"的记录**。

【实现】
- `core/theme.js`（纯函数，可测）：`THEME_MODES`（dark/light/system，默认 dark）、`resolveTheme(设置, 系统偏好)`、`applyTheme(theme, doc)` —— 切换 `<html>` 的 `dark` 类**并同步 `documentElement.style.colorScheme`**（关键：不同步的话亮色主题下原生滚动条/下拉/对话框仍是深色）、`systemPrefersDark()`、`createSystemThemeWatcher({onChange, target})` 返回取消订阅函数（环境不支持 matchMedia 时返回空函数，调用方无需判空）。
- `stores/themeStore.js`：**独立 store**（不是塞进 settingsStore）——因为它带"落到 DOM 的副作用 + 系统监听生命周期"，职责与纯偏好读写不同。设置键 `appearance.theme`（仍写 viewer_settings）。`init()` 读设置 → 应用 → 订阅系统变化；`setMode()` 立即生效并持久化；`dispose()` 退订。
- `App.vue` 挂载时 `theme.init()`：`index.html` 里的 `<html class="dark">` **只是首屏默认值**，用户选过的"亮色/跟随系统"必须在挂载后接管（否则刷新会闪回暗色）。
- 设置页新增「外观」卡片（暗色/亮色/跟随系统三选）。
- 浮层背景抽成全局变量 `--viewer-overlay-bg`（暗 rgba(15,17,21,.72) / 亮 rgba(255,255,255,.86)，定义在 src/style.css 的 `:root` 与 `html:not(.dark)`）。

【用户确认的取舍（重要，不要再改回）】**UI 跟随明暗，3D 视口底色不跟随**：视口背景仍由「显示 → 背景」控制并默认深色，理由是与主流三维软件（Blender/Maya）一致、深色更利于判断形体与材质。因此 `Viewer.vue` 的 `#1b1e24` 与 `ModelCanvas.vue` 的棋盘格 `#22262d/#333941` **保持硬编码深色**，刻意不接入主题。信息 HUD 保持用户指定的 **0.3 透明度**，亮色下只换成浅色半透明底（新增 `html:not(.dark) .info-hud__panel/.info-hud__chip` 规则）。

【顺带修正】设置页「关于」卡片过期信息（原写"0.1.0（M1 里程碑）"并把已完成的格式/光照/动画列为"计划中"），已更新为当前真实能力清单。

【待办】设计文档 §21 与 README **尚未**补明暗主题一节（本轮优先保证代码与测试闭环）；下次继续时补齐，或与 M6 章节一并写。
- [2026-09-17 14:13] [工作记录] 修复 pnpm tauri dev 启动 panic：删除 sql preload 的 ~ 路径（已推送 0263b00） — model-viewer 启动崩溃已修复并推送（commit 0263b00，清理误入库文件 7359910）。

【做了什么】删掉 `src-tauri/tauri.conf.json` 里的 `plugins.sql.preload`（内容是 `sqlite:~/.model-viewer/app/app.db`）—— 该 `~` 会触发 SQL 插件社区 fork 的 `expand_tilde()`，其中 `env::var("HOME").expect(...)` 在 Windows（无 HOME）上启动即 panic（exit 101）。原因是用户报 "pnpm tauri dev 报错 HOME 环境变量不存在: NotPresent"。详见经验教训 3c567b7a6f86（含依赖源码证据与替代方案核对）。

【安全性论证（已核对依赖源码，不是猜）】建库由插件 `DbPool::connect` 的 `create_database` 负责；迁移按 URL 字符串注册、由前端 `Database.load`（绝对路径，与 Rust `add_migrations` 的键一致）命中执行。因此删 preload 不影响建库与迁移。

【护栏】`paths.rs` 新增单测 `配置里不应出现波浪号数据库路径`（`include_str!("../tauri.conf.json")` + 断言无 `~`），任何人把 `sqlite:~...` 加回来会立刻失败。

【验证】cargo 48/48；`cargo build` 后在没有 HOME 的环境直接启动 `target/debug/model-viewer.exe`，进程存活 10s 无 panic（修复前该阶段即退出）；vitest 381/381。

【下一步（用户侧）】重新执行 `pnpm tauri dev`，确认窗口正常起来并检查设置/最近文件能读写（这条同时验证迁移仍生效）。真机验收清单见记忆 670bf3b062fd（M6 收尾交接）的最后一节。
- [2026-09-21 17:45] [工作记录] 渲染/加载性能优化四阶段落地（未提交）：性能快照、resize 去抖、恒等 pass 跳过、光照免重编译、解码器复用、低性能模式 — model-viewer 本轮性能优化（用户选定“渲染/加载性能”方向，四个阶段全做；**尚未 git commit**）。

【改动清单（15 改 + 6 新增）】
- 新增 `core/three/resizeScheduler.js`(+test)：resize 合并到每帧一次，仿 renderLoop.js 的“句柄先清空再回调”不变式。
- 新增 `core/three/perfMode.js`(+test)：低性能模式的纯逻辑（像素比上限、MSAA 采样、antialias 决策）。
- 新增 `utils/perf-snapshot.js`(+test)：性能快照文本化纯函数。
- `postfx.js`：saturation===1 时 `saturationPass.enabled=false`；`applySize` 不再重复调 `composer.setPixelRatio`（它内部已调 setSize）；新增 `setSamples()`（改 samples 必须丢 composer）与 `describe()`；导出 `DEFAULT_POSTFX_SAMPLES`。
- `ViewerEngine.js`：`getPerfSnapshot()`、`pixelRatioLimit` getter、`setLowPerformance()`、resize 短路（尺寸@像素比）、低性能模式读进构造参数（antialias/samples）。
- `lighting.js`：关闭光源改用 `intensity=0`（`visible` 恒 true），`enabledCount` 判据改为 `intensity>0`。
- `ModelLoader.js`：解码器模块级共享（`getGltfDecoders`/`disposeGltfDecoders`），loadGltf 不再 finally dispose。
- `useViewerEngine.js`：unmount 时 `disposeGltfDecoders()`。
- `settingsStore.js`：新增 `perf.lowPerformance`（默认 false）。
- `InfoHud.vue`/`Viewer.vue`：HUD 加“复制性能快照”按钮（剪贴板失败回退 console）。
- `Settings.vue`/`ModelCanvas.vue`：低性能模式开关 + 接线。
- 顺手修掉 `ModelCanvas.vue` 里重复注册两次的 `watch(() => model.root, syncInspection)`。
- `docs/设计文档.md`：新增 §36（诊断表含源码行号、交付、决策、自我纠正、验证、待真机确认），并更新 §29.1/§29.4 的性能快照出口与采集方法。

【验证】vitest 463/463（41 文件，基线 434/38）；diagnose-sfc 15/15；`pnpm build` 成功（3.88s）。未跑 cargo test（零 Rust 改动）。

【仍未做】① git commit；② 真机基准数字（§29.4 仍为空）；③ 视觉等价性肉眼确认。
- [2026-09-21 18:05] [工作记录] 阴影 + 五个后处理通道落地（未提交）：PostFx 改为可插拔通道架构，含 GTAO/描边/泛光/景深/调色 — model-viewer 本轮新增"阴影 + 后处理效果"（承接 §36 性能优化；**尚未 git commit**）。

【第一步是重构，不是加效果】PostFx 从硬编码三段式改成**可插拔通道**：
- 通道定义在 `src/core/three/postfx/*.js`，字段：`id / label / order / defaultEnabled / defaultSettings / ranges / heavy` + `create / update / isIdentity / describe / dispose`。
- 组装：按 order 升序插在 RenderPass 之后，OutputPass 固定最后。
- **所有通道在 composer 创建时一次性建好，之后只切 `pass.enabled`** —— 开关效果不重建 render target。
- `isIdentity(settings, pass)` 把 §36 的"恒等跳过"通用化（AO 强度 0、泛光 0、调色全默认、描边无选中都自动跳过）。
- `saturation` 拆到 `postfx/saturation.js`；`postfx.js` 保留全部原有导出，**重构后 463 个既有用例零改动全绿**。

【五个通道】outline(10,默认开)/gtao(20,默认开,heavy)/bloom(30,**默认关**,heavy)/dof(40,**默认关**,heavy)/grade(80,默认开)/saturation(90,默认开)。
- 泛光与景深默认**关**：用户授权"效果优先可默认开"，但这两个会主动糊掉/模糊模型，与查看器定位冲突，故默认关（随时可开，已在文档与汇报中明说）。
- 没做 LUT：与"饱和度 + 5 种色调映射"重叠，且需要 3D 查找表资源；改用分级 shader 做色温+暗角。**刻意不做对比度**（那是显示空间操作，放 OutputPass 之前会变成"曝光式"结果）。
- 世界尺度参数由引擎写入：gtao 的 `sceneRadius`、dof 的 `focusDistance`（相机移动时更新，带阈值去抖）。

【阴影（诊断发现项目原本零阴影）】`lighting.js` 只让主光 castShadow；`stage.js` 加 ShadowMaterial 接收面（只显示阴影、自身透明）；`fitShadowCamera(box)` 按包围盒重算正交范围且**不动 light.target**（改靶心=悄悄改打光）。**关键：`shadowMap.autoUpdate = false` + 脏标记**，只在模型/可见性/摆放/轴向/光源/动画帧变化时重渲 —— 相机移动不影响影子，所以静态查看零 shadow map 开销。

【配套】`postfxStore.js`（单个 JSON 键 `postfx.channels`，默认值只从通道定义取；持久化只保留 `ranges` 里的键，天然排除引擎写入的运行时字段）；低性能模式 `setHeavyChannelsEnabled` 压制 heavy 通道但保留 UI 开关；`displayStore.showShadow`（默认开）；DisplayPanel 动态渲染通道开关与滑杆；Viewer.vue 的 onSelectNode/onFocusNode 调 `engine.setSelectedNode`；性能快照加"效果通道"行。

【验证】vitest **495/495（42 文件，基线 463/41）**；diagnose-sfc 15/15；`pnpm build` 成功。新增 `postfxStore.test.js`；`postfx.test.js` 12→26（含**内置通道冒烟测试**：用真实 Scene+PerspectiveCamera 逐个 create/setSize/dispose）。

【仍待】① git commit；② **真机验证五个通道的实际画面与兼容性**（Node 测不了 GPU；尤其要确认 AO/泛光在半透明背景与"仅线框"下是否异常）；③ 用 §29.4 基准测 GTAO 默认开带来的开销 —— 这是"效果优先"的代价，必须用数字说话。
- [2026-09-21 18:15] [工作记录] 已提交并推送：远端 origin/main = c06e4f0（§36 性能优化 + §37 阴影与后处理 + 阴影 bug 修复，34 文件） — model-viewer 本轮改动已提交并推送完成。**远端 origin/main = c06e4f0**（本地与远端一致，`main...origin/main` 无 ahead/behind）。

【提交】c06e4f0 `feat(render): 阴影与后处理通道扩展，以及渲染/加载性能优化` —— **34 个文件**（19 改 + 15 新），conventional commit + 四段 body（性能优化 §36 / 阴影与后处理 §37 / 阴影 bug 修复 §37.7 / 验证结果）。

【本提交覆盖的两轮工作】
1. 渲染与加载性能优化（§36）：resize 去抖、跳过恒等饱和度 pass、光源开关改用 intensity=0、解码器应用级共享、低性能模式、性能快照出口、修掉 ModelCanvas 重复 watch。
2. 阴影与后处理（§37）：PostFx 重构为可插拔通道（`src/core/three/postfx/` 下 7 个文件）；五个通道（描边/GTAO/泛光/景深/调色）；阴影（主光投影 + ShadowMaterial 接收面 + autoUpdate=false 脏标记）；并修复"模型完全没有阴影"（§37.7：光源侧漏首次同步 + 模型网格从未开 castShadow）。

【验证基线（最新，供后人对齐）】vitest **498/498（42 文件）**、`scripts/diagnose-sfc.cjs` **15/15**、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【推送要点（复现用）】push 必须 `sandbox_permissions: danger-full-access`：受限沙箱下 ssh 经 sh.exe 包装会报 `couldn't create signal pipe, Win32 error 5`。本次用 `$env:GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 加 `git push`，一次成功。**git commit 的 -m 消息避开 ASCII 双引号**（PowerShell 会拆成 pathspec），多段内容用多个 -m 传。

【仍未做（用户侧真机验收）】① 阴影是否真的出现（本次刚修的 bug，需用户确认）；② 五个后处理通道的实际画面与兼容性（AO/泛光在半透明背景与「仅线框」下是否异常）；③ 用 §29.4 基准测 GTAO 默认开的性能代价 —— 这是"效果优先"的代价，数字仍缺；④ §36.6 与 §37.6 里列出的其余人工确认项。
- [2026-10-03 16:27] [工作记录] 外壳改为悬浮覆盖层（侧栏默认折叠、工具栏常驻，未提交）：Viewer.vue 布局重写 + §38 — model-viewer 外壳改为悬浮覆盖层（侧栏可折叠且**默认收起**、工具栏常驻）——**尚未 git 提交**。

【改动】`src/views/Viewer.vue`（模板与布局样式整体重写：去掉 el-container / el-header / el-main / el-aside，改为 `div.viewer` + `.viewer__stage{position:absolute;inset:0}` + 悬浮 `.viewer__toolbar` + 悬浮 `.viewer__aside` + **独立**的 `.viewer__aside-toggle`）；`src/style.css` 新增 `--viewer-toolbar-height: 52px`；`src/components/viewer/InfoHud.vue` 的 top 改为 `calc(var(--viewer-toolbar-height) + 10px)` 让开工具栏；`docs/设计文档.md` 新增 §38。

【默认状态（用户明确要求）】侧栏**默认收起**：`asideCollapsed` 初值 `true`，进入查看器先让画布吃满窗口，需要时点右边缘按钮展开。状态是**会话级、不持久化**，因此每次打开应用都是默认收起；会话内展开后切到设置页再回来仍保持（keep-alive 缓存）。

【关键决策】① 折叠用 `transform: translateX()` 而非动画 width（宽度动画每帧触发布局，旁边有 WebGL 画布在渲染）；② 折叠按钮**独立于侧栏**、收起后回到屏幕右边缘（若放进侧栏内部，收起即失去再次打开的入口）；③ 收起时同时 `opacity:0` + `pointer-events:none`（否则透明区域仍拦截画布鼠标操作，表现为拖不动模型）；④ 让位量集中成一个 CSS 变量；⑤ 画布 `absolute inset:0` → 折叠侧栏**不再触发画布 resize**，顺带避开后处理 applySize 重建 render target 的那条路径。

【验证】vitest 498/498（42 文件）、`scripts/diagnose-sfc.cjs` 15/15（Viewer.vue 绑定 96 个）、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【待真机确认】① 默认收起时右边缘按钮可见且可点开；② 工具栏「设置」按钮靠右（本轮修掉的回归）；③ 亮色主题浮层可读性；④ InfoHud 是否完全避开工具栏；⑤ `backdrop-filter` 在横跨全宽工具栏上的性能代价（掉帧则去掉这两处 blur）。

【提交状态】累积**三批**未提交改动：§38 悬浮布局 + §39 点设置模型丢失修复 + 本次默认折叠。用户尚未要求提交推送。
- [2026-10-03 16:34] [工作记录] 修复点设置后模型丢失（未提交）：根因是路由卸载触发引擎 dispose，改用 keep-alive 缓存查看器 + §39 — model-viewer 修复"点设置后模型丢失"（**尚未 git 提交**）。

【根因（路由层，非渲染层）】`App.vue` 原本是裸的 `<router-view />`，`/` 与 `/settings` 是独立路由 → 跳转时 `Viewer` 组件被**卸载** → `useViewerEngine` 的 `onBeforeUnmount` → `engine.dispose()` → `disposeObject3D(currentRoot)` 释放模型资源；返回时重建的是空引擎。**这是既有问题**（路由自 M0 起如此设计），不是 §38 布局重构引入的，布局改动只是让入口更容易被点到。

【修复】`App.vue` 用 `<router-view v-slot="{ Component }"><keep-alive :include="['Viewer']"><component :is="Component" /></keep-alive></router-view>`（只缓存查看器，不缓存设置页）。另有三处配套，缺一不可：① `Viewer.vue` 加 `defineOptions({ name: 'Viewer' })`（include 按组件名匹配，显式声明避免改名后静默失效）；② `ViewerEngine` 新增 `suspend()`/`resume()`，并让 `handleResize` 与 `ResizeObserver` 在 suspended 时直接返回（隐藏期间画布尺寸报 0，否则会把 render target 缩到 1×1、返回时再放大，白重建两遍 GPU 资源；`resume` 里必须先清 `lastResizeKey` 否则重算被短路挡掉）；③ Viewer.vue 新增 `isActive` ref，`useHotkeys` 的 `enabled` 由 `() => true` 改为 `() => isActive.value`（快捷键监听在 window 上，与视图可见性无关）。

【验证】vitest 498/498（42 文件）、`scripts/diagnose-sfc.cjs` 15/15（Viewer.vue 绑定 96 个）、`pnpm build` 成功（453ms）。未跑 cargo test（零 Rust 改动）。文档见 §39。

【待真机确认】① 点设置再返回模型仍在且**瞬间恢复**（无需重新加载文件）；② 在设置页按 f/1/s 等快捷键无任何反应；③ 返回后画布尺寸正常、侧栏折叠状态保持。

【提交状态】累积两批未提交改动：§38 悬浮覆盖层布局 + §39 本修复。用户尚未要求提交推送。
- [2026-10-03 16:42] [工作记录] 选中描边改橙红并补「清除高亮」（未提交）：新增 selection.js + 修掉 el-tree 空串静默失败 + §40 — model-viewer 选中高亮两项改动（**尚未 git 提交**）：

【1. 描边改橙红】`src/core/three/postfx/outline.js`：`OUTLINE_VISIBLE_COLOR` 由蓝 `#7fb2ff` 改为橙红 `#ff6b35`，`OUTLINE_HIDDEN_COLOR`（被遮挡部分）由 `#2a3f66` 改为同色相压暗的 `#8a3419`。原先的注释"与线框覆盖层同色系，保证选中与线框是一套语言"已**反向更新**：橙色选中 + 蓝色线框（`shadeModes.js` 的 `OVERLAY_COLOR`）色相拉开，两者同时出现才分得清哪个是被选中的节点。

【2. 补上「清除高亮」】此前选中是单向的（只能改选另一个节点，无法回到"什么都没选"）。新增两个等价入口：工具栏「清除高亮」按钮（未选中时禁用）+ **再次点击已选中的那个节点**。判定抽成纯函数 `src/core/selection.js` 的 `resolveNodeClick(currentId, clickedId)`（再次点击同一节点返回空串）并配 `selection.test.js`。`Viewer.onSelectNode` 无需改动 —— 它本来就把空 id 当"清除"（`nodeId ? ... : null`）。

【3. 顺带修掉的 Element Plus 坑（关键）】清除后描边消失但**列表那一行高亮残留**。根因：el-tree 的 `setCurrentNodeKey('')` 既不是 `null`/`undefined`（不进清除分支），又找不到 key 为 `''` 的节点（`if (node)` 不进设置分支）→ **静默什么都不做**。修法：绑定处映射空值，`:current-node-key="selectedId || null"`（`modelStore` 仍用 `''` 表示无选中，转换只在这一处）。

【验证】vitest **501/501（43 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功（461ms）。未跑 cargo test（零 Rust 改动）。

【待真机确认】① 描边是橙红且清晰，与线框（`W` 键）同时开启时不混淆；② 三个清除路径都生效且**列表与视口一起**变干净（工具栏按钮 / 再次点击同一节点 / 切换模型）；③ 被遮挡部分的暗橙红描边深浅是否合适。

【提交状态】累积**四批**未提交：§38 悬浮布局 + §39 点设置模型丢失修复 + 侧栏默认折叠 + §40 本次高亮改动。
- [2026-10-03 16:51] [工作记录] 引入 Iconify/Material Symbols 图标（未提交）：unplugin-icons 编译期按需 +6KB，覆盖查看器全部高频按钮 + §41 — model-viewer 引入图标库（Iconify / Material Symbols）给高频按钮加图标（**尚未 git 提交**）。

【选型】`unplugin-icons` + `@iconify-json/material-symbols`（均 devDependencies），配置只有 `vite.config.js` 一行 `Icons({ compiler: 'vue3' })`。**刻意不用 Iconify 运行时 API**（桌面版必须离线）也**不用 `addCollection(整集)`**（会把数千图标打进安装包）。`~icons/material-symbols/xxx` 在编译期变成 Vue 组件，只打包真正 import 的那几个。

【体积实测】`Viewer-*.js` 482 → **488 KB（+6 KB）**，`index-*.js` 未增。

【覆盖范围】工具栏（打开/适配/重置/视图/着色/截图/设置）、层级面板（显示/隐藏/重置/清除高亮/聚焦）、动画条（播放/暂停/停止）、信息浮层（展开/关闭/复制快照）、加载遮罩（取消）、空状态（打开模型）、最近文件（清空/移除）、显示面板（通道重置/恢复默认）、光照面板（导入/移除/保存主题/主题行三动作）。**顺带把动画条原本手写的内联 SVG 播放/暂停/停止换成了图标库同一来源**。

【窄容器决策】侧栏仅 340px，层级面板工具栏与光照主题表格操作列（152px 放 3 个动作）改用**纯图标 + tooltip**（「图标+文字」会溢出）；每个纯图标位置都配了 tooltip 保可发现性。

【⚠️ 非预期变更（需真机确认）】`pnpm add` 把范围内依赖解析到最新：`element-plus` 2.13.7 → **2.14.5**、`vue` 3.5.32 → **3.5.42**、`vite` 8.0.4 → **8.3.0** 等（均符合原 `^` 范围）。全量测试通过，但 Element Plus 次版本升级的组件外观/行为需真机看一眼。

【验证】vitest **501/501（43 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功（653ms，全部图标名解析通过）。未跑 cargo test（零 Rust 改动）。文档见 §41。

【待真机确认】① 纯图标按钮 tooltip 是否都可弹出、语义是否一眼可懂；② **窄窗口（~900px 以下）工具栏是否拥挤**（加图标后总宽度增加，最可能出问题处）；③ 亮色主题下图标对比度；④ Element Plus 升级后的组件外观。

【提交状态】累积**五批**未提交：§38 悬浮布局 + §39 点设置模型丢失修复 + 侧栏默认折叠 + §40 选中高亮改动 + §41 图标库。
- [2026-10-03 16:54] [工作记录] 层级树聚焦改为平滑过渡（未提交）：补 animate:true；发现「适配视图」仍是瞬移待定 + §42 — model-viewer 层级树「聚焦」改为平滑过渡（**尚未 git 提交**）。

【改动】`ViewerEngine.focusNode()` 给 `fitToObject` 补上 `animate: true`（`src/core/three/ViewerEngine.js`）。此前它走默认的瞬时落位路径，点「聚焦」时视角是"跳"过去的。时长沿用 `DEFAULT_TWEEN_MS = 320ms`，与「切换视图预设」一致。

【根因：不是默认值问题，是漏传参数】`fitToObject` 的 `animate` 默认 `false` 是**刻意**的（加载模型、重新摆放、尺寸变化这类程序化路径必须立刻到位）。所以问题在于"聚焦"这个**用户主动**的视角跳转当时没显式传 `animate: true`。

【机制本来就有、无需额外处理】① 系统开启「减少动效」偏好时 `animateCameraTo` 会自动退回瞬时；② 连续点不同节点不会排队，新补间直接接管上一个。

【顺带发现的不一致（**未改，待用户决定**）】同一界面三条同类操作，两条瞬移一条有动画：
- 聚焦节点（层级树按钮）→ 本次已改平滑
- **适配视图（工具栏按钮 / `F` 键）→ 仍瞬移**（`useModelOpen.fitView()` 调 `fitToObject()` 时同样没传 animate）
- 重置视图（工具栏 / `R` 键）→ 有动画（走 `setViewPreset`，默认 `animate: true`）
建议一并改（只差一个参数，否则同一工具栏两个按钮一个跳一个滑）。

【验证】vitest 501/501（43 文件）、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功（571ms）。未跑 cargo test（零 Rust 改动）。文档见 §42。
注：这是"接线"性质的改动（把已有参数传下去），`ViewerEngine` 需 WebGL 上下文、无单测覆盖，观感只能真机确认。

【待真机确认】① 聚焦过渡是否顺畅、**聚焦到很远的节点时 320ms 是否偏快**（跨度大可按时长自适应，`cameraTween.js` 备有 `MIN_TWEEN_MS=80`/`MAX_TWEEN_MS=2000`）；② 连续聚焦多节点是否被新补间干净接管；③ 开「减少动效」时是否瞬时到位。

【提交状态】累积**六批**未提交：§38 悬浮布局 + §39 点设置模型丢失修复 + 侧栏默认折叠 + §40 选中高亮改动 + §41 图标库 + §42 聚焦动画。
- [2026-10-03 17:00] [工作记录] 层级列表可见性开关改图标（未提交）：el-switch→图标按钮，状态用三重信号表达 + §43 — model-viewer 层级列表的可见性开关改为图标（**尚未 git 提交**）。

【改动】`src/components/panels/ModelTreePanel.vue`：每行右侧的 `el-switch` 换成**图标按钮**（`visibility` / `visibility-off`，两个名字此前已验证存在），与左侧「聚焦」图标按钮成为同一套。

【理由（与 §41.3 的窄容器决策同源）】`el-switch` **每行都占固定宽度**，而这一列本来就要和长模型名抢空间（§40 那轮修过的"长名字挤掉操作按钮"）。图标按钮更窄，视觉上也与相邻的「聚焦」统一。

【状态表达：换了控件必须补偿可辨性 —— 三重信号】
① 图标形状：实心眼睛（可见）/ 划掉的眼睛（隐藏）；
② 按钮颜色：用 Element Plus 的 `type`，可见 `default`、隐藏 `info`（灰）—— **用 `type` 而不是自定义 CSS**，既符合项目"复用 Element Plus 组件"的规范，也不必和它的样式特异性较劲；
③ 节点名：原有的 `tree-node__label--hidden`（删除线 + 变灰）保持不变。

【接口未变】点击回调从 `@update:model-value` 的 `$event` 改为显式取反（`!data.visible`），对外的 `toggle-visibility(nodeId, visible)` 事件签名不变，上层 `Viewer.onToggleNodeVisibility` 一行未动。

【验证】vitest 501/501（43 文件）、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功（597ms）。未跑 cargo test（零 Rust 改动）。文档见 §43。

【待真机确认】① 可见/隐藏两态的图标是否一眼可辨（尤其**隐藏态在深色主题下的灰**）；② 点图标只切可见性、**不会顺带选中该节点**（`@click.stop` 仍在，需实测）；③ 长模型名下两个图标按钮的排布。

【仍待用户决定】「适配视图」（工具栏 / `F` 键）仍是瞬移，而「重置视图」有动画 —— 同一工具栏两个按钮行为不一致，改法只差一个参数（见 §42.2）。

【提交状态】累积**七批**未提交：§38 悬浮布局 + §39 点设置模型丢失修复 + 侧栏默认折叠 + §40 选中高亮 + §41 图标库 + §42 聚焦动画 + §43 可见性开关图标化。
- [2026-10-03 17:57] [工作记录] 已提交并推送：远端 276de46（§38~§43 七批 UI 改动，21 文件）；提交时排除来源不明的 .nvmrc 改动 — model-viewer 七批 UI 改动**已提交并推送**。**远端 origin/main = 276de46**（本地与远端一致，工作区干净）。

【提交】276de46 `feat(ui): 悬浮覆盖层布局、图标化与交互改进，并修复模型丢失等缺陷` —— **21 文件，+1292/−187**，提交信息按七个主题分段。

【覆盖的七批工作（详见设计文档 §38~§43）】
1. §38 悬浮覆盖层布局（画布 absolute inset:0 铺满，工具栏常驻悬浮，侧栏可折叠悬浮面板）
2. 侧栏**默认收起**
3. §39 修复"点设置回来模型丢失"（keep-alive 缓存查看器 + 显式组件名 + 隐藏期暂停尺寸响应 + 按 isActive 关停全局快捷键）
4. §40 选中高亮：描边改橙红 + 补清除高亮两入口；并修 el-tree 空串静默失败
5. §41 图标库：Iconify Material Symbols 经 unplugin-icons 编译期按需（+6KB、离线）
6. §42 层级树聚焦补 animate:true
7. §43 层级列表可见性开关 el-switch → 图标按钮

【依赖变更（同一提交内）】`pnpm add` 顺带把 element-plus 2.13.7→2.14.5、vue 3.5.32→3.5.42、vite 8.0.4→8.3.0 等解析到各自 semver 范围内最新。非主动升级，**组件外观需真机确认**。

【提交前回归（全量，因含依赖变更）】vitest **501/501（43 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【提交时排除的一处无关改动】暂存清单里出现 `.nvmrc` 由 `22.22.1` 改成 `22.23.3`（正好是当前机器的 node 版本，项目内没有任何 pnpm node 版本配置，来源不明、与本次功能无关），已 `git checkout` 回退、**未随本次提交**。若确需让项目跟上 node 版本，应另开一个 `chore` 提交。

【仍未做】① 真机验收清单（阴影是否出现、点设置后模型是否还在、五个后处理通道画面与兼容性、GTAO 默认开的性能代价、§29.4 基准数字仍为空、图标 tooltip 与窄窗口工具栏、Element Plus 升级后的组件外观）；② 待用户决定：「适配视图」（工具栏 / `F`）仍是瞬移而「重置视图」有动画，同一工具栏行为不一致，改法只差一个参数（§42.2）。
- [2026-10-03 18:02] [工作记录] 已提交并推送：远端 5e584b4（适配视图平滑 cf7e902 + .nvmrc 修正 5e584b4）；并记录 §44 真机验收 — model-viewer 本轮收尾（**已提交并推送**）：**远端 origin/main = 5e584b4**（本地与远端一致，工作区干净）。

【1. 适配视图改用平滑过渡】`src/composables/useModelOpen.js` 的 `fitView()` 改为 `engineRef.value?.fitToObject(undefined, { animate: true })`。至此三条同类操作统一：聚焦节点（层级树）/ 适配视图（工具栏、`F`）/ 重置视图（工具栏、`R`）都是平滑过渡。提交 `cf7e902`。
- **易踩细节**：第一个参数必须显式传 `undefined` 占位 —— `fitToObject(object = currentRoot, options)` 的默认值只在实参为 `undefined` 时生效，传 `null` 会被当成"没有对象"直接返回。
- **加载模型路径不受影响**（先查证再改）：`fitView` 的唯一调用点是工具栏与 `F` 键（`Viewer.vue`），加载走 `setModel` 内部的 `fitToObject`，保持瞬时 —— 这正是 `animate` 默认值为 `false` 的原因。

【2. 真机验收记录】用户回复"已确认"，据此在 `docs/设计文档.md` 新增 **§44**，按"§38~§43 的确认清单整体通过"记录（措辞注明未逐项说明细节，有例外可直接追加）。同时 §42.2 更新为三条操作的最终状态。

【3. 修正上一轮的误判（重要）】上一轮我把 `.nvmrc`（`22.22.1`→`22.23.3`）当成"来源不明"排除出提交，**那是错的**：本机只装了 node 22.23.3，版本包装器按 `.nvmrc` 找不到 22.22.1，导致测试与构建全部失败。已恢复并单独提交 `5e584b4 chore: 同步 .nvmrc 到当前 node 版本（22.23.3）`。教训已并入记忆 74f88d3a280d（修正为"先验证再排除"）。

【验证】vitest **501/501（43 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【仍是空白的一项】**§29.4 的性能基准数字**（十万级 / 四十万级三角面的 FPS 与性能快照文本）需按 §29.1 流程人工采集回填；§36.6 与 §37.6 里关于**开销大小**的条目同样仍待数字。"功能是否正常"的验收与"开销多大"是两件事，后者至今没有数据。
- [2026-10-05 09:38] [工作记录] assets/hdr 8 张全景压缩到 1600×800（97MB→22.2MB，原图未动）：ImageMagick Q16-HDRI + triangle 滤镜，动态范围已验证 — model-viewer 把 `assets/hdr/` 的 8 张全景 HDR 压缩到 1600×800 完成（**原图未动，待用户决定是否替换**）。

【结果】97.0 MB → **22.2 MB（−77%）**，全部 1600×800，`magick identify` 逐个验证。绝大多数文件 −75%~−84%；`隔壁.hdr` 本来就已经是 1600×800，体积不变。输出在 **`assets/hdr/1600x800/`**（新目录），8 个原文件保持原样 —— 覆盖不可逆，先问过用户。

【命令】本机 ImageMagick 在 `D:\Environment\Scoop\apps\imagemagick\current\magick.exe`（**7.1.2-31 Q16-HDRI**）。批量：
`magick <in>.hdr -filter triangle -resize 1600x800 <out>.hdr`
`-resize WxH` 是"装入该框、保持比例、只缩不放"，所以已是目标尺寸的图不会被放大，2:1 的源正好落成 1600×800。

【动态范围验证（关键）】对比原图与压缩图的 `mean`/`max`：石林 mean 38446→38319、max 497656→495608；灯光室-2 与 灯光室-白-黑 的 **max 完全一致**（60927.1 / 68095）。mean 的微小下降是降采样的正常平滑；max 基本不变即证明**没有截断、也没有 ringing**。

【顺带查清】`src/` 里**没有任何代码引用 `assets/`**（grep 无匹配），所以该目录是纯源素材，**不会进应用也不会进安装包**。若要把这些 HDR 用到应用里（例如做内置环境贴图预设），必须另放到 `public/`（原样复制进 dist）或 `src/assets/`（走 vite 处理）。

【待用户决定】① 是否用压缩版替换原文件（替换后 `assets/hdr/` 下即 1600×800 版本，原图不再保留）；② 是否要把它们接进应用作为环境贴图来源。
- [2026-10-05 09:42] [工作记录] 应用图标已用新源图重新生成（未提交）：RMSE=0 验证嵌入成功；productName 已改为 ModelViewer；assets/hdr 119MB 待决定 — model-viewer 应用图标已用新源图重新生成完成（**图标相关改动尚未提交**）。

【做了什么】源图 `assets/Icon.png` 已被用户更新为 2048×2048 / 8-bit TrueColorAlpha / 3.4 MB 的新图。执行 `pnpm tauri icon assets/Icon.png` → `src-tauri/icons/` **17 个文件**；随后按既有流程收尾：① 删掉 `android/` 与 `ios/`（`tauri icon` 默认连移动端一起生成）；② `src-tauri/icons/64x64.png` → `public/favicon.png`；③ `touch src-tauri/build.rs` 后 `cargo build`（28.9 s，**不 touch 的话 tauri-build 不会重编译，资源会停在旧图标**）。

【客观验证（比肉眼比对更硬）】用 .NET `ExtractAssociatedIcon` 从 `src-tauri/target/debug/model-viewer.exe` 抠出图标，与新生成的 `src-tauri/icons/32x32.png` 做 RMSE 比对：**RMSE = 0（完全一致）** —— 证明新图标确实嵌进了 exe，避开了"不重编译"那个坑。favicon 与新源图缩放的 RMSE = 1.6%（`tauri icon` 与 magick 缩放算法差异，属正常）。`bundle.windows.nsis.installerIcon/uninstallerIcon` 早已配好，所以**下次 `pnpm tauri build` 时安装包图标会自动更新**（本轮未跑打包做端到端验证）。

【状态变更（用户采纳了上一轮的方案 A）】`src-tauri/tauri.conf.json` 的 **`productName` 已由 `三维模型查看器` 改为 `ModelViewer`**。影响：安装目录与安装包文件名变英文（`%LOCALAPPDATA%\ModelViewer\`、`ModelViewer_0.1.0_x64-setup.exe`）；**开始菜单快捷方式名与「设置 → 应用」里的显示名也跟着变英文**；窗口标题由 `app.windows[].title` 独立控制，**保持中文不受影响**；旧目录 `%LOCALAPPDATA%\三维模型查看器\` 会残留，需手动卸载一次。

【待用户决定（本轮结束时仍未定）】① **`assets/hdr/` 共 119.2 MB 且全部 untracked**（8 张原图 97 MB + 我上一轮生成的 `1600x800/` 22 MB）—— 直接提交会把 119 MB 塞进仓库，需先决定：加 `.gitignore` 排除 / 只提交压缩版 / 都提交；② `public/favicon.svg` 已确认**不被任何文件引用**（Vite 模板遗留），可删；③ 是否跑一次 `pnpm tauri build` 对安装包图标做端到端验证；④ 图标相关改动是否现在提交。
- [2026-10-05 09:57] [工作记录] 8 张全景 HDR 内置进应用（未提交）：新来源 builtin 复用 imported 的纹理路径，public/hdr 22.2MB 进安装包 + §45 — model-viewer 把 8 张全景 HDR **内置进应用**（**尚未 git 提交**，与图标改动同批待提交）。

【交付】新环境来源 `builtin`，位置在光照面板「来源」（影棚 / 渐变 / **内置** / 导入 / 无），选中后用下拉挑具体那张。
- 资源：`public/hdr/` 共 8 个文件 **22.2 MB**（vite 原样复制进 `dist`，不打进 JS bundle）；**dist/hdr 实测 8 files / 22.2 MB**，确认真的进了产物。
- 文件名用 **ASCII**（`studio-1.hdr`、`mountain.hdr`、`stone-forest.hdr`…），界面显示中文（灯光室 1 / 山地 / 石林）—— 把"技术标识"与"用户可见名"分开。理由：运行时经 URL 取，非 ASCII 路径在自定义协议与子路径部署下都出过问题。
- 清单与工具函数：新增 `src/constants/builtinEnvironments.js`（`id` 持久化 / `label` 中文 / `file`；`resolveBuiltinEnvironment`、`builtinEnvironmentLabel`、`builtinEnvironmentUrl`，后者用 `document.baseURI` 拼**绝对** URL，与解码器路径同一套理由）。

【关键设计】内置与用户导入在**后续处理上完全相同**（读文件 → `registerImportedTexture` → PMREM），因此只抽出"URL 从哪来"这一层：
- `environment.js` 新增 `resolveEnvironmentTextureUrl(environment)`（imported 取 customHdrUrl / builtin 按 id 推导）与 `environmentTextureName(environment)`；
- `resolveEnvironmentPlan` 把两者归为一类（`needsTexture`），`kind` 仍复用 `imported`，**缓存键前缀由 `imported|` 改为 `texture|`**（共用同一条缓存路径）；
- `ViewerEngine` 方法改名：`needsImportedEnvironment` → `needsEnvironmentTexture`、`loadImportedEnvironment` → `loadEnvironmentTexture`；
- 但**类型没有硬塞**：内置是应用资源，不需要 asset 协议重新授权、也没有数据目录副本路径，故用独立字段 `environment.builtinId`，避免 `degradeStaleImportedEnvironment` 那类"按来源类型判断"的逻辑变别扭。

【UI】`LightingPanel` 的「来源」加内置按钮（五个选项在 340px 侧栏排不下 → CSS `flex-wrap`），并加内置下拉；`onSourceChange` 在切到内置而此前未选过时补默认 id（否则 builtinId 为空会让引擎找不到贴图、界面出现空选择框）。

【体积（已向用户确认并获接受）】安装包 4.29 MB → 约 **23 MB**（+22.2 MB 资源；NSIS 的 LZMA 对已 RLE 压缩的 HDR 再压有限）；`dist/` ~5 MB → ~27 MB。

【验证】vitest **512/512（44 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。新增 `builtinEnvironments.test.js`（8 例）+ `environment.test.js` 补内置路径（已登记→复用 imported 且键随 id 变；未加载完 / id 已失效→退化渐变并标 fellBack，保证不黑屏）。未跑 cargo test（零 Rust 改动）。文档见 §45。

【最该真机确认的一条】**Tauri 下 `/hdr/*.hdr` 能否取到** —— 服务 `public/` 静态资源的方式与 dev 服务器不同，这是 ASCII 文件名想规避但必须实测的风险点。另附：8 张图观感、五按钮换行排版、存为主题后重启能否恢复。

【遗留待定】`assets/hdr/` 共 **119.2 MB 且全部未被 git 跟踪**（97 MB 原图 + 22 MB 我生成的 `1600x800/`）；它**不需要入库**（内置用的是 `public/hdr/` 那份），建议加 `.gitignore`，但属版本控制策略，等用户确认。另：图标改动（已重新生成、RMSE=0 验证嵌入）与本轮同批未提交。
- [2026-10-05 10:05] [工作记录] 修复内置切换不起作用（未提交）：调用点只看 customHdrUrl 导致内置永远退化渐变；改参数为回调 + 两条护栏 + §45.7 — model-viewer 修复"光照面板切「内置」不起作用"（**尚未 git 提交**，与图标 + 内置 HDR 同批）。

【现象】用户实测：切到「内置」并选中一张全景图后，环境没有任何变化。

【根因（我的实现疏漏，与 Tauri 取文件无关）】`EnvironmentManager.apply` 判断"目标贴图是否已登记"时只看一个字段：
```js
resolveEnvironmentPlan(environment, {
  importedReady: this.hasImportedTexture(environment.customHdrUrl),   // ← 只看 customHdrUrl
})
```
而**内置来源没有 `customHdrUrl`**（为 `null`）→ 永远 `importedReady = false` → `resolveEnvironmentPlan` 每次都返回"退化为渐变" → **切了等于没切**。上一轮"复用导入那条路径"的方向是对的（见 d5838c434600），漏的是**调用点**没有跟着换成统一解析出的 URL。文档 §45.7。

【修法：不止改一行】第一版在调用点改成 `this.hasImportedTexture(resolveEnvironmentTextureUrl(environment))` —— 能用，但那等于**又把"用哪个 URL 去问"交给调用方**，保留了下一次写错的机会。最终把 `resolveEnvironmentPlan` 的参数由**布尔值换成回调**：
`{ importedReady: <boolean> }` → `{ hasTexture: (url) => boolean }`。
理由：**该函数内部本来就已经算出 `textureUrl`**（靠 `resolveEnvironmentTextureUrl` 推出），让调用方再解析一遍是重复知识、必然可能不一致。收敛后"用哪个 URL 判断"只有一个答案。

【护栏】`environment.test.js` 新增两条**照 bug 写的**用例：① 内置来源必须拿**推导出的** URL 去查询（断言查询参数匹配 `/hdr/mountain.hdr$`），而不是那个不存在的 `customHdrUrl`；② 推不出 URL 时**不应发起查询**（避免拿 `null` 去问）。—— 关键手法：**断言"传给依赖的中间输入"而不只是最终结果**，否则这类 bug 测不出来。

【验证】vitest **514/514（44 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【待用户重试】重启 `pnpm tauri dev` 后切「内置」。若**仍不生效**，则落到 §45.5 列出的那个风险点：`tauri.localhost` 服务 `public/` 静态资源的方式（需看 devtools 里 `/hdr/*.hdr` 是否 404）。`app.windows[].devtools` 是开着的，可让用户看控制台。

【提交状态】累积**三批**未提交：图标重新生成（RMSE=0 已验证嵌入）、8 张 HDR 内置、本次修复。另 `assets/hdr/` 119.2 MB 仍未被 git 跟踪、建议 `.gitignore`（等用户确认）。
- [2026-10-05 10:16] [工作记录] 内置环境贴图第二处缺陷已修（未提交）：取纹理也误用 customHdrUrl 导致 scene.environment=null；改由 plan 携带 textureUrl + 可见条件清单 — model-viewer 内置环境贴图**第二处缺陷已修**（**尚未 git 提交**，与图标 + 内置 HDR + 上一轮修复同批）。

【根因（第二处，也是"完全没生效"的真正原因）】`src/core/three/environment.js:226` 取纹理时同样误用了 `customHdrUrl`：
```js
this.currentTexture = this.generateFromImported(environment.customHdrUrl)   // 内置来源这里是 null
```
→ `generateFromImported(null)` 查不到 → 返回 `null` → `scene.environment = null`。上一轮只修了"要不要用贴图"的判断（`hasTexture`），漏了"去取哪张贴图"，于是**内置贴图从未被应用过** —— 表现不是"效果弱"，而是完全无效。

【修法（彻底堵住"重复推导"）】让 `resolveEnvironmentPlan` 把它**内部已经算出的 URL 一并返回**：
```js
return { kind, cacheKey: `texture|${textureUrl}`, fellBack: false, textureUrl }
```
`apply` 改为 `this.generateFromImported(plan.textureUrl)`。这样调用方**没有机会**再解析一次。
【护栏】`environment.test.js` 新增 2 条：① 需要贴图时 plan 必须带上可用的 `textureUrl`（内置的断言匹配 `/hdr/stone-forest.hdr$`）；② 退化为渐变时不带 `textureUrl`，调用方据此不会去取一张不存在的纹理。

【验证】vitest **516/516（44 文件）**、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。**仍需用户在真机确认现象**（无法在此环境渲染验证）。

【本轮调研产出：内置/导入环境贴图"什么情况下看得出效果"（已答复用户，供后续复用）】
- ✅ **背景设为「环境贴图」**（显示面板 → 背景）→ 整幅全景图直接成为背景，**与模型材质无关，最直观**，也是推荐的验证入口
- ✅ 模型是 glTF/GLB（PBR）且**金属度高** → 明显镜面反射
- ✅ FBX（Phong）/ Lambert → 生效但弱于 PBR
- △ **STL / PLY / OBJ**（项目默认黏土材质 `metalness: 0.1 / roughness: 0.65`）→ **很微弱**，环境贴图只贡献柔和间接光，几乎看不到反射
- ❌ 着色模式 = 法线 / UV 棋盘格 / 仅线框（材质被换成 `MeshNormalMaterial` / `MeshBasicMaterial` / `LineBasicMaterial`，都不吃 `scene.environment`）
- ❌ 光照面板的「环境贴图强度」= 0

【若按上述路径仍无变化】则落到 §45.5 那个风险点：`tauri.localhost` 服务 `public/` 静态资源（`app.windows[].devtools` 已开，让用户看 `/hdr/*.hdr` 是否 404）。

【提交状态】累积**四批**未提交：图标重新生成、8 张 HDR 内置、内置切换判断修复、本次取纹理修复。`assets/hdr/` 119.2 MB 仍未被 git 跟踪、建议 `.gitignore`（待用户确认）。
- [2026-10-05 10:26] [工作记录] 修复切换内置全景图"偶发"不生效（未提交）：提前 return 使 lightingState 过期 + 晚到请求覆盖最新选择，两处同修 + §45.8 — model-viewer 修复"切换内置全景图**偶发**不生效"（**尚未 git 提交**，与图标 + 内置 HDR + 前两轮修复同批）。

【现象】用户报告：切内置全景图时**偶发**切换后不起作用 —— 多数正常、偶尔没反应。（"偶发"这个词直接指向竞态。）

【根因：两处缺陷叠加成一次覆盖】
① `ModelCanvas.applyLightingSettings` 在"需要读文件"时**提前 `return`、没有调 `applyLighting`** → 引擎内部的 `this.lightingState` 停留在**旧值**；
② `ViewerEngine.loadEnvironmentTexture` 加载完成后用的是 `this.applyLighting(this.lightingState)` —— 那个旧值。
时序（连切两张）：
```
切到 A → 开始读 A（lightingState 未更新）→ return
切到 B → 开始读 B（lightingState 仍未更新）→ return
A 先读完 → applyLighting(旧状态) → 套用旧图
B 读完   → applyLighting(旧状态) → 缓存键与 currentKey 相同且 currentTexture 非空 → 直接跳过
```
结果界面停在旧图上，**用户的选择始终没生效**。之所以"偶发"：只在"前一张读完之前又切了下一张"时触发，且后果取决于两次异步读取的**完成顺序**；慢慢切永远复现不出来。§45.8。

【修法（两处，缺一不可）】
① `ModelCanvas` 改成**先 `applyLighting(settings)`、再按需读文件**（去掉提前 return）→ `lightingState` 始终是最新选择；此刻贴图尚未登记，管线先退化为渐变，文件就绪后引擎自己切过去。
② `ViewerEngine` 应用前用新增纯函数 `shouldApplyLoadedTexture(currentEnvironment, loadedUrl)`（放在 `environment.js`）判定 → **晚到的旧请求不再覆盖最新选择**，只登记进缓存、不应用（登记总是有益的，下次切回来即命中）。判定抽成纯函数是因为它就是"这条竞态"的可测表达形式。

【护栏】`environment.test.js` 新增 4 条：读到的正是当前选中的 → 应用；已被切走 → 不应用；用户已切到非贴图来源 → 不应用；缺 URL / 缺当前环境 → 一律不应用（防御性）。

【验证】vitest **520/520（44 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【待用户复测】重启 `pnpm tauri dev` 后**快速连续切换几张内置图**（不等加载完就切下一张）—— 这是原来能复现的操作。控制台正常会打印 `环境贴图已就绪但用户已切换，暂不应用: xxx`（可据此确认竞态被拦住）。

【提交状态】累积**五批**未提交：图标重新生成、8 张 HDR 内置、内置切换判断修复、取纹理修复、本次竞态修复。`assets/hdr/` 119.2 MB 仍未被 git 跟踪、建议 `.gitignore`（待用户确认）。
- [2026-10-05 10:37] [工作记录] 跟随 three 上游弃用：RGBELoader → HDRLoader（未提交）：后者只是前者的包装，零风险替换 + 该警告反证链路已通 — model-viewer 跟随 three 上游弃用：`RGBELoader` → `HDRLoader`（**尚未 git 提交**，与前面几批同批）。

【现象】控制台出现 `RGBELoader has been deprecated. Please use HDRLoader instead.`

【根因（读源码确认，零风险替换）】three r180 起 `RGBELoader.js` 只剩一层包装：
```js
import { HDRLoader } from './HDRLoader.js';
// @deprecated, r180
class RGBELoader extends HDRLoader {
  constructor( manager ) { console.warn( 'RGBELoader has been deprecated...' ); super( manager ); }
}
```
即**唯一区别就是那条警告**，换成 `HDRLoader` 行为完全一致。

【改动】`src/core/three/environment.js` 的 `loadEquirectangularTexture`：非 exr 分支改用 `import('three/addons/loaders/HDRLoader.js')` + `new HDRLoader().loadAsync(url)`（.exr 仍走 `EXRLoader`，本轮确认它**未**弃用 —— 它唯一那条 warn 是"跳过未知头部格式"的正常运行时提示）。`src/core/three/lighting.js` 里提到 RGBELoader 的注释同步更新。

【验证】① `node -e "import('three/addons/loaders/HDRLoader.js')"` → 路径可解析、导出 `HDRLoader`（这类动态 import 不会被 build 静态校验，必须单独验）；② 全仓 grep 确认代码中无 `RGBELoader` 残留（仅注释里提及，用于说明替换原因）；③ vitest **520/520（44 文件）**、`pnpm build` 成功。未跑 cargo test（零 Rust 改动）。

【一个有诊断价值的观察】**这条警告此前一直没出现，恰恰是因为内置贴图从未加载成功**（前两轮修的两个 bug 让 HDR 加载器从未被实例化）。所以它现在出现，反过来证明"文件真的读进来、加载器被构造了"——链路已通。（同类信号：某条日志/警告本该出现却没有，通常说明那段代码路径从未执行。）

【提交状态】累积**六批**未提交：图标重新生成、8 张 HDR 内置、内置切换判断修复、取纹理修复、异步竞态修复、本次弃用跟随。`assets/hdr/` 119.2 MB 仍未被 git 跟踪、建议 `.gitignore`（待用户确认）。文档：本轮未单开章节，原因写在代码注释里（§45.7/§45.8 已覆盖前几轮）。
- [2026-10-05 14:32] [工作记录] assets/hdr 已加入 .gitignore（未提交）：根锚定规则只命中它，public/hdr 内置资源仍会入库并已双向验证 — model-viewer 把 `assets/hdr/` 加入 `.gitignore`（**尚未 git 提交**）。

【改动】`.gitignore` 新增一条（第 33 行）：
```
# HDR 全景原始素材 + 缩放中间产物（合计 ~119 MB，体积过大不入库）。
# 注意：应用**内置**的是 public/hdr/ 下那份压缩版（8 张 / 22 MB），**那份必须入库** ——
# 别因为名字相似把它一起忽略掉；本规则以根目录锚定，只命中 assets/hdr/。
assets/hdr/
```
规则写成 `assets/hdr/`（带前导路径 + 结尾斜杠）：锚定仓库根、只匹配目录，因此不会命中 `public/hdr/`。**故意在 .gitignore 里写了那条警示注释** —— 两个名字太像，后人顺手加规则时很容易把内置资源一起忽略掉，而那种错误要到"安装包里没有环境贴图"才会暴露。

【验证（三步，都做了）】
1. `git check-ignore -v assets/hdr/` → `.gitignore:33:assets/hdr/  assets/hdr/`（确认命中，含规则行号）
2. `git check-ignore -v public/hdr/studio-1.hdr` → **无输出、退出码 1** = 未被忽略 ✓（内置资源仍会入库）
3. `git status --short` → 不再出现 `?? assets/hdr/`，而 `?? public/hdr/` 正常出现 ✓

【待提交清单（七项，用户尚未决定是否提交）】① 图标用新源图重新生成（17 个 icons + favicon）；② 8 张 HDR 内置（`public/hdr/` 22.2 MB + `builtinEnvironments.js` + 代码接线）；③ 内置切换判断修复；④ 取纹理修复（`scene.environment` 被设成 null）；⑤ 异步竞态修复（偶发不生效）；⑥ `RGBELoader` → `HDRLoader`；⑦ 本次 `.gitignore`。**注意 `public/hdr/` 的 22.2 MB 必须入库，仓库体积会 +22 MB**（内置方案的固有代价，用户已确认接受）。

【顺带确认】`assets/Icon.png`（图标源图的输入）不在忽略范围、仍会正常入库；它在本批中显示为 `M`（用户换了新图）。
- [2026-10-05 14:36] [工作记录] 已提交并推送：远端 b4bda58（三提交：图标 / productName→ModelViewer / 内置 HDR+三处修复）；仓库 +22MB，productName 副作用待下次装包 — model-viewer 七批改动**已提交并推送**。**远端 origin/main = b4bda58**（本地与远端一致、工作区干净）。

【三个提交】
- `5839dd5` `feat(icon):` 用新源图重新生成应用图标与 favicon（19 文件，二进制替换）
- `81aeccf` `chore(bundle):` `productName` 由 三维模型查看器 改为 **ModelViewer**（安装目录与安装包名去中文，采纳方案 A）
- `b4bda58` `feat(lighting):` 内置 8 张全景环境贴图 + **三处缺陷修复** + RGBELoader→HDRLoader + `.gitignore` 排除 assets/hdr

【拆分依据（可复用）】按"文件是否与其他主题交叉"决定：图标、productName 两组文件与其它主题不重叠 → 各自独立提交；内置 HDR 与三轮修复（判断/取纹理/竞态）改了同一批文件（`environment.js`/`ViewerEngine.js`/`ModelCanvas.vue`/`LightingPanel.vue`），**无法按文件拆开** → 合并为一个提交、在 message 里分段说明每个缺陷。

【两个需要知道的后果】
1. **仓库增大约 22 MB** —— `public/hdr/` 的 8 张内置 HDR 必须入库（内置方案的固有代价，用户已确认接受）；`assets/hdr/` 的 119 MB 已被 `.gitignore` 排除，未进仓库。
2. **`productName` 的副作用尚未实际发生**：下次装包时安装目录变成 `%LOCALAPPDATA%\ModelViewer\`，而旧的 `%LOCALAPPDATA%\三维模型查看器\` 会残留、**需手动卸载一次**。窗口标题不受影响（仍由 `app.windows[].title` 控制，保持中文）；开始菜单与「设置 → 应用」里的显示名会跟着变英文。

【提交前全量回归】vitest **520/520（44 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功、`dist/hdr` 实测 **8 files / 22.2 MB**。未跑 cargo test（零 Rust 改动）。

【待真机确认（都是"改完但无法在此环境验证"的）】① **内置全景图是否生效** —— 最快路径：打开 .glb → 显示面板背景设为「环境贴图」→ 光照面板切「内置」换几张，背景应整幅变化（这一步绕开材质参数，能一次分出方向）；② **快速连续切换**（不等加载完就切下一张）是否始终以最后选中者为准，控制台应打印 `环境贴图已就绪但用户已切换，暂不应用: xxx`；③ 控制台 `RGBELoader has been deprecated` 警告应消失；④ 应用图标（窗口/任务栏/开始菜单）已是新图，下次打包后安装包图标一并更新。
- [2026-10-14 11:08] [工作记录] 真机确认四项全过：内置全景图生效、快速连切停最后选中、RGBELoader 警告消失、图标已更新 — model-viewer：b4bda58 那批改动（内置 8 张全景 HDR + 三处修复 + 图标 + productName）的真机确认**四项全部通过**。

【用户真机确认（1 生效 / 2 停在最后选中那张 / 3 消失 / 4 图标已更新）】
- ① 内置全景图**生效**：光照面板「环境贴图 → 来源」选「内置」，切换「全景图」下拉，背景整幅变化。该项通过即证明走的是"推导出的内置 URL"而非 environment.customHdrUrl（此前内置切换永久无效的 bug 确已修好）。
- ② 快速连切内置全景图**以最后选中者为准**：连切多张（8 张：灯光室 1/2、灯光室·白黑、灯光室·白蓝、灯光室·蓝红、隔壁、山地、石林），不等背景变化就连切，最终停在最后选中的那张 → 竞态防护（loadEnvironmentTexture 里 shouldApplyLoadedTexture 判定 + 晚到请求丢弃）在真机有效。用户未报控制台是否出现 `环境贴图已就绪但用户已切换，暂不应用` 那条 console.info；该日志只是防护被触发的额外证据，不影响结论。
- ③ 控制台 `RGBELoader has been deprecated` 警告**已消失** → RGBELoader→HDRLoader 替换生效，并反证 HDR 加载链路确实被走到。
- ④ 应用图标（窗口/任务栏/开始菜单）**已更新**为新图。

【仍待下次装包才生效/发生的】安装包图标更新；productName 改名副作用 —— 安装目录变为 `%LOCALAPPDATA%\ModelViewer\`，旧 `%LOCALAPPDATA%\三维模型查看器\` 残留、**需手动卸载一次**。

【结论】该批次在真机无遗留缺陷，后续无需再针对"内置全景图/竞态/弃用警告/图标"做验证。
- [2026-10-14 11:18] [工作记录] 文件关联类型列描述精简为「三维模型」（未提交，待下次装包生效） — model-viewer：把资源管理器"类型"列的文件关联描述由「三维模型（glTF / FBX / OBJ / STL / PLY / 3MF）」精简为「三维模型」——**尚未 git 提交**。

【改动（2 文件）】
- `src-tauri/tauri.conf.json` `bundle.fileAssociations[0].description`：`三维模型（glTF / FBX / OBJ / STL / PLY / 3MF）` → `三维模型`。`name`（ProgID 键名`三维模型文件`）与 `ext`（glb/gltf/stl/fbx/obj/ply/3mf）**未动**。
- `docs/设计文档.md` §27.1 同步该字段说明（顺带留档"曾列出全部格式、后精简"）。

【字段分工（改动依据，来自 @tauri-apps/cli config.schema.json 的 FileAssociation 定义）】
- `description` = **Windows-only，显示在资源管理器 `Type` 列** —— 就是要改的目标。
- `name` = macOS `CFBundleTypeName`，Windows 上是 ProgID **键名**；只改 description → ProgID 键名不变 → **不产生上次 productName 改名那样需要手动清理的注册表残留键**（这是选用最小改动方案的原因）。

【注册表实证（读 HKCU，非推测）】
- `.glb/.gltf/.stl/.fbx/.obj/.ply/.3mf` 七种扩展名默认值统一指向 ProgID `三维模型文件`。
- `HKCU\Software\Classes\三维模型文件` 默认值 = 带全角括号的描述串（字符码 19977,22411,27169,32500 + 65288/65289）；`shell\open\command = D:\Program\ModelViewer\model-viewer.exe "%1"`；`DefaultIcon` 指向同一 exe。无 `Applications\ModelViewer.exe`、无 HKLM 同名键、无 `FriendlyTypeName`。

【验证】`tauri info` 正常解析配置；`cargo test` **48/48 通过**（tauri-build 会解析 tauri.conf.json，等于编译期校验）；JSON 解析确认 description 已无括号。

【用户决策 + 后续行动】用户选择**只改配置文件、等下次打包安装**，明确不手动改注册表 → 当前已安装版本的类型列**仍是旧长描述**，直到重新 `pnpm tauri build` 并安装才刷新。该改动**尚未提交**（同前几批留在工作区）。
- [2026-10-14 11:26] [工作记录] 修复"播放动画时间轴不动"：ViewerEngine 构造函数漏接 onAnimationTick（未提交） — model-viewer：修复"打开带动画的模型，播放时时间轴不动"——**尚未 git 提交**（与 tauri.conf.json 类型列描述精简是两件独立的事，建议拆两个提交）。

【根因】`ViewerEngine` 构造函数**漏接 `onAnimationTick` 回调**：`ModelCanvas.vue` 传了 `onAnimationTick: (state) => animation.applyState(state)`，`ViewerEngine` 在 `updateAnimation`/`emitAnimationState` 里以 `this.onAnimationTick?.(state)` 消费，但构造函数只赋值了 onFps/onContextLost/onRenderError，**唯独漏了 onAnimationTick** → 该字段永远是 undefined。
- 为什么静默：消费处用可选链 `?.()`，漏接不报错不抛异常，只是链路永远 undefined。
- 现象为何"只有播放时不动"：用户点击/拖动时时间轴能动，走的是另一条路 —— `emitAnimationState()` 的**返回值**经 `Viewer.vue` 的 `applyAnimationResult` 写入 store；进入播放态后只剩"每帧回写"这一条路，而它恰好是死的。
- 历史：该缺陷自 M4 提交 `29af9e7` 引入时即存在（当时其余三个回调都逐个赋值了），长期潜伏。

【改动（3 文件）】
- `src/core/three/ViewerEngine.js`：构造函数补 `this.onAnimationTick = options.onAnimationTick`（附注释说明漏接会静默、任何新增 onXxx 都必须在此登记）。
- 新增 `src/core/three/ViewerEngine.wiring.test.js`（4 例）：因 vitest 环境是 `node`（无 WebGL，无法实例化引擎），改用**源码扫描守卫** —— 断言「被消费的 onXxx」⊆「构造函数已接的 onXxx」+「ModelCanvas 传入的 onXxx」⊆「被消费的」+ 守卫非空转（断言 onAnimationTick 确实存在）。
- `docs/设计文档.md` §19.1 新增"回写链路修复（v1.11）"行，记录该缺陷与守卫测试。

【验证】反向验证（先复现）：临时撤掉修复 → 2 个测试变红，精确复现根因，随后已还原；定向测试 4/4 通过；全量 `pnpm test` **524/524（45 文件，此前 520）**；`scripts/diagnose-sfc.cjs` 15/15；`vite build` 成功（大 chunk 警告为既有、与本次无关）。

【待真机确认】打开带动画模型（GLB/FBX）→ 播放 → 时间轴滑杆与 `当前 / 总长` 应持续前进；暂停即停；拖动仍可定位。
- [2026-10-14 11:34] [工作记录] 已提交并推送：远端 b972be4（三提交：文件关联描述 / 动画时间轴修复 / 记忆同步） — model-viewer：动画时间轴修复 + 文件关联描述精简**已提交并推送**。**远端 origin/main = b972be4**（本地与远端一致、`0/0` 无 ahead/behind、工作区干净；`git ls-remote` 与 `git rev-parse HEAD` 双向比对哈希一致）。

【三个提交】
- `853d467` `chore(bundle):` 文件关联类型列描述精简为「三维模型」（2 文件：`src-tauri/tauri.conf.json` + `docs/设计文档.md` 的 L1124 安装包关联行）
- `84d89b3` `fix(animation):` 修复播放动画时时间轴不动 —— 引擎漏接 `onAnimationTick`（3 文件：`ViewerEngine.js` + 新增 `ViewerEngine.wiring.test.js` + `docs/设计文档.md` 的 L868 回写链路修复行）
- `b972be4` `chore(memory):` 同步项目记忆（1 文件，依仓库惯例受控文件单独提交，前例 `5cf1ad5`/`a099dee`）

【拆分要点：同一文件跨两个主题 → 按 hunk 拆】`docs/设计文档.md` 同时被两个主题修改（L1124 属文件关联、L868 属动画修复）。做法：先 `git checkout --` 把该文件整体还原到 HEAD，再按主题**逐行重新写入**并分别 `git add`，最后用 `git show` 与 `git diff --cached` 核对两个提交各只含自己那一行，确认无交叉重复。**结论：只有"文件级"交叉才需要放弃拆分；hunk 级交叉是可以拆干净的。**

【提交后复验】重跑全量 `pnpm test`：**524/524 通过（45 文件）**；提交 1 此前已验证 `tauri info` 正常解析 + `cargo test` 48/48。

【遗留（均非缺陷）】① 动画时间轴修复**待真机确认**：打开带动画 GLB/FBX → 播放 → 时间轴与「当前 / 总长」应持续前进、暂停即停、拖动仍可定位；② 文件关联描述**需下次打包安装才可见**（按用户选择未手动改注册表，当前已安装版本仍是旧长描述）；③ `productName` 改名副作用仍待下次装包时发生：安装目录变为 `%LOCALAPPDATA%\ModelViewer\`，旧的 `三维模型查看器` 目录残留、需手动卸载一次。
- [2026-12-04 17:07] [工作记录] threejs 灯光/环境/后处理实现分析与复用提示词 — 应要求分析了本项目 threejs 灯光/环境/后处理的实现并产出一份可移植提示词（已交付用户）。实现要点：① 灯光 = 三点平行光(key/fill/rim,球坐标方位/仰角/半径) + HemisphereLight，关灯用 intensity=0 而非 visible=false（避免 program cache key 的 numDirLights 变化触发全材质重编译）；阴影仅主光，shadowMap.autoUpdate=false + 脏标记按需重渲，fitShadowCamera 按包围球适配正交阴影相机。② 环境 = EnvironmentManager：程序化 128×64 三段色等距柱状 DataTexture → PMREM（gradient/room(RoomEnvironment,sigma 0.04)/none/imported/builtin），缓存键(source+三色+文件名)不变不重做 PMREM，异步竞态用"URL 仍是当前选择"保护，未就绪退化为渐变防黑屏。③ 后处理 = PostFx 可插拔通道接口 {id,label,order,defaultEnabled,heavy,defaultSettings,ranges,create,update,isIdentity,describe,dispose}，通道序 outline(10)→gtao(20)→bloom(30)→dof(40)→grade(80)→saturation(90)→OutputPass；双路径(composer/直渲)+HalfFloat samples=4 MSAA+恒等跳过；色调映射默认 neutral；低性能模式关 heavy 通道+降 MSAA+像素比 1。核心文件：src/core/three/{lighting,environment,postfx,postfx/*,stage,ViewerEngine}.js、src/constants/presets/lightingPresets.js、src/stores/lightingStore.js。
- [2026-12-04 17:10] [工作记录] threejs-reference 参考代码包已交付 — 应要求把 threejs 灯光/环境/后处理相关代码整理为可移植参考包：`E:\AI-Coding\model-viewer\threejs-reference\`（22 个源码文件按原目录结构复制 + PROMPT.md 复现提示词 + README.md 文件清单与移植注意）。清单：core/three/{lighting,environment,postfx,postfx/*,stage,perfMode,renderLoop,lightGizmos}.js、constants/{presets/lightingPresets,builtinEnvironments}.js、stores/{lightingStore,postfxStore}.js、三个测试文件。ViewerEngine.js 仅作接线参考（依赖未包含的模型加载等模块）；lightingStore/postfxStore 依赖原项目 platform/storage 与 utils/error-messages.js（未包含，移植时接自己的存储层）。
- [2026-12-09 15:26] [工作记录] model-viewer 全项目未完成项审计（四类清单 + 验证基线） — 【审计轮，未改任何代码】对 model-viewer 做"还有哪些没完成"的清点，结论按四类归档（均已用工具核实，非推断）：

【验证基线（本轮实跑，全绿）】`pnpm test` 524/524（45 文件）、`cargo test` 48/48、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功。注意：vitest/build 在受限沙箱下会因 esbuild 启动子进程报 `spawn EPERM`，需 danger-full-access 才能跑（本次会话策略已放宽）。

【一｜代码缺口：设计文档承诺但未落地（4 项）】
1. 超大文件事前确认：全项目 grep `warnFileSizeMB` **零匹配**，`useModelOpen.js` 打开前无体积确认（只有进度条与"取消"）。文档 §8 #5、§6 L376 均写了默认 200MB 要事前 `el-message-box` 确认。
2. 「授权该目录…」一步重试：`ModelInfoPanel.vue:45` 只把 missingResources 列成 `<li>`，**无重试按钮、无重授权逻辑**；`platform/index.js` 无对外重授权入口。文档 §8 #3、§10.2、§22 M5 行都承诺过。
3. `scan_supported_files`（拖入目录展开）：`src-tauri/src/` 无该命令；`platform/index.js:151` 拖放只处理文件路径。文档标 Phase 6 可选，至今未做也未正式放弃。
4. FBX/OBJ/PLY/3MF 无字节级进度：`formatLoaders.js` 各处直接 `loadAsync(url)` 未传 onProgress；只有 STL 与 glTF 接 `onFileProgress`（§20.2 第 3 条自认过）。
（§33.4 的 LoadingOverlay CSS 淡出、入场动画设置开关属"明确未做、已声明可单独一轮"，不算欠账。）

【二｜布局遗留（最该先补，与你早先定案一致）】实测三面板对照：
- LightingPanel：height:100% ✅ / overflow-y ✅ / max-height:calc(100vh-130px) ✅ / `> * {flex-shrink:0}` ✅
- ModelInfoPanel、DisplayPanel：**缺 max-height 兜底 + 缺 `> * {flex-shrink:0}`**。两者子项含 `el-alert`/`el-card`，已查 element-plus dist CSS 确认 `.el-alert{overflow:hidden}`、`.el-card{overflow:hidden}` → 同型静默裁切风险成立。

【三｜文档漂移 5 处】①§45.6 仍称 assets/hdr 未被跟踪、等用户确认加 .gitignore，实际 `.gitignore:33` 的 `assets/hdr/` 在**同一提交 b4bda58** 就加了（自相矛盾）；②§31.4 仍说适配视图 F / 层级树聚焦是瞬时，实际已改平滑（§42.2 才对）；③安装包路径过期 3 处（§29 L1195/L1216、§32 L1319）+ README:134，都写 `三维模型查看器_0.1.0_x64-setup.exe`（4.3/5.72 MiB），实际 `ModelViewer_0.1.0_x64-setup.exe` 16.26 MB；④README 功能清单漏阴影、GTAO/泛光/景深/描边/调色、低性能模式、性能快照、内置 8 张全景 HDR，L56 后处理仍停在"色调映射+曝光+饱和度"；⑤`public/favicon.svg` 模板遗留、仍被跟踪、全项目无引用。

【四｜只能真机做】§29.4 性能基准数字（10 万/40 万面 FPS + 性能快照文本）**仍完全空白**，且现多了阴影+GTAO 固定开销，§36.6/§37.6 的"开销多大"条目都挂在这一项；§45.5 内置全景能否真取到、§45.8 竞态修复后连切是否稳、84d89b3 动画时间轴修复，均待确认。

【工作区】未提交：`threejs-reference/`（24 文件，参考包，是否入库未定）+ `PROJECT_MEMORY.md` 修改；main 与 origin/main 一致（b972be4）。
- [2026-12-09 15:29] [工作记录] 模型信息页/显示页补齐防裁切保护 + 文档漂移全修 + README 功能清单补齐（未提交） — model-viewer 收尾轮（用户说"动手"，按审计清单的 A 组执行，未提交 git）。**这一步把记忆里挂了三轮的布局待办真正关掉了。**

【1｜补完两个面板的防裁切保护（核心产出）】
`ModelInfoPanel.vue` 与 `DisplayPanel.vue` 各加两件，与 `LightingPanel.vue` 对齐：
- `max-height: calc(100vh - 130px)`（与祖先无关的兜底；顶栏 52 + 状态栏 30 + 标签页头约 48）
- `> * { flex-shrink: 0 }`（子项不收缩，溢出只由面板这一个滚动容器负责）
- 并补上"双保险"注释，理由同光照页：不必依赖祖先高度链。
**风险条件已实证**：从 `node_modules/element-plus/dist/index.css` 查到 `.el-alert{overflow:hidden}`、`.el-card{overflow:hidden}`，所以子项被 flex 压缩时会静默裁切且滚不到（ModelInfoPanel 有 3 处 el-alert，DisplayPanel 有 1 处）。

【2｜文档漂移全部修正】
- §45.6 改为"已解决"（`.gitignore:33` 的 `assets/hdr/` 早在同一提交 b4bda58 就加了）；
- §31.4 改写为"已全部落地，见 §42"（适配视图 F 与层级树聚焦都已是平滑）；
- 安装包 4 处（§29.1、§29.4、§32.2、README「计划中」）→ `ModelViewer_0.1.0_x64-setup.exe` / 16.26 MB，并补一句体积上涨的两个原因（productName 改名 + 内置 22.2 MB HDR）；
- §32.1 favicon 条目改为"已删除"。
- **澄清一条容易继续传错的事实**：`productName` 只改**安装目录名与安装包文件名**，**不改 exe 名**——exe 由 Cargo 包名决定，仍是 `model-viewer.exe`（本项目未配 `mainBinaryName`）。

【3｜删掉 public/favicon.svg】index.html 与 src/ 零引用（模板遗留），已 `Remove-Item`，并同步清了 `dist/favicon.svg`；重新 build 后 `dist/` 只剩 `favicon.png`。

【4｜README 功能清单补齐】原来停在后处理只有色调映射+曝光+饱和度的年代。补：M1 加「阴影」「可插拔后处理通道（描边/GTAO/泛光/景深/调色/饱和度，恒等跳过）」「低性能模式」「性能快照」；M3 环境贴图来源由三种改五种（含内置 8 张全景与导入 .hdr/.exr）；界面节补"适配视图 F、层级树聚焦也已平滑"；M6 标题与「计划中」按第 7 项真实进度改写。

【5｜新增设计文档 §46】记录本轮：46.1 两面板 CSS 对照表 + 为什么必须补；46.2 文档修正 4 处；46.3 README 补齐；46.4 验证结果；46.5 仍需真机确认（矮窗口下两页能否滚到最后一行、拖滑块不撑横向滚动条）；46.6 **明确列出本轮没做的 5 项**（warnFileSizeMB、授权该目录重试、scan_supported_files、四格式字节级进度、§29.4 性能数字），避免以后被误认为已做。

【验证】`pnpm test` **524/524（45 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功；未跑 cargo test（零 Rust 改动）。

【未提交】改动 6 个文件（README / docs/设计文档.md / 两个面板 / 删除 favicon.svg / PROJECT_MEMORY.md）+ 仍 untracked 的 `threejs-reference/`。等用户指示是否提交。
- [2026-12-09 15:32] [工作记录] 已提交并推送：远端 101cb37（布局修复 / 文档回填 / 记忆同步 三提交） — model-viewer 收尾轮的改动**已提交并推送**。远端 **origin/main = 101cb37**，本地与远端哈希双向一致（`git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main` 都是 101cb373f66d94ebc27b9701c80890623e9c52ee），`git status -sb` 显示 `main...origin/main` 且无 ahead/behind，工作区仅剩 untracked 的 `threejs-reference/`。

【四个提交（按职责拆分）】
- `e1113d6` `fix(layout):` 模型信息页与显示页补齐防裁切保护（2 文件：ModelInfoPanel.vue + DisplayPanel.vue，32 行插入）
- `bded2d9` `docs:` 修正过期陈述、补齐 README 功能清单，并新增 §46（3 文件：README.md、docs/设计文档.md、delete public/favicon.svg，98 增 21 删）
- `101cb37` `chore(memory):` 同步项目记忆（1 文件，依仓库惯例受控文件单独提交，前例 b972be4 / 5cf1ad5）

【拆分理由】布局修复是**代码行为改动**，文档与 README 是**说明性回填**，记忆是受控文件；三者回滚面完全不同，故不合并成一个提交。删除 `public/favicon.svg` 归入 docs 提交（它与 §32.1 的文档修正同属"清理模板遗留"，且无代码引用）。

【提交手法】三条长中文提交信息均写成临时文件后 `git commit -F`（消息文件放 `.git/` 下避免污染工作区，提交完已删除）—— 这是既有教训"PowerShell 下 `git commit -m` 传含引号的长中文信息会被误解析成 pathspec"的延续做法。

【推送】会话策略已是 danger-full-access，`git push` 直接成功，**不需要也不应再请求升级**；预设 `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 避免交互卡住。

【提交后复验】`pnpm test` **524/524 通过（45 文件）**、`scripts/diagnose-sfc.cjs` 15/15 通过。未跑 cargo test（零 Rust 改动）。

【仍待办】`threejs-reference/`（24 个文件参考包）仍未被跟踪，是否入库未定；B 组 4 个功能缺口与 §29.4 性能基准数字均未动（详见设计文档 §46.6）；§46.5 的矮窗口滚动验收只能真机做。
- [2026-12-09 15:39] [工作记录] 超大文件事前确认落地（§47）：顺带修掉"取消打开大文件会把当前模型贴图弄花"的既有缺陷 — model-viewer 落地「超大文件事前确认」（设计文档 §47，提交 `5b86240` + 文档 `9807407` + 记忆 `cb661a1`，**已推送**，远端 origin/main = cb661a1）。

【做了什么】
- 新增纯函数 `src/core/fileSizeGuard.js`：`normalizeWarnFileSizeMB`（归一 1~4096 MB）、`resolveWarnFileSizeBytes`、`shouldConfirmLargeFile`（严格大于才确认）、`describeLargeFileConfirm`（生成文案）。
- 设置项 `perf.warnFileSizeMB`（默认 200 MB）+ 设置页「大文件提醒阈值」（名输入 1~4096，步进 50）。
- 接线：`useModelOpen` 在 `model.beginLoading` **之前**确认，确认框 `closeOnModal: false`。

【三条可复用的设计判据】
1. **"关闭保护"不该是一个选项**：0 / 负数 / NaN / 非数字一律归一回默认值，而不是解释成"关掉"。觉得阈值吵的正确解法是**调大**（上限 4096 MB 足够覆盖真实模型），不是关掉。测试专门锁住这条（"非法值不能变成永不提醒"）。
2. **确认时机放在状态变更之前**：在 `beginLoading` 前问，取消时代价最小、无需回滚；先进入 loading 再问就得回滚状态，容易留半截界面。
3. **边界取"严格大于"**：正好等于阈值不打扰用户；大小未知（0 / NaN）一律不确认 —— 探测失败的文件后面会被更明确的错误拒掉，不该用"未知大小"恐吓。

【顺带修掉一个既有缺陷（不是本功能引入，值得单独记）】
`openFromSources` 的换手顺序是：先 `currentHandle = handle`，再 `await openSource(first)`，最后**无条件** `previousHandle.dispose()`。Web 端当前模型正靠旧句柄持有的 blob URL 存活，于是只要 `openSource` 提前返回（**用户在大文件确认处取消**），旧句柄仍会被释放 → 表现为"取消打开大文件，结果当前模型贴图全花掉"。
**修法**：`openSource` 改为返回 `boolean`（true = 这次打开**确实开始了**），调用方据此决定是否换手；取消分支只释放**新**句柄、保留旧句柄。
**易写错的细节**：加载失败 / 被取消**仍返回 true**（那已是一次真实的打开尝试，该换的手必须继续换），只有"根本没开始"（引擎未就绪、用户取消确认）才返回 false。

【测试与反向验证】新增 `fileSizeGuard.test.js`（12 例）、`settingsStore.test.js`（9 例 —— 该 store 此前**完全没有测试**）、`useModelOpen.wiring.test.js`（7 例源码扫描守卫，沿用 `ViewerEngine.wiring.test.js` 那套"用源码扫描把静默失效变成可断言失败"的手法）。
**守卫做了反向验证**：临时把换手顺序改回旧写法 → 精确变红 2 例（`openFromSources 依据返回值决定是否换手`、`取消分支里只释放新句柄`），随后还原复绿。守卫断言的是**语句的相对顺序**与**分支归属**，不是返回值 —— 因为返回值测不出这条 bug。

【验证】`pnpm test` **552/552（48 文件，基线 524/45）**、`diagnose-sfc.cjs` 15/15、`pnpm build` 成功；未跑 cargo test（零 Rust 改动）。

【真机待验（§47.5）】超阈值弹框文案；**取消后当前模型与贴图不变**（§47.2 那个缺陷的验收点）；继续打开正常；阈值调到 4096 后不再弹、库内非法值回落 200。
- [2026-12-09 15:44] [工作记录] 缺失外部资源一步重试落地（§48）：零 Rust 改动、必须重载、结果三态 — model-viewer 落地「缺失外部资源一步重试」（设计文档 §48，提交 `b9b3a2a` 功能 + `aa071b5` 文档 + `40fc726` 记忆，**已推送**，远端 origin/main = 40fc726）。

【做了什么】
- 新增纯函数 `src/core/missingResources.js`：`RETRY_GRANT_MODE`、`canRetryMissingResources`（四个条件）、`describeRetryOutcome`（三态）、`describeGrantRefusal`（错误码 → 可操作建议）。
- `platform/index.js` 新增 `grantModelDirectory(filePath)`：复用现有 `allow_asset_paths([path], 'parent-recursive')`，把失败翻译成带 code 的结果。
- `useModelOpen.retryMissingResources()`：补授权 → `openModelAtPath` → `openFromSources`（完整重载）→ 按剩余缺失数给三态提示。
- `ModelInfoPanel`：缺失资源 alert 内加「授权所在目录并重试」按钮，**只发 `retry-missing` 事件**；Web 端不给按钮、改为提示"一次全选"。
- `Viewer.vue`：`retryingMissing` 状态 + 事件处理。

【五条可复用判据】
1. **"能力已有、缺的只是界面入口"时不要新增后端命令**：`allow_asset_paths(path,'parent-recursive')` 本身就是"授权父目录整棵树"。这次刻意零 Rust 改动。判断方法：先读后端已有命令的语义，确认"多授权一个目录"是否已覆盖，再决定要不要写新命令。
2. **重试时不要跟随用户的旧设置**：用户当初可能特意选了「仅文件本身」，而重试的目的**就是**把目录补上 —— 跟着 `settings.grantMode` 走等于什么都没做。把"重试专用口径"做成显式常量并单测锁定。
3. **补权限 ≠ 修好界面**：缺失清单是 loader **加载过程中**收集的，已上屏模型的材质早已按"缺贴图"降级。只有重走一遍加载才能恢复。**只补授权不重载，用户会以为按钮没用**（且没有任何报错）。
4. **"成功"要拆成两态**：授权成功但仍有缺失 → 说明资源不在该目录下，应给 warning 并提示检查引用路径；把它当 success 会让用户以为修好了、不再排查。三态 `success / warning / error` 比 bool 有用得多。
5. **拒绝原因必须可操作**：受保护目录 → "把模型连同贴图移到子目录"；达上限 → "到设置页撤销部分授权"；Web 端 → "一次全选模型与贴图"。只说"授权失败"等于把排查成本推回给用户。

【测试与反向验证】`missingResources.test.js` 15 例（含"RETRY_GRANT_MODE 不得跟随旧口径"、"授权成功但仍有缺失不能误报成功"、未知错误码回落）；`useModelOpen.wiring.test.js` 加 6 例源码扫描守卫，其中两条关键断言：
- 补授权失败时**不**继续重开（不能拿没权限的路径硬 load）；
- 必须 `await openFromSources(...)`（只补权限不重载 → 守卫变红）。
**反向验证**：临时改成"只补权限不重载" → 精确变红 1 例，还原复绿。

【一个写守卫测试的坑】断言"某调用出现在某调用之后"时，`CODE.search()` 找到的是**全文件首次出现**，而 `openFromSources` 在文件前部（`openPath` 等处）也用到过 —— 必须先 `slice` 出目标任务函数体再在里面 search，否则断言位置完全错乱（本次第一次跑就因此假失败）。

【验证】`pnpm test` **573/573（49 文件，基线 552/48）**、`diagnose-sfc.cjs` 15/15（Viewer 绑定 96→99）、`pnpm build` 成功；未跑 cargo test（零 Rust 改动，本项刻意未新增命令）。

【真机待验（§48.4）】授权模式=仅文件本身打开带 MTL/贴图的 OBJ 应出现按钮 → 点后贴图出现且提示"已全部加载"；贴图移到目录外再点应给 warning 而非 success；受保护目录应给"移到子目录"建议。
- [2026-12-09 15:50] [工作记录] model-viewer 代码侧收尾完成（远端 87b81cd）：审计缺口全部处置，只剩真机验收 — model-viewer 项目**代码侧收尾完成**（远端 `origin/main` = `87b81cd`）。本轮（2026-12-09）把审计出的全部缺口处置完毕。

【本轮 6 个提交（按职责拆分，均已推送）】
- `e1113d6` `fix(layout):` 模型信息页/显示页补齐防裁切保护（四面板对齐）
- `bded2d9` `docs:` 修正过期陈述、补齐 README、新增 §46，删 `public/favicon.svg`
- `5b86240` `feat(open):` 超大文件加载前确认（§47）
- `9807407` `docs:` §47 记录
- `b9b3a2a` `feat(open):` 缺失外部资源一步重试（§48）
- `aa071b5` `docs:` §48 记录
- `e8da50d` `docs:` 两项功能缺口正式标注"不做"
- 另有 3 个 `chore(memory):` 受控文件单独提交

【最终处置表（§46.6，这是权威结论）】
| 项 | 状态 |
|---|---|
| 超大文件事前确认 | ✅ §47 |
| 缺失资源一步重试 | ✅ §48 |
| 四格式字节级进度 | ❌ 决定不做 |
| `scan_supported_files` | ❌ 决定不做 |
| §29.4 性能基准数字 | ⏳ 留待真机 |
| 各节人工确认条目 | ⏳ 留待真机 |

【"决定不做"的写档手法（可复用）】用户说"不做"后，只在一个地方写"不做"是不够的 —— 旧文档里同一件事往往散落在架构图、接口示例、目录说明、边界表、里程碑表等多处（本次 `scan_supported_files` 就散在 §5.3 调用示例、§8 #9、§14.2、§4.3、§4.4 五处）。做法：① 用一次 `Select-String` 把关键词全部定位；② 每处就地补一句"决定不做 + 指向定案章节"；③ 在定案章节里写清**理由**与**"如果以后要捡起来的入手点"**。只删不写理由，下一轮会被重新提出来讨论。

【收尾时的文档口径】README 的「计划中（M6 剩余）」改成「收尾状态」并明说"代码侧已无待办，剩下的是只有人能做的两件事"；「已知限制」里新增"两项已决定不做的功能"并强调**它们不是 bug** —— 这一句能挡掉大量未来的重复提报。

【验证基线（最终）】`pnpm test` **573/573（49 个文件）**、`cargo test` **48/48**、`scripts/diagnose-sfc.cjs` **15/15**、`pnpm build` 成功。未提交任何代码改动（最后两个提交纯文档）。

【只剩真机】① §29.4 性能基准数字（素材 `benchmark-models/large-100352.stl` / `large-399618.stl`，流程见 §29.1，含「复制性能快照」）；② 装 `ModelViewer_0.1.0_x64-setup.exe`（16.26 MB）后验证 7 种扩展名双击打开与单实例转交；③ 各节 §46.5 / §47.5 / §48.4 / §45.5 的人工确认项。

【未决】`threejs-reference/`（24 文件参考包）仍 untracked，是否入库未定。
- [2026-12-09 16:05] [工作记录] 首份真机性能快照暴露快照工具三处缺陷（已修）：三角面=1、pass 名变乱码、缺阴影字段 — 用户的第一份真机性能快照（2026-12-09）**暴露了快照工具自身的三个缺陷**，数据不能当基准。已修（提交 `927eee4` + 文档 `4cd249b`，已推送，远端 6669861）。

【三个缺陷（都是"测量工具"，不是"被测性能"）】
1. **`三角面=1｜drawCall=1`（最严重）**：`renderer.info.autoReset` 默认 `true`，而 three 在每次 `renderer.render()` **开始时**就重置计数（`WebGLRenderer.js:1702`）。后处理一帧要调多次 render（RenderPass + 每个通道的 FullScreenQuad + OutputPass），于是 info 只剩**最后一个全屏 pass** 的数字 —— 一个全屏三角形正好 1 面 1 次 draw。**修法**：构造时 `info.autoReset = false`，`renderFrame()` 整帧开始处手动 `reset()`。three 官方文档明说有多个 render pass 时应自行管理重置。
2. **`生效 pass=Ml → e → jl`**：`describe()` 用 `pass.constructor.name`，生产构建压缩类名后变乱码；而 three 自带的 `RenderPass`/`ShaderPass`/`OutputPass` **本身不设 `name`**（查过 `Pass.js` 基类与各子类），连回退都没有。**修法**：`PostFx` 新增 `passLabels` Map，组装时补稳定名（内置补 `RenderPass`/`OutputPass`，通道用其自写的 `mv-postfx-*`）；`describe` 取 `pass.name || passLabels.get(pass) || constructor.name`。
3. **快照缺阴影字段**：`getPerfSnapshot()` 一直返回 `shadow: { enabled, autoUpdate, lightCasts, catcher }`，但 `formatPerfSnapshot()` **从未打印**。**修法**：新增 `describeShadow()`，一行给"开/每帧重算/主光投影/接收面"四项；`每帧重算` 应恒为"否"，变成"是"即回归。

【关键教训：用户给的第一份基准数据，先怀疑工具再怀疑性能】
看到 `三角面=1` 这种明显不合理的数字时，正确顺序是**先验证采集链路**，而不是拿它去分析性能。三个缺陷都属于"数据看起来正常、格式也没错、但语义完全错"的类型——如果不核对，会把一份全屏三角形的开销当成模型开销写进 §29.4 当基准，之后所有"优化前后对比"都建立在错数据上。

【产物级验证的做法（值得复用）】修复后不只看单测，还去 `dist` 里 `Get-Content -Raw` + `IndexOf` 抽取片段，确认 `mv-postfx-bloom` / `mv-postfx-saturation` / `mv-postfx-gtao` 这些**模板字符串在压缩后仍是字面量**。守卫类修复必须验产物，因为单测跑的是未压缩源码。

【既有测试的预期变化】`postfx.test.js` 里断言 `describe().passes` 名字的那条从 `['RenderPass','ShaderPass','OutputPass']` 改为 `['RenderPass','mv-postfx-saturation','OutputPass']`。这不是"为让测试变绿而改断言"，而是修复本身的语义变化——它证明了"不再依赖 constructor.name"。

【验证】`pnpm test` **577/577（49 文件）**、`diagnose-sfc.cjs` 15/15、`pnpm build` 成功；未跑 cargo test（零 Rust 改动）。

【给用户的重新采集步骤（§49.6）】重新构建 → 打开 `large-100352.stl` → `F` → `I` → 静置 5 s 复制快照 → `T` 转盘再复制 → 换 `large-399618.stl` 重复 → 四份贴回。
**判断新数据可信的两条硬指标**：① `三角面` 必须等于真实面数（100,352 / 399,618），**不是 1**；② `生效 pass` 必须是可读名字。这两条不满足就说明跑的还是旧前端（需 `Ctrl+F5` 或重新构建）。
- [2026-12-09 16:14] [工作记录] 性能基准已回填（1 万面 81 fps / 40 万面 74.7 fps）：FPS 字段被 vsync 钳在 75，判据须用累计帧差 — model-viewer 性能基准已采集并回填（§29.4.1，提交 `33ed779` + 记忆 `dce6653`，已推送，远端 **dce6653**）。**这是项目第一份有效的性能数据。**

【环境】Windows / RTX 4060（ANGLE D3D11）/ WebGL2 / 绘制缓冲 1797×1069 / dpr 1 / 像素比上限 2 / 低性能模式关 / 后处理开 / MSAA 4 / toneMapping neutral / 曝光 1 / 饱和度 1。

【数据（两种口径并列，这很重要）】
| 模型 | 模式 | 快照 FPS | 累计帧差实测 | drawCall | 三角面 |
|---|---|---|---|---|---|
| 100,352 面 | 静置 5s | 75 | —（无前一采样点） | 6 | 100,368 |
| 100,352 面 | 转盘 T | 75 | **81.0 fps**（648 帧 / 8.0s） | 6 | 100,368 |
| 399,618 面 | 静置 5s | 75 | **76.0 fps**（1292 帧 / 17.0s） | 6 | 399,634 |
| 399,618 面 | 转盘 T | 75 | **74.7 fps**（672 帧 / 9.0s） | 6 | 399,634 |

【关键结论 1｜`FPS` 字段被 vsync 钳住，不能当判据】
四次快照的 `FPS` **全是 75**，而用相邻快照的「累计帧差 ÷ 时间」算出的是 81.0 / 76.0 / 74.7。说明整帧渲染时间仍有余量，被显示器刷新率钉死。**以后比较"优化前后"必须看「累计帧差 ÷ 时间」、`drawCall`、`三角面`、`生效 pass`，不要看 `FPS` 字段**；只有当某版本掉到 vsync 以下（如 <60）时 `FPS` 才会反映差异。
→ 这是基准方法的根本限制，已写进 §29.4.2 第 1 条，避免后来人拿恒定的 75 做比较得出"优化没效果"的错误结论。

【关键结论 2｜`三角面` = 模型面数 + 16，恒定偏移】
两档都正好 +16（100,368 = 100,352+16；399,634 = 399,618+16），与模型无关。已核算：阴影接收面 `PlaneGeometry(1,1)` 贡献 2 面，其余来自地面网格/坐标轴等常驻辅助对象。**这不是统计错误**，跨版本比对应关注**增量**和 `drawCall`，不要纠结绝对值。也不要误以为叠加了 ghost 几何。

【关键结论 3｜与 §9 目标对照全部达标】
10 万面目标 ≥55 fps → 实测 **81**；100 万面目标 ≥30 fps → 40 万面实测 **74.7**，线性外推仍有富余。`drawCall=6`、`几何体=18`、`贴图=10` 与面数无关（模型只是一块几何），非常稳定，是理想的跨版本比对量。

【两项待核实（§29.4.3，下次采集顺带做）】
1. **GTAO 虽 `defaultEnabled: true`，却没出现在 `生效 pass` / `效果通道` 里**（当时 `效果通道=调色`，只有 grade）。可能是此前会话里关过并已持久化，也可能是恒等判定/接线问题。**未当场核实，不当 bug 也未当正常**，标记为待确认。确认方法：显示页确认「环境光遮蔽」开关为开后采集，`生效 pass` 应出现 `mv-postfx-gtao`。
2. **泛光/景深未开**，所以 §37.6 关心的"GTAO 默认开 + 泛光/景深"那笔固定开销**仍未测到**——当前数据是默认配置（只开调色）。

【验证】`pnpm test` 577/577（49 文件）、`diagnose-sfc.cjs` 15/15、`pnpm build` 成功；零代码改动（本轮纯文档回填 + 记忆）。

【同步更新】§36.6 第 1 条划掉并指向 §29.4.1；§37.6 第 3 条标注"部分完成，GTAO/泛光/景深开销未测到"；§44 的"仍是空白的一项"改为已回填；§46.6 第 5 行标 ✅；README「收尾状态」改成"只剩装包验收"，并写明 81 / 74.7 两个数值。
- [2026-12-09 16:25] [工作记录] GTAO 未生效的根因已证实：库内 gtao enabled=false（2026-11-26 手动关闭），非 bug — 用户问"GTAO 是否真的在跑如何判断"，查了持久化库得到**确定答案**（不是猜测）：

【根因：GTAO 被用户手动关过，状态被正确持久化】
`~/.model-viewer/app/app.db` 的 `viewer_settings['postfx.channels']`（**updated_at = 2026-11-26 03:46:37**）实测内容：
```
outline     enabled=true   {"edgeStrength":4,"edgeThickness":1.5,"edgeGlow":0}
gtao        enabled=false  {"radius":0.35,"intensity":1}     ← 关了
bloom       enabled=true   {"strength":0.3,"radius":1,"threshold":1}
dof         enabled=false
grade       enabled=true
saturation  enabled=true   {"saturation":1}
```
**结论：GTAO 没在跑是"用户设置被正确记住"的正常结果，不是 bug。** 首份快照 `效果通道=调色` 与库内 `gtao enabled=false` 完全吻合。此前 §29.4.3 里"可能是历史持久化关过"的推测，现已证实就是该原因。

【留下的一个未解释矛盾（不要当成已解决）】
库里 `bloom enabled=true` 且 `strength=0.3 > 0`（按 `isIdentity: !(strength > 0)` 不该被判恒等），但 12-09 首份快照的 `效果通道` 里**也没有泛光**。可能原因：库时间戳停在 11-26，而 12-09 那次会话若在 UI 里动过开关，内存与库会不同步（**库只在变更时写入**）。**未核实，属待确认项。**

【给用户的判断方法（两步，都用现成快照字段）】
1. **`生效 pass` 里有没有 `mv-postfx-gtao`** —— 这是实际执行的 pass 列表（`composer.passes` 中 `enabled !== false` 的项）；
2. **`效果通道` 里有没有「环境光遮蔽」** —— 语义层，只有 `enabled === true` **且** `identity === false` 才出现；GTAO 的恒等判据是 `intensity > 0`（`postfx/gtao.js:67`）。
判读表：①`生效 pass` 有 gtao + `效果通道` 有环境光遮蔽 → 真的在出效果；②`生效 pass` 有但 `效果通道` 无 → intensity=0 等于没效果（实际会被恒等判定连带关掉 pass，理论上不出现）；③两者都无 → 没跑（开关关了 / 低性能模式压制了 heavy 通道）。

【采集时的去歧义做法】打开 GTAO 与泛光后，**先动一下各自的滑杆**（如 0.35→0.36→0.35）触发一次持久化，确保内存状态与库一致，再采快照。这样 `效果通道` 里若出现两者，即可确定为"确实在跑"。
- [2026-12-09 16:30] [工作记录] §29.4 新增三节（GTAO 根因/通道判断三步法/去歧义采集），原安装包验收两节顺延为 29.4.6/29.4.7 — 用户确认要写进文档，已完成并推送（提交 `ff4ea62` 文档 + `12a06b3` 记忆，远端 **12a06b3**）。

【§29.4 结构调整（新增 3 节，原 2 节顺延）】
现在的小节编号：
- 29.4.1 性能基准数值（已采集）
- 29.4.2 三个已知限制
- **29.4.3 GTAO 为什么没生效（已查实）** ← 新增
- **29.4.4 怎么判断一个通道"真的在跑"（三步法 + 判读表）** ← 新增
- **29.4.5 补那组性能数字的采集步骤（去歧义）** ← 新增
- 29.4.6 安装包验收（原 29.4.4 顺延）
- 29.4.7 安装包复核方法（原 29.4.5 顺延）

【§29.4.2 第 3 条由推测改为结论】
原文："GTAO 未出现说明它当时被判为恒等或被用户关闭过。**这一点没有当场核实**" → 改为"原因**已查实**（见 §29.4.3）：不是统计错误，而是通道开关被持久化关掉了"，并把"GTAO 与描边"改为"GTAO 与泛光"（描边恒等另有原因，泛光才是本题）。

【§29.4.3 内容：查库定性的方法 + 实测表】
查库片段（可复用）：`node:sqlite` 只读打开 `~/.model-viewer/app/app.db`，读 `viewer_settings` 表 `key='postfx.channels'` 的 `value`（JSON 字符串需二次 parse）。实测 `updated_at 2026-11-26 03:46:37`：`gtao enabled=false`（其余 outline/grade/saturation 为 true，bloom true strength=0.3，dof false）。
结论措辞："它没跑是'设置生效'的正常结果，不是 bug。"

【§29.4.4 内容：三步判断法（这是本轮最有复用价值的部分）】
1. **查持久化库定性**：`enabled=false` 即"用户关了"，到此结束，不必读源码；
2. **看快照两个字段，都命中才算真在出效果**：
   - `生效 pass` ← `composer.passes` 中 `enabled !== false` → **实际执行**；
   - `效果通道` ← `describeChannels` 中 `enabled && !identity` → **实际出效果**；
   - 只看前者会把"强度为 0、白跑一趟"误判成生效；只看后者会漏掉 pass 在跑的情况；
3. **核对该通道的恒等判据**：GTAO 是 `!(intensity > 0)`（`postfx/gtao.js:67`），`intensity=0` 时即使开关为开也被跳过 —— **设计如此的省算力行为，不是缺陷**。
判读表：①两者都有 → 真出效果；②两者都无 → 没跑（开关关了或低性能模式压制 heavy 通道）；③`生效 pass` 有但 `效果通道` 无 → 理论上不出现，若出现说明 `syncChannel` 与 `describe` 判据不一致，是真缺陷。

【§29.4.5 内容：去歧义采集步骤】
打开「环境光遮蔽」「泛光」→ **先动一下各自滑杆**（0.35→0.36→0.35）触发持久化，避免"内存已开、库还是旧值"→ 按 §29.4.1 流程采集 → 采完先在快照上确认 `生效 pass` 有 `mv-postfx-gtao`、`效果通道` 有「环境光遮蔽、泛光」，**没出现就说明没测到，别把结果当成"开启这些效果的帧率"**。

【仍未核实的一项（勿当已解决）】库里 `bloom enabled=true strength=0.3>0`（按判据不该恒等）但 12-09 快照 `效果通道` 里也没有泛光。库只存"上次保存的状态"（时间戳停在 11-26），可能与当次会话不同步 —— 该矛盾**未核实**，已如实记为待确认。

【验证】`pnpm test` 577/577（49 文件）、`diagnose-sfc.cjs` 15/15；纯文档改动，零代码改动。
- [2026-12-09 16:32] [工作记录] 逐条核对后：真正待确认只剩 5 项真机验收 + 1 项未核实矛盾，约 15 条"仍需人工确认"实为已覆盖缺标注 — 用户问"还有哪些需要确认的"，我逐条核对了设计文档里全部 `仍需人工确认|待确认|未核实|仍无数据` 表述 + 记忆里的真机确认记录，把结果归为三类（**这是核对结论，未改任何文件**）。

【A｜真机待验，实际只有 5 项】
A1 本轮新写、尚未在真机跑过的功能（最该先验，因为都动了资源生命周期）：
- **大文件确认**（§47.5）：超阈值弹框；**取消后当前模型与贴图不变**（这是 §47.2 那个既有缺陷的验收点）；继续打开正常；阈值调到 4096 后不再弹。
- **一步重试**（§48.4）：用「仅文件本身」模式打开带 MTL 的 OBJ → 应出现按钮 → 点后贴图出现；贴图在目录外时给 warning 而非 success；受保护目录给"移到子目录"建议。
- **矮窗口滚动**（§46.5）：800×600 或更小下信息页/显示页能否滚到最后一行。
A2 通道开销数字：GTAO + 泛光同时开启的帧率。根因已查实（`gtao enabled=false`）；按 §29.4.5 采集——**先拖滑杆触发持久化**再采，并确认 `生效 pass` 出现 `mv-postfx-gtao`。
A3 §45.5 里**永远没有确认记录**的三条：8 张全景图的**观感**、侧栏五个来源按钮的**换行排版**（340px）、保存为光照主题后重启**内置选择能否恢复**。（第 1 条"能否取到 /hdr/*.hdr"已于 2026-10-14 通过——"切内置背景整幅变化"。）

【B｜未核实的文档矛盾，只有 1 项】
状态库 `bloom enabled=true strength=0.3`（按 `isIdentity: !(strength>0)` 不该被跳过）但 12-09 快照 `效果通道` 里也没有泛光。库只记录"上次保存的状态"（时间戳停在 11-26，可能与当次会话不同步）——**该解释自洽但未验证，仍记为待确认**。可在采集 A2 时顺带解决。

【C｜只是"已覆盖、缺标注"的说明性条目，不是缺陷】
文档里另有约 15 条 `仍需人工确认`，实际都已通过：
- §44 的"清单整体通过"覆盖 §31 视图平滑、§33 入场动画、§34 光源可视化、§38 悬浮层、§39 设置返回不丢模型、§40 描边、§41 图标、§42 聚焦、§43 可见性图标；
- §23/24/25/26/27/28/35 属 M6 早期条目，日常使用已覆盖（如 18 次 FBX 关联启动、含中文路径均正常）；
- §36.6 第 2~4 条属体感类（视觉等价性、拖边框不卡、开关灯不卡），长期使用无问题上报。
**结论：这些建议一次性标注为"实际使用中已覆盖"，不必专门验。**

【给用户建议的优先顺序】① A1 的大文件确认 + 一步重试（新写且动了资源生命周期，最可能藏问题）；② A2（可顺带解决 B）；③ A1 矮窗口 + A3（低优先）。

【未做的部分】我没有动文档去标注 C 类，只是提问"要不要先扫一遍 C 类把它们标注掉"。**该动作待用户决定。**
- [2026-12-09 16:41] [工作记录] "先提交并推送"实际只推了 1 个提交（afaeb24）：其余 3 个提交此前已在远端，已如实告知 — 用户要求"先提交并推送"，实际执行结果：**只提交并推送了 1 个提交**，因为其余内容早已在远端。

【执行前的核对结论（这是本轮最值得记的事实）】
`git status --porcelain -uno` 显示工作区**只有 `PROJECT_MEMORY.md` 一处改动**（+53 −21）。此前那三个提交已经推送过了：
- `f0c1dbf` docs: 逐条核查并标注全部「仍需人工确认」条目
- `f79b067` docs: 状态库显示 GTAO 现已开启（08:28:59）
- `400c670` chore(memory): 10 条待确认的分档核查结论
所以"先提交并推送"**没有产生三个提交，只产生了一个**。如实告知用户，不制造"我推了三笔"的错觉。

【实际提交】
`afaeb24` `chore(memory):` 同步项目记忆（待确认条目分档核查的纪律）—— `PROJECT_MEMORY.md`，+53 −21。
按仓库惯例，受控记忆文件**单独提交**（前例 `400c670`、`b972be4`、`5cf1ad5`）。

【推送与核对】
`400c670..afaeb24  main -> main`；`git rev-parse HEAD` 与 `git ls-remote origin refs/heads/main` 双向都是 **`afaeb2494aac88d173a6ec9619508c37b33c033e`**；`git status -sb` 为 `main...origin/main`，无 ahead/behind；工作区干净（仅 `threejs-reference/` 保持 untracked，是否入库仍待用户决定）。

【提交后复验】`pnpm test` **577/577（49 文件）**、`scripts/diagnose-sfc.cjs` **15/15**。

【环境】会话策略已是 danger-full-access，`git push` 直接成功、**不需要也不应请求 sandbox 升级**；预设 `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 避免 SSH 交互卡住。长中文提交信息走 `git commit -F <文件>`（消息文件放 `.git/` 下、提交后已删除），避开 PowerShell 下 `-m` 的引号解析坑。
- [2026-12-09 16:48] [工作记录] 版本提升到 1.0.0（远端 3374224）：三处同步 + 界面版本改为 vite 构建期注入，但未重新打包 — model-viewer **版本提升到 1.0.0**（提交 `20cbe5e` 功能 + `86e6cbb` 文档 + `3374224` 记忆，已推送，远端 **3374224**）。

【三处版本号，职责各不相同（改时三处都要动）】
| 位置 | 决定什么 |
|---|---|
| `package.json` | 前端事实源；也是界面版本号的来源 |
| `src-tauri/tauri.conf.json` | **安装包文件名** + 「设置→应用」里显示的版本 |
| `src-tauri/Cargo.toml` | 可执行文件内嵌版本；改后 `Cargo.lock` 的 `model-viewer` 条目会自动跟着变（属正常，无其它依赖漂移） |

【顺带修掉一处硬编码（本轮最有价值的改动）】
`Settings.vue` 的「关于 → 应用版本」原来**写死 `0.1.0`**，升版本时最容易漏。已改为**构建期注入**：
```js
// vite.config.js
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
export default defineConfig({ define: { __APP_VERSION__: JSON.stringify(appVersion) } })
// Settings.vue
const appVersion = __APP_VERSION__
```
**为什么不用 Tauri 的 `getVersion()`**：① 它是异步的，桌面端为一个显示字符串引入 loading 态不值；② Web 预览下没有 Tauri API，还得再写降级分支。构建期注入对两端一视同仁，且**版本号从此只有 `package.json` 一处需要改**。
**验证注入确实生效**：`pnpm build` 后实测 `dist/assets/Settings-*.js` 中含 `1.0.0`（不只是改了源码）。

【1.0.0 的判定依据（可复核，非拍脑袋）】M0~M6 七项里程碑全部完成、装包验收四项通过、性能达标（10 万面 81 fps / 40 万面 74.7 fps）、10 条「仍需人工确认」已分档且无阻塞缺陷。

【⚠️ 明确未做：没有重新打包】本轮只改版本号与注入方式，**未执行 `pnpm tauri build`**。因此 `src-tauri/target/release/bundle/nsis/` 下现存的仍是 **`ModelViewer_0.1.0_x64-setup.exe`**（16.26 MB，2026-10-14 产出）。要拿到 1.0.0 的包必须重跑打包，预期产出 `ModelViewer_1.0.0_x64-setup.exe`。已装的是 0.1.0，与 1.0.0 属不同版本，覆盖安装或先卸载均可。

【文档处理原则】文档/README 里原有的 `0.1.0` **不回改** —— 那是当时的事实（那时产出的确实是 0.1.0 的包）。只在能体现"当前版本"的位置补充（README 新增「版本（v1.0.0）」小节、设计文档新增 §50）。

【验证】`pnpm test` **577/577（49 文件）**、`cargo test` **48/48**、`cargo check` 通过（30.4s，印证 Cargo.toml 的 1.0.0 合法）、`diagnose-sfc.cjs` 15/15（Settings 绑定 28→29）、`pnpm build` 成功且产物含 `1.0.0`。

【环境】`cargo check` / `cargo test` / `pnpm build` 在 danger-full-access 下正常；`git push` 直接成功，无需升级。工作区干净，`threejs-reference/` 仍 untracked 未处理。

## 经验教训 Lessons Learned

- [2026-09-16 14:27] [经验教训] Tauri2 asset 协议与图形栈：源码级事实与开发机环境坑 — Tauri asset 协议实测/源码结论（crates/tauri/src/protocol/asset.rs，dev 分支）：1) 响应带 `Access-Control-Allow-Origin: <window_origin>`，故 dev（http://localhost:5173）与生产（http://tauri.localhost）跨源 fetch 均不被 CORS 拦；2) 支持 Range（单/多段 206，单段上限 1000KB）；3) 越权 403 / 不存在 404；4) scope 可在运行时扩展：`app.asset_protocol_scope().allow_file/allow_directory(path, recursive)`（官方 persisted-scope 插件即此法），但必须开启 Cargo feature `protocol-asset`；5) convertFileSrc 需 CSP 白名单 `asset:` 与 `http://asset.localhost`（csp=null 时不用管）。拖放：Tauri2 默认 dragDropEnabled=true 吞掉 HTML5 拖放，须用 getCurrentWebview().onDragDropEvent()（@tauri-apps/api/webview.d.ts 的 DragDropEvent：enter/over/drop/leave，drop 带 paths）。开发机（DSH 沙箱）环境坑：rustc/cargo 在 D:\Environment\Scoop\persist\rustup\.cargo\bin 且 CARGO_HOME/RUSTUP_HOME 未设 → 直接跑 rustup 会尝试写 ~/.rustup 被拒（os error 5），构建前须显式设置这两个变量指向 scoop persist 目录；MSVC 是 VS2026 Community（D:\Program Files\...\18\Community，vswhere -requires VC.Tools.x86.x64 可验）；WebView2 153.0.4234.32；read-only 沙箱下 pwsh 为 ConstrainedLanguage 模式，某些 Cmdlet/类型构造会报 "Cannot create type"。
- [2026-09-16 14:48] [经验教训] 沙箱命名管道限制让 vite/vitest/cargo 全部 EPERM；pnpm allowBuilds 与 Tauri 参数 camelCase 的正确姿势 — 本机 DSH 沙箱与 Tauri/Vite 开发链的硬约束（本轮实测，务必先读再动手）：

1) 受限沙箱（read-only 或 workspace-write）下，任何“以管道方式启动子进程”的工具都不可用，报 `spawn EPERM`（命名管道限制）。已实测受影响：esbuild（vite/vitest 加载配置时）、vite 8 的 windowsSafeRealPathSync（内部 exec("net use")）、cargo（rustc/link.exe）、pnpm 的 postinstall。唯一出路是本次命令用 danger-full-access 升级（workspace-write 不够，两种受限模式都有该限制）。用户在自己终端跑 pnpm tauri dev / pnpm build 完全不受影响——排查时不要把沙箱限制误判为项目问题。

2) esbuild 的 postinstall（node install.js 自检）在该沙箱必然失败且会让 pnpm install 退出码为 1；平台二进制实际由可选依赖 @esbuild/win32-x64 提供（node_modules/.pnpm/@esbuild+win32-x64@*/node_modules/@esbuild/win32-x64/esbuild.exe），因此正确做法是在 pnpm-workspace.yaml 写 allowBuilds: esbuild: false（pnpm 11 的配置已从 package.json 的 "pnpm" 字段迁移到这里，旧字段只报 warning 不生效）。pnpm 11 在 CI 环境默认 frozen-lockfile，改过 package.json 后必须加 --no-frozen-lockfile。

3) 已从源码核实（tauri-macros-2.6.3/src/command/wrapper.rs:51,506）：Tauri 命令参数的默认命名转换是 camelCase（ArgumentCase::Camel，key.to_lower_camel_case()），即 Rust 参数 `grant_mode` 对应前端 `invoke('cmd', { grantMode })`；要改用方括号写 `#[tauri::command(rename_all = "snake_case")]`。

4) 开发机 rustc/cargo 在 D:\Environment\Scoop\persist\rustup\.cargo\bin，但 RUSTUP_HOME/CARGO_HOME 默认未设置 → 直接跑 rustup/cargo 会尝试写 C:\Users\<user>\.rustup 并被拒（os error 5）。构建前显式设置 $env:CARGO_HOME / $env:RUSTUP_HOME 指向 D:\Environment\Scoop\persist\rustup\{.cargo,.rustup}。

5) 本机沙箱下 pwsh 的 write 工具偶发报 “file changed since it was read”（内容其实未变），重新 read 一次再写即可。
- [2026-09-16 15:23] [经验教训] Web+Tauri 双端踩坑：blob 相对引用、绝对解码器路径、双 base 构建、拖放互斥、共享测试向量 — 三维查看器同时支持 Web 与 Tauri 桌面时的实操坑（本轮实测）：

1) **同一规则两份实现必须共享测试向量**：Rust 有 sniff_format，Web 端拿不到 Rust 只能 JS 再写一遍。把用例抽成 JSON（hex 头 + fileLen + 期望值），Rust 用 include_str! + serde_json、JS 用 vitest 读同一文件，任一侧漂移两端同时红。这套机制本轮立刻抓出了向量自身的错误（二进制 STL 头 85 字节 vs 84 字节），比人眼可靠。

2) **blob URL 无法解析相对引用**：Web 端一次选择的多个文件之间没有目录结构，.gltf 的 .bin / .mtl 的贴图路径取不到 → 必须建 assetMap（文件名与 basename 双键）并用 LoadingManager.setURLModifier 重写；桌面端不需要（整目录已授权，asset 协议自然解析相对路径）。

3) **解码器目录必须是绝对 URL**：DRACOLoader/KTX2Loader 在 blob URL 的 worker 里 importScripts/fetch，相对路径以 worker 自身为基准必然失败。用 new URL('draco/', document.baseURI).href 推导，可同时适配 tauri.localhost、根路径与子目录部署。

4) **构建 base 要分两套**：Tauri 用默认 base '/'；Web 静态托管（尤其子目录）用 vite build --base=./。路由用 hash 模式，静态托管无需 history fallback，桌面自定义协议也能直接刷新。

5) **Tauri 与 HTML5 拖放互斥**：Tauri 默认 dragDropEnabled=true 会在系统层拦截，HTML5 drop 根本不触发；因此 Web 端才注册 dragover/drop，桌面端用 onDragDropEvent 拿绝对路径——两端各注册一个，不要试图统一。

6) **Web 端 input[type=file] 必须监听 cancel 事件**：用户取消选择时 change 不触发，只监听 change 会让 Promise 永远挂着（并泄漏 DOM 节点）。

7) **两个后端都用动态 import**：platform/index.js 里 await import('./tauri.js') 与 import('./web.js')，否则 Web 包会把 @tauri-apps/* 与 plugin-sql 打进首屏。
- [2026-09-16 15:35] [经验教训] 首次 git 提交与资源清理：先数暂存文件数、.gitattributes 治 autocrlf、迁移 sqlite3 离线自验、git grep 引用判定要排除记忆笔记 — git 首次提交与资源清理的实操教训（本轮实测）：

1) **首次 `git add -A` 前必须先数文件数**：`git diff --cached --name-only | Measure-Object`。本轮 pnpm 11 在项目根自建了 `.pnpm-store`（内容寻址包缓存，无项目级 .npmrc、`pnpm config get store-dir` 为 undefined，却落在仓库内），一次就裹进 12115 个文件；靠"待提交文件数"这一步才发现（正常的 M0 规模应为 ~90）。发现后处理：`git reset` → .gitignore 加 `.pnpm-store` → 重新 add。同理需要忽略的还有 `src-tauri/gen/schemas`（tauri-build 生成的 ACL/能力 schema）。

2) **Windows 上 autocrlf 会产生海量 LF→CRLF 警告**，把真正的输出淹没。加一个 `.gitattributes`（`* text=auto` + `*.png/*.ico/*.icns/*.wasm/*.ttf` 等 binary）即可明确二进制不做转换、文本交还给 git 策略，比反复读警告省事。

3) 迁移 SQL 的离线自验很划算：直接用 sqlite3 CLI 把 migrations/*.sql 依次灌进一个放在 target/（已忽略）下的 scratch 库，再断言 sqlite_master 里的表集合与残留表计数。不需要启动 GUI 就能证明 append-only 迁移链在全新库上可执行。

4) **用 `git grep` 做“资源是否被引用”的判定时，必须收敛扫描面**：dsh-memoir 会把文件名写进 PROJECT_MEMORY.md（记忆笔记正文里提到 `dclaw.png`/`icons.svg`），导致 `git grep -E "dclaw|icons\.svg"` 命中自己的笔记而被误判为“仍被引用”。正确做法是限定引用载体类型并排除记忆文件：`git grep -n -I -E "<pattern>" -- "*.html" "*.vue" "*.js" "*.ts" "*.json" "*.css" "*.md" ":!PROJECT_MEMORY.md"`。另注意 PROJECT_MEMORY.md 由 memoir 自动改写，会周期性显示为已修改（M），属正常现象。
- [2026-09-16 17:17] [经验教训] 抽模块+单测立刻暴露被调用点掩盖的 NaN 缺陷；断言提示文案要选唯一子串 — 两点与「把算法抽成纯模块 + 单测」直接相关的经验（model-viewer M1 实测）：

1) **抽取算法模块会立刻暴露调用点替你掩盖的缺陷**：computeViewDistance 里 `(fovDeg * Math.PI) / 180`，当 fovDeg 为 undefined/NaN 时整条链路算出 NaN 相机坐标（表现为模型"消失"）。M0 里调用点永远传 camera.fov，所以线上看不出问题；把它抽成可复用模块后第一次跑单测就红了。结论：涉及相机/几何的公式函数，一律在函数内部校验参数合法区间并给兜底值（本例 0<fov<180，否则回退 50°），别把校验责任推给调用方。

2) **断言子串要选"只可能由该逻辑产生"的文案**：验证「有 UV 时不报警」时写了 `expect(warnings.some(w => w.includes('UV'))).toBe(false)`，结果被另一条完全无关的提示「当前环境无法创建 Canvas 纹理，UV 棋盘格不可用」命中而假失败。教训：断言提示文案时用最能标识该分支的完整短语（如「没有 UV 坐标」），否则任何包含同一关键词的其他提示都会污染断言——包括环境相关的降级提示（Node 无 DOM/Canvas 就属于这一类）。
- [2026-09-16 17:39] [经验教训] rAF 循环致死双重陷阱：绑定顺序 + 僵尸句柄（现象仅"画布全黑"）；用独有产物判断用户跑的是哪个形态 — 「requestAnimationFrame 循环」的两个经典致死陷阱（model-viewer M1 实测，用户报"不显示模型"，控制台仅一行 `Cannot read properties of undefined (reading 'tick')`）：

1) **绑定顺序**：构造函数里 `this.tick = this.tick.bind(this)` 放在末尾，而构造函数中途的 `handleResize() → noteActivity() → start()` 已经把**未绑定**的 tick 交给 rAF（`requestAnimationFrame(this.tick)` 读的是原型方法、没有 this）。回调执行时 this 为 undefined 直接抛错。M0 之所以没事：那时 handleResize 末尾没有 noteActivity（空闲停渲染是 M1 才加的）。

2) **僵尸句柄（更隐蔽、后果更严重）**：旧实现是"先排下一帧再干活"（`tick(){ this.frameHandle = requestAnimationFrame(this.tick); ... }`），异常发生在第一行 → frameHandle 从未被更新，却停在一个已失效的非 null 值上；而 `start()` 用 `if (this.frameHandle !== null) return` 做幂等 → **此后所有 start() 全部直接返回，循环永久死亡**。界面表现是"有界面、模型区域全黑"，而模型其实已加载成功（状态栏有三角面数），极难从现象反推原因。

**结构化修法**（已落地 src/core/three/renderLoop.js + 5 个单测）：调度器只持有闭包（`onFrame: () => this.onFrame()`，不依赖 this 绑定时机），并且**先清空句柄再执行回调**——这样回调无论怎么抛错都不会留下 running 的假象；每帧由 onFrame 的返回值决定是否继续排帧（空闲就不排，rAF 自然归零）。单测专门锁住"回调抛错后 loop.running === false 且可重新 start"。

经验：任何"自己排下一帧"的循环，都要(a)不依赖 this 绑定、(b)保证异常路径下句柄状态一致、(c)用可注入的 requestFrame/cancelFrame 把调度器抽出来单测——这类 bug 在浏览器里只以"画面不动"的形式出现，没有测试就只能靠用户报障。

附带两条排障经验：① 判断用户实际跑的是哪个形态，最快的方法是看该形态独有的产物——Tauri 的 `~/.model-viewer/app/app.log` 与数据目录不存在，就直接证明"桌面版从未启动"，问题必然在 Web 路径；② 我在用户开着 dev server 时改文件，HMR 会先应用模板再应用脚本，导致控制台出现"属性未定义"的**中间态假警告**（本次 `onRenderError` 那条即属此类），让用户复测前先强刷页面可排除这类噪声。
- [2026-09-16 18:11] [经验教训] 开关"意图"要与几何重建态分离；用可在 Node 跑的单测把 UI→store→场景 链路切开定位 — 「开关状态」与「几何重建」必须分离（model-viewer M1 实测，用户报"辅助显示点击开关不起作用"）：

【两个同源缺陷】Stage.fitToBox 在模型包围盒变化时会重建网格/坐标轴几何，但重建逻辑只看"对象当前是否可见"，没有遵循用户的开关意图，于是出现两种怪现象：
1. 网格开着时加载模型 → 几何被 dispose 并置 null 却没按意图补建 → **网格消失**，此时再点开关完全看不出变化（用户判定"开关坏了"）；
2. 坐标轴关掉后加载模型 → 重建时无视意图直接把它建回来 → **关不掉的复活**。这来自用隐式可见性记录状态（`if (this.axesVisible) this.ensureAxes()` 里的 axesVisible 只在创建时被赋值，关掉时不变）。

【修法】把两类状态拆开：**意图**（wantGrid/wantAxes，只由 UI 决定）与**几何尺寸**（gridSize/groundY，只由模型包围盒决定）；尺寸变化只允许"重建几何"，重建后统一走 syncHelpers() 按意图恢复可见性。ensureGrid/ensureAxes 只负责按尺寸创建，不再兼任状态记录。

【关键排障手法（值得复用）】不要靠读代码猜，而是**写一个能在 Node 里跑的测试把链路切开**：
- three 的 Scene/GridHelper/AxesHelper/Box3 在 Node 下可直接构造（不需要 WebGL），所以 Stage 的辅助显示逻辑完全可单测 → 这两处缺陷是第一次运行 stage.test.js 就红的（`expected null to be truthy`）；
- UI→引擎的接线也能测：`setActivePinia(createPinia())` + `computed(() => store.toEngineSettings)` + `watch` + `nextTick()`，即可在无 DOM 环境下验证"改设置 → 快照变化 → watch 被触发"（store.update 传 {persist:false} 绕过存储后端）。
这样一次运行就把"是 Vue 响应式断了，还是 three 场景逻辑断了"这个二分问题直接定位，不用再向用户追问。

【附带修复】无 Canvas 环境生成渐变纹理失败时 scene.background 会变成 null（看起来像没设置背景），现回退为纯色。
- [2026-09-17 08:12] [经验教训] 同文件并发 edit 会留下"源码已对但 dev server 缓存仍旧"的中间态；用编译器级静态检查区分源码缺陷与服务端缓存 — 同文件并发 edit 的**后果比想象中更黏**（model-viewer 实测两次踩到）：

1) 第一次（M2 期间）：并发写入产生"有用法、无 import"的中间态，被运行中的 dev server 经 HMR 推到浏览器 → 用户报 `markRaw is not defined`。
2) 第二次（M4 期间，我自己违反了刚定的规约）：同一条消息里对 `Viewer.vue` 发了两个 edit（onMounted 与动画处理函数），**两个 edit 都回报成功、源码最终也正确**，但用户刷新页面后仍报 `Property "onPlayAnimation" was accessed during render but is not defined on instance`——因为 **Vite dev server 的模块转换缓存里留着一份过期结果，普通 F5 只会重复拿到它**。

处置与验证顺序（可复用）：
- 先用 Vue 官方编译器**证明源码是否正确**，而不是继续读代码猜：`compileScript` 取绑定集合 + `compileTemplate` 取产物，检查 `_ctx.<name>` 与绑定集合的交集。命中即"脚本里有顶层声明、模板却按实例属性访问"（真实缺陷）；不命中则说明源码没问题，问题在服务端缓存。
- 已固化为工具 `scripts/diagnose-sfc.cjs`（可传文件参数，默认扫 src 下全部 .vue；自动在 node_modules/.pnpm 里定位 @vue/compiler-sfc）。全量 14 个组件通过。
- 结论与用户侧动作：**重启 dev server**（必要时 touch 一下该文件触发重新转换）。仅靠强刷不一定有效，因为过期的是"服务端的转换缓存"而不是浏览器缓存。

**硬规约（第二次教训后升级）**：任何情况下都不得在同一条消息里对同一个文件发多个 edit —— 并发写入不仅可能丢改动，还可能让 dev server 留下一份"源码已对、服务端仍错"的缓存，排查成本远高于多花一轮消息。
- [2026-09-17 08:35] [经验教训] CSS 视觉异常三家族：高度链断裂、flex 子项被压缩、EP 自带外边距与 flex gap 叠加（含各自判断法与修法） — CSS 布局「视觉异常」的三个家族（model-viewer 实测；现象都像"界面不对"，但机制与修法各不相同）：

【A. 百分比高度链断裂 → overflow 根本不触发】
根因：`.el-tabs__content` 给了 `flex:1; min-height:0` 但**漏了给 `.el-tab-pane` 确定高度**，面板里的 `height:100%` 相对于 auto 高度的中间容器**静默退化为 auto**（不报错、不警告），面板自身的 `overflow-y:auto` 永不触发，超出内容被祖先 `overflow:hidden` 裁掉且滚不到。
三层修法一起才稳：1) `.el-tab-pane{height:100%}` 补齐链；2) `.el-tabs__content{overflow-y:auto}` 兜底；3) 面板自身再写与祖先无关的确定高度 `max-height: calc(100vh - 130px)`（顶栏52+状态栏30+标签页头约48）。
判断法：沿 DOM 往上问"这个 overflow:auto 的元素有没有确定高度？高度来自 `height:100%` 还是 flex？"

【B. flex 子项被压缩 + overflow:hidden → 内容被裁】
根因：固定高度 flex 列容器里，子项的自动最小高度（`min-height:auto`）**只在 `overflow:visible` 时生效**，而 `el-card`/`el-alert` 自带 `overflow:hidden` → 子项可被压缩到低于内容高度，被挤掉的部分既看不到也滚不到。**关键鉴别点：这种情况滚动条其实在工作**（与 A 相反）。
修法：容器上写 `.panel > * { flex-shrink: 0 }`，约定"子项永远保持自然高度，溢出只由这一个滚动容器负责"。

【C. Element Plus 组件自带外边距与自定义 flex gap 叠加 → 间距异常（本次新增）】
根因：EP 对相邻按钮自带 `.el-button + .el-button { margin-left: 12px }`；若父容器同时用了 flex `gap`（本例 10px），两者**叠加成 22px**，于是"播放与停止按钮之间"比同一条里其它元素宽出一截。修法：在容器内 `:deep(.el-button + .el-button) { margin-left: 0 }`，让间距只由 gap 一处负责。
**通用提醒**：给 EP 组件的容器设 `gap` 时，先确认该组件自身有没有相邻兄弟的选择器规则（button/checkbox/radio/tag 一类常有），否则会出现"只有某两个元素间距不对"的诡异现象——所以**任何间距都只允许有一个来源**。

【流程教训】这三类都是**纯视觉**问题：构建不报错、单元测试也覆盖不到。缓解：改动中间层布局容器（tabs/collapse/card/scrollbar）或给 EP 组件容器加 gap 时逐一自查上面对应的判断法；M6 可考虑引入截图级冒烟检查（Playwright）。
- [2026-09-17 09:31] [经验教训] 空闲停渲染下"面板命令必须自己唤醒循环"：否则状态已改但无帧渲染，表现为"点了没反应" — 「按需/空闲停渲染」架构下的通用陷阱（model-viewer 实测，用户报"动画片段切换后无法再次播放"）：

【现象与根因】动画控制器单测全绿（切换片段后能再次播放、旧片段不参与混合），但用户点播放毫无反应。真因与动画逻辑无关：**引擎的 activity 监听只挂在 canvas 上**（pointerdown/pointermove/wheel/keydown…），而侧栏面板里的点击根本不经过 canvas。渲染循环一旦因空闲停掉，从面板发出的命令只改了状态、**没有任何一帧被渲染**，于是"状态对了但画面不动"。之所以总是出现在"切换片段之后"：切换片段本身就是侧栏点击，之后循环进入空闲。

【修法】让"命令式状态变更"与"唤醒渲染"绑定在一起：引擎里所有对外命令的最后一步都要 noteActivity()（本项目是 `emitAnimationState()` 统一回写状态，因此一处改动覆盖 play/pause/stop/seek/选片段/倍速/循环模式）。审计方法是逐个公开方法看它是否（直接或经由 fitToObject/applyVisibilityNow/handleResize）最终调用 noteActivity。

【可复用规则】只要渲染循环会因为"长时间无操作"而停下，就必须明确"哪些入口会唤醒它"。canvas 上的原生事件只覆盖鼠标在 3D 区域内的操作；**所有来自 UI 面板的命令路径都必须自己唤醒循环**，否则会出现一类非常难查的"点了没反应"（状态、日志、单测全部正常，只是没人渲染）。新增引擎命令时把这条当检查项。

【排障手法】先用**回归单测证明模块本身无缺陷**（本次新增 3 例把动画控制器排除嫌疑），把问题从"逻辑层"挤到"接线层"，比继续读业务代码高效得多。
- [2026-09-17 09:48] [经验教训] three 的 action.stop() 会停用 action：再播放必须重新 play()（且"回到第 0 帧"也依赖它） — three.js `AnimationAction` 的两个易踩语义（model-viewer M4 实测，用户报"播放→停止→再播放无响应"）：

1) **`action.stop()` 会停用 action，不只是清零时间**：内部调用 `mixer._deactivateAction()` 把它从 mixer 的**活动列表**移除；此后 `mixer.update()` 根本不再遍历它。所以"停止后再播放"若只把 `paused` 改回 false 是**完全无效**的——必须显式再调 `action.play()` 重新激活（对已激活的 action 是幂等的，可以每次播放都调）。本项目 AnimationController.play() 里就缺这一句，导致"停止后无法再次播放"。

2) **同一个原因还会让"停止 = 回到第 0 帧"落空**：action 被停用后不再参与属性混合，即使把 `time` 设为 0、再 `mixer.update(0)`，姿势也不会被应用（画面停在上一帧或绑定姿势）。正确做法是 `stop()` 之后 `enabled=true; paused=true; time=0; play()` —— 既回到起点又保持暂停。

3) 测试盲区：我此前的用例只断言了"停止后 time==0 且 playing==false"（**只查时间不查姿势**），所以这两处都被漏过；而"切换片段后播放"的路径之所以正常，是因为 selectClip 里调了 `action.play()`。补的回归用例同时断言**位置数值**（播到 0.6s 时 x≈6 → 停止后 x≈0 → 再播放 0.5s 后 x≈5），这类"数值 + 状态"双重断言才拦得住。

**适用范围**：直接操作 three 的 AnimationAction 时都适用；用 `mixer.clipAction()` 得到的 action 一旦被 stop/disable，就必须重新 play 才会重新被更新。
- [2026-09-17 11:11] [经验教训] MTLLoader 会把绝对贴图路径拼在 baseUrl 后面，setURLModifier 收到的是拼接后的串 — model-viewer M6-3 实测（three r185）：想让 MTL 里 `map_Kd C:\tex\a.png` / `file:///E:/a.png` 这类绝对本地路径生效，光给 LoadingManager.setURLModifier + convertFileSrc 转换器是**不够**的。

【根因】MTLLoader 自带的 resolveURL 只把 `http(s)://` 当绝对地址（源码里就一句 `/^https?:\/\//i.test(url)`），其余一律 `baseUrl + url`。于是到达 URL 修饰器的字符串已经是 `asset://localhost/E%3A%5Cmodels%5CC:\tex\a.png`，只判断"整串是不是绝对路径"的 extractLocalPath 直接返回 null → 静默不改写 → 贴图缺失（会在信息面板列成缺失资源）。

【解法】formatLoaders.js 新增 extractEmbeddedLocalPath：在被拼过前缀的请求里**取最后一个** `X:\`/`X:/` 候选（前面的盘符属于 baseUrl 自身）后切出来再判定。顺序必须是 assetMap → extractLocalPath → extractEmbeddedLocalPath。

【踩坑（判 scheme 的正确判据）】不能用"候选前面是不是字母"来排除 `http://` 里的 `p:/`：编码后的 `%5C`（encodeURIComponent('\')）以字母 C 结尾，会把合法的 `...%5CC:\tex\a.png` 误杀（实测三个用例一起红）。正确判据是 **`X:` 之后是否紧跟第二个分隔符**——`http://`(`p:/`)、`asset://`(`t:/`)、`file:///`(`e:/`) 命中被跳过，`C:\`/`C:/` 不会。另注意 convertFileSrc 会把冒号编码成 `%3A`，所以正常 asset URL 里不会出现字面盘符，纯相对引用能安全放行（draco/basis 解码器的 http URL 也不会被误改）。

【更一般的教训】纯函数全绿 ≠ 功能可用：上一轮只单测了 extractLocalPath/normalizeReferenceUrl 就记为"只差接线"，实际接线后才发现缺一层判定。接线类改动应当直接测**真实接线点**（这里测 `createLoadingManager(...).resolveURL(拼接后的串)`，即 three 各 loader 请求外部资源时走的那一步），而不是只测纯函数。
- [2026-09-17 11:26] [经验教训] 截图导出两坑：WebGL 读取必须与渲染同任务；Tauri capability 漏 dialog:allow-save 只在运行时炸 — model-viewer M6-4（截图导出）踩到的两处，都属于"测试全绿但功能不可用"的类型：

【1. WebGL 截图必须"渲染 + 读取"在同一同步任务里】引擎的 WebGLRenderer 没开 `preserveDrawingBuffer`（开了会常驻一份额外绘制缓冲）。浏览器可能在合成之后清空绘制缓冲区，所以正确顺序是：**先同步 `renderFrame()` + `canvas.toDataURL()`，拿到 data URL 之后再去弹"另存为"对话框**；反过来（等用户选完路径再截）很可能拿到一张空图。另外提分辨率不要另写离屏 RenderTarget 读取，直接临时调高 `renderer.setPixelRatio` + `postFx.setSize` 再重渲一帧，后处理（EffectComposer）就会一起按新尺寸出图，避免直渲/后处理两条路径截图不一致；记得恢复像素比并立刻重绘，否则画布停在导出分辨率上。上限要给（单边 ≤8192，超过显卡 MAX_TEXTURE_SIZE 直接渲染失败），下限也不能低于当前显示像素比。

【2. Tauri 插件的 capability 是"漏了就只在运行时失败"】用了 `@tauri-apps/plugin-dialog` 的 `save()` 就必须在 `src-tauri/capabilities/default.json` 里加 `dialog:allow-save`（原来只有 `dialog:allow-open`）。前端单测、`pnpm build` 都不会报错，只有真机点按钮才被 ACL 拒绝。**同类教训：新增任何 `@tauri-apps/plugin-*` API 调用后，先回 capabilities 清单确认权限，并用 `cargo test`/`cargo build` 跑一遍让 tauri-build 校验 capability 与插件 ACL 是否匹配。**

【Rust 侧小坑】`fn 测试名()` 里带空格不是合法标识符（中文名不带空格可以）；写盘类命令把约束收在命令内部并把纯逻辑拆出来单测（base64 解码、PNG 魔数、路径校验、端到端写临时目录）比给 fs 插件开口子更划算。
- [2026-09-17 14:12] [经验教训] Tauri SQL 插件的 ~ 展开依赖 HOME：Windows 无 HOME → 启动即 panic（已用删 preload 修复） — model-viewer 实测：`pnpm tauri dev` 启动即崩，报
`HOME 环境变量不存在: NotPresent` → `model-viewer.exe (exit code: 101)`。

【根因（读到依赖源码才定位）】`tauri.conf.json` 的 `plugins.sql.preload` 写的是 `sqlite:~/.model-viewer/app/app.db`。本项目用的 SQL 插件（社区 fork `tuyu79/plugins-workspace#v2-sql-default`）里：
```rust
fn expand_tilde(path: &str) -> String { ... let home = env::var("HOME").expect("HOME 环境变量不存在"); ... }
```
而 `expand_tilde` **只被 preload 这条路径调用**（`lib.rs` 里 `for db in config.preload { let db = expand_tilde(&db); ... }`），`Database.load` / `execute` 等命令**不调用**它。Windows 默认不设 HOME（只有 USERPROFILE），所以"启动时预加载数据库"这一步直接 panic。**此前一直能跑通只是碰巧在设了 HOME 的终端里跑（Git Bash / 部分 IDE 终端会设）。**

【修复：删掉 preload（本项目不需要）】两处代码核对确认冗余：① 建库——插件 `DbPool::connect` 对 sqlite 会 `database_exists` → 不存在则 `create_database`，不需要预加载（目录由 Rust 启动时创建）；② 迁移——`add_migrations(db_url)` 按 **URL 字符串**注册，`Database.load(db)` 里 `migrations.remove(&db)` 命中即执行，前端 `join(await homeDir(), '.model-viewer','app','app.db')` 拼出的绝对路径与 Rust 注册键完全一致，而 preload 用 `~` 展开出来的是**混用分隔符**的另一串（`…\.model-viewer/app/app.db`）——也就是说迁移一直靠 `Database.load` 生效，删 preload 不会丢迁移。

【护栏与验证】`paths.rs` 加单测用 `include_str!("../tauri.conf.json")` 断言配置里不出现 `~`（注释写明原因）；`cargo test` 48/48；`cargo build` 后直接在**同样没有 HOME** 的环境启动 `target/debug/model-viewer.exe`，进程存活无 panic（修复前该二进制在插件初始化阶段即退出）。

【两条通用教训】① **Windows 上不要依赖 HOME**：任何 `~` 展开、`env::var("HOME")` 都会在默认环境炸；路径统一走 `dirs::home_dir()`（Windows 用已知文件夹 API）或 `USERPROFILE` 兜底。② 排查"启动即 panic"先看 panic 消息属于谁：本项目自己的代码都用 `CODE: 详情` 形式的 Result（不 panic），**出现中英混杂的 `.expect()` 文案基本就是第三方依赖**，去 `CARGO_HOME/git/checkouts|registry` 里搜那句话能立刻定位。
- [2026-09-17 14:19] [经验教训] 锁死的应用外壳里如何做"整页滚动"：自己当滚动容器 + 关 el-main 的 overflow:auto + 禁止卡片 flex 收缩 — model-viewer 设置页"卡片内容有滚动条"的修复（commit a39cfbb，用户报的 BUG）。

【根因是外壳布局链，不是卡片本身】`src/style.css` 里 `html, body { height:100%; overflow:hidden }`、`#app { width:100vw; height:100vh; overflow:hidden }` —— 外壳是**故意锁死的固定视口**（3D 视口需要它）。于是任何"内容可能超高的页面"只能靠 Element Plus `el-main` 默认的 `overflow:auto` 在内部滚动，出现嵌套滚动条；同时 `el-main` 是 `flex:1` 的 flex 子项、卡片默认 `flex-shrink:1`，内容会被压扁/裁切（本项目历史上"布局静默裁切"的同一类问题，M5 也踩过）。

【修法（只改设置页，不动外壳与查看器）】
- `.settings { overflow-y: auto }`：让页面自己当整页滚动容器（`height:100vh` 保留），头部与卡片一起滚；
- `el-main.settings__main { flex: 1 0 auto; overflow: visible }`：**选择器必须带 `el-main` 元素限定**，否则单类选择器与 EP 的 `.el-main` 同权重、谁赢取决于打包顺序；
- `.settings__card { flex-shrink: 0 }`：卡片只按内容撑高。
结论：**在锁死的外壳里做"整页滚动"，要自己指定滚动容器 + 关掉内层 `overflow:auto` + 禁止 flex 收缩，三者缺一不可。**

【验证方式（无浏览器时可用）】`pnpm build` 后直接在产物里断言规则，注意**设置页是懒加载路由，它的 scoped CSS 落在独立 chunk**（`dist/assets/Settings-*.css`，与 Element Plus 的基础 CSS `index-*.css` 不同文件），只搜第一个 CSS 文件会误判"规则不存在"；正确做法是遍历 `dist/assets/*.css` 找到含 `settings__main` 的那个，确认 `el-main.settings__main[data-v-…]` 带元素限定、且该 chunk 在主包 CSS 之后加载。

【未决】头部（← 返回查看器）目前随页面滚走；已向用户提议可改 sticky，等其确认后再动。
- [2026-09-17 15:04] [经验教训] 相机补间接入空闲停渲染循环的六个必须点（唤醒循环、计入持续工作、先补间后 controls.update、清帧基准、打断源全、默认不动画） — model-viewer 实现"视角切换平滑过渡"时，把相机补间接进**空闲停渲染**循环的六个必须点（commit 29bc806，`core/three/cameraTween.js` + ViewerEngine 接线，vitest 397/397）。

1. **必须自己唤醒循环**：视角由面板/快捷键触发时循环往往已因空闲停掉（本项目老坑），`animateCameraTo` 里 `noteActivity()` 是功能可用性的关键，不是可选项。
2. **补间状态要计入持续工作**：`idlePolicy.hasContinuousWork` 增加 `cameraMoving`，否则 `idleMs` 一到就把动画停半路（只靠 `noteActivity` 的活动窗口不够，idleMs 设为 0 时立刻失效）。
3. **帧内顺序：先推进补间、再 `controls.update()`**。补间直接写 `camera.position` / `controls.target`；OrbitControls 每帧从"当前位置 − target"重算球坐标，阻尼增量为 0 时不覆盖写入值；反过来写会被 controls 抹掉。另外**瞬态挂起 `autoRotate`**（只在 `controls.update()` 那一瞬置 false 再还原）——两者都在改相机，否则"到不了目标视角"且不覆盖用户的转盘开关。
4. **清 `lastFrameTime` 再起补间**：从空闲唤醒时首帧 delta 被夹到 `MAX_FRAME_DELTA`（100ms），对 320ms 的补间等于"起步跳掉 1/3"，看起来像卡了一下。
5. **打断源要全**：OrbitControls 的 `start` 事件（用户一按鼠标就接手）、连续切换（后一段覆盖前一段）、`setModel`（旧终点已失效）、`dispose`（**直接 `cancel` 而不是 `cancelCameraTween`**，后者会 noteActivity 在销毁路径上重新排帧）。
6. **只有"用户主动换视角"才动画**：`fitToObject` 的 `animate` 默认 false，加载模型/重新摆放/尺寸变化必须立刻到位，否则看到"模型飞进来"。

附带设计取舍：补间逻辑放在**不依赖 three 的独立模块**（只用 `[x,y,z]` 与毫秒），因为打断源有三个、状态机边界多（起点等于终点不动画、时长下限夹取、delta 为负不倒退、NaN 位姿退化为瞬时），只有这样才能在 Node 下完整单测；`prefers-reduced-motion: reduce` 时直接瞬时落位。
- [2026-09-17 16:05] [经验教训] 换应用图标的四个坑：public/ 会进安装包、NSIS 装包图标要单独配、图标改动不触发重编译、tauri icon 会连移动端一起生成 — model-viewer 换应用图标（commit c9e5af1，源图 `assets/Icon.png` 2048×2048 透明背景）踩到的四点，都是"不看产物就发现不了"的类型。

1. **`public/*` 会被原样复制进 `dist`，而 `dist` 会被打进安装包**。源图最初放在 `public/Icon.png`（1.5 MB），实测安装包 5.72 MB；移到 `assets/` 后降到 4.3 MB。**图标源图、设计稿这类只在开发期用的大文件一律不要放 `public/`**（放 `assets/` 或 `src-tauri/icons/`）。
2. **NSIS 安装包图标要单独配**：`bundle.windows.nsis.installerIcon` / `uninstallerIcon = icons/icon.ico`。不配时安装包用的是 **NSIS 自带图标**（不是自己的）—— 我一开始只改了 `bundle.icon`，从装包里提取图标才发现是那个绿色下载图标。
3. **改图标后 `cargo build` 不会自动重编译**：`tauri-build` 没为图标文件注册 `rerun-if-changed`，会打印 "Finished in 0.3s" 而资源仍是旧的；需要 `touch build.rs`（或 `cargo clean -p model-viewer`）强制重建。dev 窗口图标来自 exe 资源，**必须重启 `pnpm tauri dev`** 才更新。
4. **`tauri icon` 默认连移动端图标一起生成**：`src-tauri/icons/android/` + `ios/` 合计 870 KB，桌面项目直接删掉即可（需要时重新生成）。

【验证手法（无 GUI 也能做，值得复用）】用 .NET 从**构建产物**里把图标抠出来再肉眼比对：
```powershell
Add-Type -AssemblyName System.Drawing
$i = [System.Drawing.Icon]::ExtractAssociatedIcon("src-tauri\target\release\bundle\nsis\三维模型查看器_0.1.0_x64-setup.exe")
$i.ToBitmap().Save("installer-icon.png", [System.Drawing.Imaging.ImageFormat]::Png)
```
对 debug exe 与 NSIS 安装包分别做，两者都应是自己图标。另可用 `GetPixel` 抽样确认源图是否真透明（本例 73.7% 像素透明，所以任务栏里是异形图标而不是白方块）。
- [2026-09-18 08:56] [经验教训] 入场动画的实现要点：起点由终点推导、端点直接赋值（1ULP）、唤醒+清帧收在一处、瞬时适配保留、夹取下限别卡掉退化情形 — model-viewer 实现"模型加载完成入场动画"（commit 529e5e3，相机从更远略高处推入，650ms）的可复用要点：

1. **入场起点只由终点推导**（沿同一视线推远 1.9×、抬高 `距离×0.12`），与"上一个相机停在哪"无关 → 每次加载表现一致、可纯函数单测。改造前本来就是瞬跳到适配位姿，"跳到更远处再滑进来"不是回退。
2. **端点必须直接赋值，不要走 lerp**：`a + (b - a) * 1` 在 IEEE754 下可能差 1ULP，而"补间终点与适配位姿**完全一致**"是硬要求（否则连续切视角留极小漂移、几何体错位）。做法：`sampleCameraTween` 在 progress 0/1 时直接返回端点副本。
3. **把"唤醒循环 + 清帧时间基准"收在同一个 helper 里**（`startCameraTween`）：这是补间能播的两个前提，分散写迟早漏一处（本项目历史上"命令改了状态但没有帧渲染"就是这个坑）。`animateCameraTo` 与入场共用它。
4. **瞬时适配必须保留**：先 `setModel(fit:true)` 把相机摆正、再播入场。这样动画被跳过时（系统「减少动效」/位姿不可用/引擎销毁）相机依旧正确取景，不会出现"半个动画或错误取景"。
5. **动画触发时机要晚于状态就绪**：放在 `model.setReady()` 之后而不是 `setModel` 内部——`setModel` 之后还有统计与状态回写，当时就起动画会被加载遮罩挡掉开头一段。
6. **夹取下限别把"退化情形"卡掉**：`ENTRANCE_FACTOR_RANGE.min` 一开始写 1.05，导致文档里承诺的 `factor=1 && lift=0 → 与终点完全相同`（进而"不动画"）永远走不到，被单测当场抓住；下限改成 1 后既保留"只抬高不推远"的合法组合，也与退化情形相接。**凡是有"关闭/退化"组合的参数，夹取区间必须容纳该组合。**

【只动相机、不做模型缩放/淡入的理由】`ModelPlacement` 只管位置、`ModelOrientation` 只管姿态，`root.scale` 虽然空着，但缩放会让 CSS2D 的尺寸标注与模型错位；按材质淡入又要与 `ShadeController` 的材质克隆、线框/顶点色模式纠缠。相机移动对 CSS2D 完全安全（每帧按相机投影）。
- [2026-09-18 09:49] [经验教训] 两个侧栏布局坑：el-slider 按钮热区在 100% 处溢出 18px（全局 padding 修）；flex 行需 flex:1+min-width:0 才能收窄并右对齐 — model-viewer 两个侧栏布局 BUG 的根因与修法（commit fc9bea4，均可复用）：

【1. Element Plus 滑块在最大值处向右溢出 18px → 窄容器出现横向滚动条】
`.el-slider__button-wrapper` 是 **36×36 的绝对定位方块**（`--el-slider-button-wrapper-size: 36px`），居中压在 0%/100% 上：拖到最大时它的一半（18px）落到跑道之外；跑道是 `.el-slider__runway{flex:1}` 铺满内容宽度 → 在侧栏这类窄容器里就撑出横向滚动条（与"提示气泡是否显示"无关）。
**修法（全局一条，一次覆盖所有面板）**：`src/style.css` 加
```css
.el-slider:not(.is-vertical) { padding: 0 20px; }   /* 18px 热区 + 2px 余量防子像素舍入 */
```
竖直模式的热区在纵向（`.el-slider.is-vertical`），所以要排除。
**排查要点**：滑块的提示气泡是 `el-tooltip` 渲染并**传送到 body** 的，不参与溢出计算 —— 别把它当成嫌疑对象。

【2. flex 行里内容过长会把尾部按钮挤出视野（看起来"没右对齐"）】
层级树节点行原来写 `width: 100%`，而 flex 子项默认 `min-width: auto` 不允许收窄到内容宽度以下 → 长名字把整行撑宽，容器 `overflow: auto` 于是横向滚动，右侧的操作按钮被推到视野外。
**修法（canonical）**：行 `flex: 1; min-width: 0`；会变长的标签 `flex: 1 1 auto; min-width: 0` + `overflow:hidden; text-overflow:ellipsis; white-space:nowrap`；尾部操作区 `flex-shrink: 0` + `margin-left: auto`（原有）。

【过程教训】我凭记忆认定"显示面板里的滑块写死了 320px 会溢出"，实际 grep 后发现那两处在**设置页**（960px 宽，不溢出），显示面板根本没有固定宽度滑块 —— **布局值属于易记错的事实，动手前先 grep/读文件核对，别按记忆改。**

【验证手法】改 CSS 时在产物里断言：`pnpm build` 后遍历 `dist/assets/*.css`（主包与懒加载 chunk 分开），用正则确认规则真的写进去了、且带 `[data-v-...]` 或不带（全局 vs scoped）。
- [2026-09-18 14:39] [经验教训] CSS2D 标签不继承父级 visible；gizmo 用 sizeAttenuation:false + depthTest:false，方向线取真实 target；只读策略是逐次判定需先请用户放宽 — model-viewer 实现"光源可视化"时确认的两处可复用结论（commit edd7a66，`core/three/lightGizmos.js`）：

【1. CSS2DRenderer 只看对象自身的 `visible`，不继承父级】
把一组 CSS2D 标签挂在一个 Group 下，然后 `group.visible = false` —— **标签仍然会显示**。`setVisible()` 必须遍历标签逐个设置 `visible`（`boundingBox.js` 的 `BoundingBoxOverlay.setVisible` 当初就是这么写的，原因在此）。凡是给 CSS2D 标签做开关，都要照这个模式。

【2. 3D 辅助示意（gizmo）的稳妥画法】
- 标记点用 `sizeAttenuation: false` 的 `Points`：**屏幕像素大小恒定**，模型 1 单位还是 1000 单位、相机拉多远都看得清；"按世界尺寸画球"在超大/超小模型上会大到挡画面或小到看不见。
- `depthTest: false` + 较高 `renderOrder`：辅助标记不是几何体，被模型包住时（大模型下光源常落在模型内部）也必须可见。
- 多个标记点合成**一个 Points**（顶点色区分），一次 draw call；`update()` 只就地改属性、不重建对象 —— 光照面板拖滑杆是高频调用。
- 方向线的终点要取**真实朝向目标**：`DirectionalLight.target` 默认在原点且本项目没改过，所以线指向原点才与实际打光一致（指向"模型中心"是错的，因为模型被摆放成底部贴地后几何中心并不在原点）。
- 关闭/失效的对象**也要画出来**（灰色 + 文案标注），否则用户无法回答"它本来在哪、是不是关着"。
- 标签位置用 CSS2DObject.center（元素尺寸的比例）偏移，而不是在世界坐标里加固定偏移 —— 后者在缩放时会与标记点分家。

【3. 顺手记录的环境事实】DSH 的只读文件策略是**逐次判定**的：每次写文件都要单独 `sandbox_permissions` 升级 + 一次授权弹窗，"一次批准"不会让后续写操作放行。改动涉及十几个文件时，正确做法是先请用户把会话策略切到 workspace-write，而不是让对方点十几次同意。
- [2026-09-21 14:44] [经验教训] three 的 FBXLoader 能力矩阵与"静默降级"：单位只存不用、PBR 变纯黑、<7000 直接抛错、其余只 warn；用 try/finally 接管 console.warn 把它们变成界面提示 — model-viewer 做 FBX 兼容性改进时查清的上游事实与手法（commit 8408ad8，three r185）：

【1. three 的 FBXLoader 能力矩阵（读源码确认，别再凭印象）】
- **Z-up 自动纠正**：`UpAxis === 2` 时 loader 自己 `sceneGraph.rotation.set(-π/2,0,0)` —— 但**只认取值 2**；`UpAxisSign = -1`、X-up(X=0) 都不处理。
- **ASCII 与二进制 FBX 都支持**；**嵌入贴图支持**（读 `Video.Content` 的 ArrayBuffer/base64）。
- **单位只存不用**：`addGlobalSceneSettings()` 把 `UnitScaleFactor` 写到 `sceneGraph.userData.unitScaleFactor`，既不缩放也不告知；而且 `parseScene` 中途会把"只有一个分组"的场景 **unwrap 一层**，所以读这个字段要做浅层兜底（根找不到就看直接子节点）。
- **版本硬门槛**：`FileVersion < 7000`（FBX 6.x）直接 `throw`。
- **材质只支持 Lambert/Phong**；PBR(Stingray) 解析失败表现为**纯黑**（不是报错）。
- 其余降级**只 `console.warn`**：不支持的贴图通道、多层贴图只留第一层、一个骨骼挂多个几何体、图片格式不支持。**"兼容性差"的体感主要来自这种静默降级，而不是打不开。**

【2. 把 loader 的静默降级变成界面提示（手法）】加载期间临时替换 `console.warn`，把带 `THREE.FBXLoader`/`FBXLoader` 前缀的告警收集、翻译、去重限流后走应用的 warnings 通道；非前缀日志透传。**必须用 `try/finally` 还原 `console.warn`（成功与抛错都要），并写单测锁住"抛错后 console.warn 仍是原函数"** —— 否则全局日志被永久劫持。这是唯一可行办法：这些降级既不返回也不抛错。

【3. 测试里踩到的小坑】`new Mesh()` **一定带一个白色默认材质**（three 构造器的默认参数），所以"没有材质"的用例必须显式 `mesh.material = null`；否则断言会莫名少一条。另外导入常量时注意 `CLAY_COLOR` 来自 `materialNormalizer.js` 而非新模块。

【4. 仍未做的 FBX 坑（下次要继续从这里开始）】① 上轴：`UpAxisSign = -1` / X-up 不处理；且**loader 已自动转 Z-up 后，用户在「模型轴向」再手动选「按 Z-up 处理」会反向躺倒**（手动模式语义需要相对"是否已转过"计算）；② 动画：three 只认标准 `AnimStack → AnimLayer → AnimCurveNode`，缺失时本应用无任何提示，需要"加载诊断摘要"（版本/编码/蒙皮网格数/动画源节点数）来定位。
- [2026-09-21 15:34] [经验教训] 模板用 store 必须 import + 顶层实例化；diagnose-sfc 原先抓不到"未声明的名字"（15/15 全绿仍崩），已补检查并用修复前文件验证能抓到 — model-viewer 修掉一个我自己上一轮引入的线上级 BUG，结论对以后每次"给模板加新数据源"都适用（commit 0115ac8）：

【现象与根因】启动即报 `LightingPanel.vue: Cannot read properties of undefined (reading 'showLightGizmos')`。原因是给光照面板加「在视口中显示光源」开关时，**只写了 `import { useDisplayStore }`，忘了写 `const display = useDisplayStore()`**。`<script setup>` 里没有这个顶层声明，模板里的 `display` 就退化成实例属性访问 → 渲染时读到 `undefined`。
**规则：模板里要用一个 store/组合式结果，必须同时做两件事 —— import + 在 setup 顶层实例化。只 import 不会报错，编译期一切正常。**

【关键：项目自带的诊断工具原本抓不到这类错误】`scripts/diagnose-sfc.cjs` 的判定是"把 `compileTemplate` 里的 `_ctx.<name>` 与 `compileScript` 的绑定集合取交集"，也就是**只查"已声明却退化成实例访问"**；对"模板引用了**根本没声明**的名字"完全无感 —— 所以它当时给我报了 **15/15 全绿，而程序一启动就崩**。现已扩展：`_ctx.<name>` 若既不是绑定、也不在允许列表（Vue 内置 `$slots/$attrs/$props/...` 与 JS 全局 Math/Date/JSON/...）里，就报"模板引用了未声明的名字（构建不报错，渲染时才是 undefined）"。
**含义：diagnose-sfc 的"全绿"现在才真正覆盖了这两类模板/脚本不一致；以后新增模板数据源时它是有用的把关，但仍测不到逻辑错误（它只是编译器级静态检查）。**

【验证手法（值得复用）】证明"新增的检查真的能抓到"：用 `git show HEAD:<path> > $env:TEMP\x.vue` 把**修复前**那份文件取出来，再对临时文件跑一次诊断，确认它精确报出 `display`；同时跑全量确认 15 个组件无误报。**改检查规则时既要验证"能抓到坏样本"，也要验证"不误报好样本"。**
- [2026-09-21 17:45] [经验教训] three 性能四事实：light.visible 触发全材质重编译／EffectComposer.resize 重建 RT／恒等 pass 白跑／解码器 dispose 销毁 worker 池 — model-viewer 做渲染性能优化时读 three r185 源码确认的四个可复用事实（都带文件行号，别再凭印象）：

【1】改 `light.visible` 会让**所有材质重新编译 shader**。
证据链：`WebGLRenderer.projectObject` L1833 `if (object.visible === false) return`（不可见对象不进 renderList，光源也不进）→ `WebGLLights.setup` L277/303 按进入顺序填 `state.directional[]` → `WebGLPrograms` L338 `numDirLights: lights.directional.length`，L472 把它打进 `getProgramCacheKey`。
⇒ 拨一次光源开关 = program key 变化 = 全模型重编译（材质越多越卡）。
**正确做法：关闭光源用 `intensity = 0`，`visible` 恒为 true。** 视觉等价（`WebGLLights` L281 `uniforms.color.copy(light.color).multiplyScalar(light.intensity)` → color 被乘成 0），且 L268-305 对 intensity 无跳过逻辑，数量恒定。同理 `scene.environment` 在 null↔texture 间切换也改 program key。

【2】`EffectComposer.setSize` 会**销毁并重建** render target。
`EffectComposer.setSize` L317-334 → `renderTarget1/2.setSize` → `RenderTarget.setSize` L297 `if (尺寸变了) { ...; this.dispose() }` L321（释放 GPU 纹理，下一帧重新分配）。
⇒ ResizeObserver 若不去抖，拖窗口边框时**每个尺寸事件**都重建 2 个 render target（HalfFloat + 4×MSAA 下极贵）。
另注：`composer.setPixelRatio()` 内部自己会调一次 `setSize`（L342-347），紧接着再显式 `setSize` 是冗余的。

【3】默认参数下**白跑一趟恒等全屏 pass**。`mix(vec3(luma), texel.rgb, 1.0)` ≡ 原色，但 saturation=1 是默认值。用 `ShaderPass.enabled = false` 跳过（保留对象，值回到非 1 时立即恢复，无需重建 composer）。

【4】`DRACOLoader.dispose()` / `KTX2Loader.dispose()` 会**销毁 worker 池**。原来在每次加载的 finally 里 dispose，导致每打开一个模型都重新 spawn worker + 实例化 WASM。解码器应做成应用级共享（惰性单例），只在引擎销毁时释放。
**写这个缓存的两个坑**：① 并发调用会让 `if (!cache) { await ...; cache = ... }` 各建一组 → 必须共享同一个创建中的 Promise；② 共享实例只能绑一个 LoadingManager，硬绑会出现“第二次加载收到第一次的进度回调”的串扰。
- [2026-09-21 17:45] [经验教训] 本沙箱下 vitest/vite 必然 EPERM 需要 danger-full-access；diagnose-sfc 与文件读写可直接跑 — 在 DSH 受限沙箱下跑 model-viewer 的验证命令时的可复用结论（本会话实测）：

**会 EPERM 的（必须升级到 danger-full-access 才能跑）**：
- `pnpm test` / `pnpm exec vitest run ...`：vite 加载 config 时 esbuild 要 spawn 子进程服务（named pipe）→ `spawn EPERM`，errno -4048。
- `pnpm build`：vite 在 Windows 上用 `child_process.exec` 解析真实路径（`windowsSafeRealPathSync` → `optimizeSafeRealPathSync`）→ 同样 `spawn EPERM`。
- 关键：**workspace-write 也拦不住这个** —— 文件策略放宽到 workspace-write 后，命名管道限制依旧（两种 confined mode 都禁），所以这两条命令必须走 `danger-full-access`。

**能直接跑的（无需升级）**：
- `node scripts/diagnose-sfc.cjs`（纯文本分析的 SFC 诊断，15 组件）
- 文件读写（workspace 内）在 workspace-write 下正常。

**操作要点**：同一会话内首次被拒后，后续同类命令可以直接 upfront 申请 danger-full-access（提示允许“本会话已拒绝过同一访问”时前置升级）；被拒的第一次不要换写法绕，直接原命令 + `sandbox_permissions` 重试。

**回归三件套**（本项目当前基线）：`pnpm test`（463/463，41 文件）+ `node scripts/diagnose-sfc.cjs`（15/15）+ `pnpm build`。零 Rust 改动时可不跑 `cargo test`。
- [2026-09-21 18:05] [经验教训] 后处理与阴影六条：castShadow 也改 program key／通道一次性建好只切 enabled／世界尺度参数／线性空间能做与不能做／冒烟测试必抓 API 误用／不动 light.target — model-viewer 做后处理/阴影时确认的 six 条可复用结论（都读过 three r185 源码或实测）：

【1】`castShadow` 开关同样会触发全材质重编译。program cache key 里除了 `numDirLights` 还有 **`numDirLightShadows`**（`WebGLPrograms.js` 取 `lights.directionalShadowMap.length`）。所以"关阴影"用一个 `if` 是省不掉的（除非像光源那样用 `shadow.intensity = 0`）。**但每帧重渲 shadow map 是可以省掉的**：`renderer.shadowMap.autoUpdate = false` + 只在内容真变化时置 `needsUpdate = true`。查看器里相机移动**不影响影子**，所以静态查看时 shadow map 开销为零。脏标记要挂在：模型加载/可见性/摆放/轴向/光源/动画帧。

【2】通道化后处理的两个关键设计。① **所有通道在 composer 创建时一次性建好，之后只切 `pass.enabled`** —— 动态增删 pass 会逼你在"开关效果"时重建 render target（每帧级别的大开销）；未启用的 pass 不产生 GPU 时间。② 用 `isIdentity(settings, pass)` 统一声明"当前参数下这一趟等于没做"（饱和度=1、AO 强度 0、泛光 0、描边没选中），比在每个通道里手写 `pass.enabled` 干净，且把"恒等跳过"这个优化变成了管线级保证。

【3】后处理参数里的**世界尺度陷阱**。GTAOPass 的 `radius`、BokehPass 的 `focus` 都是**世界单位**，写死会"换个模型就失效"（同一个 0.5 对 1cm 零件和 100m 建筑完全不是一回事）。做法：设置里存**相对比例**，由引擎按包围球半径/相机距离写入运行时字段（`sceneRadius`/`focusDistance`），并在持久化时用"只存 UI 可调项"的规则把这些运行时字段排除掉。

【4】线性空间 vs 显示空间。后处理链在 OutputPass **之前**，工作在线性（HDR）空间。在这里做以下操作是**正确**的：通道增益（色温）、乘法衰减（暗角）、泛光（光晕本就发生在 HDR 亮度上）。而**对比度是显示空间的非线性操作**（以 0.5 中灰为中心拉伸），放线性空间会得到"曝光式"结果，与用户预期不符 —— 宁可不做也别做错。

【5】通道文件必须有"真实构造一次"的冒烟测试。只测管线组装抓不到 three API 用错。做法：用真实的 `new Scene()` + `new PerspectiveCamera()`（Node 下可创建），逐个 `create → setSize → dispose`，只跳过需要 GPU 的渲染。**这次立刻抓到真问题**：测试最初把空对象当 camera 传给 GTAOPass，`setSize` 里 `Matrix4.copy(camera.projectionMatrix)` 直接炸。

【6】`fitShadowCamera` 刻意**不动 `light.target`**：方向光的 target 决定光照方向，把靶心挪到模型中心等于悄悄改了打光（项目定位是忠实呈现，不该有这种意外变化）。代价是视锥要以原点为中心去覆盖"偏心的包围球"，所以正交范围要把球心偏离原点的量算进去（`extent = (radius + |center|) * 1.1`）。接收阴影用 `ShadowMaterial` 平面（只显示阴影、自身透明），不必真往场景摆地板。
- [2026-09-21 18:11] [经验教训] three 阴影必须两侧都开（Object3D.castShadow 默认 false）；且"只在变化时同步"会漏掉首次应用 — model-viewer 实测"模型没有阴影"，两个独立根因叠加（任何一个都足以让画面一片影子都没有）。两条都是可复用的踩坑结论：

【根因 1】**three 的阴影是"两侧都要开"的**。`Object3D.castShadow` / `receiveShadow` **默认都是 `false`**，所以：
- 只配光源 `light.castShadow = true` 而模型网格没开 → **完全没有影子，且没有任何报错或警告**；
- 反过来只开模型也没用。
正确做法：模型加载后 `root.traverse(node => { if (node.isMesh || node.isSkinnedMesh) { node.castShadow = true; node.receiveShadow = true } })`（点云/线框覆盖层不该参与）。本项目当时只配了光源侧。
**护栏**：抽成纯函数 `enableModelShadows(root)` 可单测；测试里**先断言 three 的默认值是 false**，再验证被打开 —— 那条断言本身就是"为什么必须显式打开"的文档。

【根因 2】**"只在变化时同步"的写法会漏掉首次应用**。`setShadowEnabled` 只写在 `applyDisplaySettings` 里且包在 `if (showShadow !== previous.showShadow)` 内；而构造时 `showShadow` 的初始值就是默认值 `true`，首次调用传入的也是 `true` → 条件永远不成立 → 光源的 `castShadow` 始终是 false。
**教训**：凡是"按变化量触发副作用"的地方，必须同时保证**初始状态被应用过一次**（在 constructor 里显式同步），或者改成幂等的无条件同步。这里两者都做了：constructor 显式调一次 + applyDisplaySettings 改为每次幂等同步（只把"打重渲标记"留给变化判断）。`setShadowEnabled` 本身幂等（three 的 program 参数没变就命中缓存），所以无条件调用没有额外代价。

【排障经验】像"配置了但什么也没发生"这类问题，最有效的手段是把链路两侧的状态**暴露到可一键复制的诊断输出里**。本轮给性能快照的 shadow 段加了 `lightCasts`（主光是否投影）与 `catcher`（接收面是否可见），下次一眼就能分辨是光源侧还是接收侧的问题，不必再读一遍代码。
- [2026-10-03 16:27] [经验教训] 搬进 flex 容器会静默改变子元素宽度语义；折叠式悬浮面板的四个必须点 — model-viewer 做悬浮覆盖层布局时确认的两条可复用结论：

【1】把组件从 block 容器的子元素挪进 flex 容器，会**静默改变它的宽度语义**。`ViewerToolbar` 根元素是 `display:flex`，内部靠一个 `flex:1` 的 spacer 把「设置」按钮推到最右；原先它在 block 容器（`el-header`）里作为 block-level flex container **自动撑满宽度**，搬进 `display:flex` 的覆盖层容器后变成 flex item，**宽度只由内容决定** → spacer 分不到空间、按钮不再靠右（无报错、纯视觉回归）。修法：在容器上声明 `.parent > * { flex: 1; min-width: 0 }`。**适用范围**：任何"把已有组件从普通文档流搬进 flex/grid 容器"的重构，都要重新确认它的宽度是"撑满"还是"由内容决定"。

【2】折叠式悬浮面板的四个必须点：① 用 `transform: translateX()` 而不是动画 `width`（宽度动画每帧触发布局，而面板旁边通常正有画布/图表在渲染）；② **开关按钮必须独立于面板**并停在收起后仍可见的位置 —— 放进面板内部的话，一收起按钮跟着移出屏幕，就再也没有入口打开它；③ 收起时同时 `opacity:0` + `pointer-events:none`，否则那块透明区域仍会拦截下层交互；④ 让位偏移量（如工具栏高度）集中成一个 CSS 变量，避免多个文件各写一遍。**附带好处**：面板浮在画布之上时折叠它**不改变画布尺寸**，因此不会触发 renderer 尺寸重算（后处理那条路径在尺寸变化时会重建 render target）。
- [2026-10-03 16:34] [经验教训] keep-alive 缓存持有重资源的视图：显式组件名、拦住隐藏期的 0 尺寸、resume 清短路键、关停 window 级监听 — model-viewer 用 keep-alive 缓存"持有重资源的视图"（WebGL 引擎）时确认的四个必须点，缺任一条都会留下静默缺陷：

【1】`include` 按**组件名**匹配，而组件名可能是"推断"出来的。Vue 能从文件名推断 name，但重命名文件后 `include` 会**静默失配** → keep-alive 不再生效 → 视图退化为卸载重建。表现正是被修的那个 BUG（模型丢失），极难定位。**做法：显式 `defineOptions({ name: 'Viewer' })`**。

【2】视图被隐藏时，它的容器尺寸会报 0，**必须拦住尺寸响应**。否则渲染引擎会把 render target 缩到 1×1、返回时再放大，**白重建两遍 GPU 资源**（4K + MSAA 下不便宜）。做法：引擎加 `suspend()`/`resume()`，并让 `handleResize` 与 ResizeObserver 回调在 suspended 时直接返回。

【3】**`resume()` 里必须先清掉尺寸短路键**（`lastResizeKey = null`）。因为隐藏期间尺寸是 0，恢复时若不强制清键，那次重算会被 `handleResize` 的"尺寸没变就返回"短路挡掉，画布就停在错误尺寸上。这是【2】的必然配套，很容易漏。

【4】**挂在 `window` 上的监听与视图可见性无关，必须显式关停**。典型是全局快捷键：视图被缓存后组件不卸载，监听仍在，于是在别的页面按 `1`/`f`/`s` 会静默作用到看不见的画布上。做法：加 `isActive` ref，`onDeactivated`/`onActivated` 切换它，并把它接进监听的 `enabled` 判定。

**适用范围**：任何用 `keep-alive` 缓存"持有副作用资源"的视图（WebGL 上下文、定时器/轮询、window/document 级监听、WebSocket）。反过来，**纯表单类视图不值得缓存**（重新挂载没有代价），所以 `include` 应只列真正需要保留状态的视图。
- [2026-10-03 16:43] [经验教训] el-tree 的 setCurrentNodeKey 对空串静默无操作（只认 null/undefined）；受控 key 组件的空值语义要按源码核对 — model-viewer 修掉的一个 Element Plus 静默失败坑，以及它代表的通用教训：

【具体事实】Element Plus 的 `el-tree` 里，`setCurrentNodeKey` 对**空串**是静默无操作：
```js
watch(() => props.currentNodeKey, (newVal) => store.setCurrentNodeKey(newVal ?? null))

setCurrentNodeKey(key) {
  this.currentNodeKey = key
  if (isPropAbsent(key)) { /* 清除高亮 */ return }   // 只认 null / undefined
  const node = this.getNode(key)
  if (node) { this.setCurrentNode(node) }             // 找不到 key 就什么都不做
}
```
传 `''` 时它**既不是** `null`/`undefined`（不进清除分支），**又找不到** key 为 `''` 的节点（不进设置分支）→ 直接掉进"什么都不做"，旧高亮原样留着。表现是"清除了选中，描边没了、列表里那一行还亮着"——一半生效一半没生效，很容易以为是自己的逻辑写错。
**修法**：在绑定处把空值映射成 `null`（`:current-node-key="selectedId || null"`，`null` 对非必填 prop 不触发类型警告），内部 store 继续用 `''` 表示"无选中"。

【通用教训】**"用 `''` 表示没有"是应用层的常见约定，但第三方组件库往往只认 `null`/`undefined`**，两侧语义不一致时**不会报错**，只会静默不生效。适用范围：所有"受控 key / 受控值"型组件（树/表格的 current key、选择器的 modelValue 等）。
**排查手法**：这类问题的特征是"我传了值但组件没反应"，此时**读库源码里那个 setter 的空值分支**比猜快得多 —— 本例从 `isPropAbsent(key)` 与 `if (node)` 两行就能确定 `''` 会掉进空档。顺带：添加"清空"能力时，务必同时验证**组件内部高亮/选中态**与**外部业务状态**是否一起被清掉，只验一头会漏掉这种半生效缺陷。
- [2026-10-03 16:51] [经验教训] 离线应用选编译期图标方案；图标名要先批量核对（Material Symbols 与 Material Icons 命名不同）；窄容器用纯图标+tooltip — model-viewer 引入图标库（Iconify）时确认的可复用结论：

【1｜选型：离线桌面应用必须用编译期方案】三种做法对比：① `@iconify/vue` + 在线 API —— 运行时向 Iconify 服务器取 SVG，**离线直接不可用**；② `@iconify/vue` + `addCollection(整集)` —— 离线可以，但要把整集（Material Symbols 数千个）打进包；③ **`unplugin-icons` + `@iconify-json/<集名>`（采用）** —— `~icons/<集>/<名>` 在编译期编译成 Vue 组件，只打包真正 import 的图标。**实测：几十处图标总共只增加 6KB**（对比 ② 的量级差距）。配置只有 vite 插件一行。
**适用范围**：任何"必须离线"的前端（Tauri/Electron/内网部署）选图标方案时，先排除一切运行时按需拉取的方案。

【2｜图标名必须**先批量核对**，不要逐个等构建报错】Material Symbols 与旧的 Material Icons **命名并不完全一致**（例：`highlight_off` 是旧名，Material Symbols 里没有 `highlight-off`，最接近的语义等价名是 `deselect`）。而 `pnpm build` 一次**只报第一个**缺失项 —— 逐个试就是多轮往返。
**做法**：动手前把要用的名字一次性对着图标集的数据文件核对（本项目即 `node_modules/@iconify-json/<集>/icons.json` 的 `icons` + `aliases` 键），缺失的先改成等价名再写代码。

【3｜窄容器里「图标 + 文字」会溢出，纯图标反而更省空间】侧栏仅 340px、表格操作列 152px 这类宽度敏感处，加图标会直接把按钮挤出去（与"长模型名挤掉操作按钮"是同一类问题）。**做法：改用纯图标按钮 + tooltip** —— 比原来的纯文字更省空间，可发现性由 tooltip 兜底。空间充足处（工具栏、面板底部）仍用「图标 + 文字」，不牺牲可读性。**前提**：纯图标按钮必须逐个配 tooltip，否则等于把可读性换成了猜谜。

【4｜顺手统一历史写法】同一界面里不要并存两套图标来源。本项目动画条的播放/暂停/停止原本是手写的内联 SVG，引入图标库后一并换掉 —— 否则"两套视觉语言"会长期漂移。
- [2026-10-03 16:54] [经验教训] "刻意的默认值 + 多个调用点"会让同类操作行为不一致：默认值越安全，漏传越隐蔽（须主动审计调用点） — model-viewer 暴露的一类缺陷模式：**"刻意的默认值 + 多个调用点" 会导致同类操作行为不一致**。

【具体案例】`ViewerEngine.fitToObject(object, { animate = false })` 的默认值 `false` 是**有意**的 —— 加载模型、重新摆放、尺寸变化这些程序化路径必须立刻到位，不能有过渡。但正因为默认值被"设计成安全的"，每个**用户主动**的视角跳转调用点都必须**显式**传 `animate: true`，而实际只有「切换视图预设 / 重置视图」（走 `setViewPreset`）传了：
- 层级树「聚焦」→ 漏传 → 瞬移（本轮修掉）
- 工具栏「适配视图」/ `F` 键 → 漏传 → 仍瞬移（**未修，待定**）
- 「重置视图」/ `R` 键 → 有动画
结果同一个工具栏里两个按钮"一个跳、一个滑"，而这种不一致**没有任何测试或报错会提示**。

【可复用做法】当某个默认值是为了保护某类调用者而**刻意**设定的（代码里通常有一句"默认 X，因为这边的场景需要 Y"的注释），就要把它当成一个**审计信号**：显式列出所有调用点，逐个确认"它属于哪一类、该不该显式覆盖"。默认值越"安全"，漏传的代价就越隐蔽 —— 因为程序不会崩，只是行为悄悄不对。

【适用范围】任何"默认值 + 多入口"的 API：动画开关、副作用开关（是否持久化 / 是否记录历史 / 是否触发重渲染）、权限或校验参数。**排查线索**：同一界面上同类操作表现不一致时，先怀疑"某处漏传了参数"，而不是"这个功能的实现有问题"。
- [2026-10-03 17:00] [经验教训] 换掉自带形态差异的控件时要多重信号补偿可辨性；状态色优先用组件库的 type 而非自定义 CSS（避免特异性之争） — model-viewer 换控件时确认的两条可复用结论：

【1｜把"自带形态差异"的控件换成"没有形态差异"的控件，必须主动补偿状态可辨性】`el-switch` 的开关位置本身就表达状态，而图标按钮没有这层信息 —— 换过去后如果只换个图标形状，隐藏态的辨识度会明显下降。**做法：用多个互不依赖的信号叠加**。本项目用了三重：图标形状（实心眼睛 / 划掉的眼睛）+ 按钮颜色（用 `type` 区分）+ 相邻文本的既有样式（节点名删除线 + 变灰）。
**适用范围**：switch → 图标按钮、复选 → 开关、标签页 → 下拉 等任何"换控件"的改造。**检查方法**：换完问一句"不看交互、只扫一眼，能分清这两个状态吗"。

【2｜表达状态优先用组件库的 `type`/`variant`，不要自定义 CSS 去覆盖它的颜色】自定义 class 想改按钮颜色时，会与 Element Plus 的 `.el-button.is-text` 这类选择器**特异性打平甚至更低**，于是要么靠加载顺序碰运气、要么被迫加 `!important` 或堆选择器 —— 都是味道很差的修法。**改用组件自己的属性**（`:type="visible ? 'default' : 'info'"`）则：① 符合项目"复用 Element Plus 组件"的规范；② 颜色跟随主题变量自动适配明暗；③ 不必和库的样式特异性较劲。
**适用范围**：任何基于组件库的主题色/状态色表达（按钮类型、标签类型、文字层级）。**例外**：库没有对应属性可表达时才回退到自定义样式，此时用足够特异性的选择器并写清理由。
- [2026-10-03 17:57] [经验教训] 对"我没改过"的配置文件要**先验证再排除**（回退 .nvmrc 曾弄坏工具链）；git push 的放宽前提随会话策略变化 — model-viewer 项目里确认的两条操作经验（第 1 条是**修正过的结论**，含一次实际踩坑）：

【1｜对"我没改过"的配置文件：先验证，再决定排除，别只凭推理回退】
**踩坑经过**：提交前暂存时发现 `.nvmrc` 从 `22.22.1` 被改成 `22.23.3`（恰好等于当前机器的 node 版本），我据"项目内没有 `.npmrc` 也没有 pnpm 的 node 版本配置 + 我没动过它"判定为环境写入的无关改动，`git checkout` 回退并把它排除出提交 —— **结果回退后测试与构建全部失败**：`Node.js v22.22.1 is not installed or cannot be found`。因为 node 的版本包装器会按 `.nvmrc` 去找对应版本，而本机只装了 22.23.3。**那个改动是环境有意同步、必须保留的**，随后恢复并单独提交（`chore: 同步 .nvmrc 到当前 node 版本`）。
**修正后的做法**：① 先 `git diff <file>` 看内容；② 对**可能是环境必需**的配置文件（`.nvmrc`、`.tool-versions`、锁文件、`package.json` 的 engines 等）**先回退、立刻跑一次基线命令**（测试或构建），用结果判断 —— 失败即说明它是必需的，改回来并如实提交；③ 只有确认回退无副作用才排除；④ 无论哪种处理，都在汇报里说明。
**判断线索（当时推反的那一条）**："新值恰好等于当前环境的版本"**不是**"意外写入"的证据，反而很可能是"环境为了匹配运行时而同步"的证据。
**适用范围**：任何"批量暂存再提交"的流程，尤其仓库里存在由工具维护的文件（版本声明、记忆文件、锁文件）。

【2｜`git push` 的放宽前提随会话策略变化，先看当前策略再决定要不要请求】
本项目 push 走 ssh 会被 `sh.exe` 包装，在**受限沙箱**下报 `couldn't create signal pipe, Win32 error 5` 而失败，此前需 `sandbox_permissions: danger-full-access` 重试。但当会话文件策略**已经是 danger-full-access** 时，直接 `git push` 即可成功，**不需要也不应再请求升级**（若审批策略是 never，这类请求会被自动拒绝）。
**做法**：push 前先看运行时上下文里的 file policy；用 `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 预设选项避免交互卡住；成功后核对 `git status -sb` 显示 `main...origin/main` 无 ahead/behind。
**适用范围**：本机（Windows + DSH 沙箱）的 git 远端操作；纯本地 git 命令（add/commit/log/status）从来不需要放宽。
- [2026-10-05 09:10] [经验教训] Tauri 无安装目录名配置项：目录与安装包名都来自 productName（installMode 默认 currentUser）；NSIS 向导语言默认仅英文 — model-viewer 打包中文路径的调研结论（**已核对本地 `node_modules/@tauri-apps/cli/config.schema.json`，非凭印象；改动尚未实施，等用户选方案**）。

【1｜Tauri 没有"安装目录名"或"安装包文件名"的配置项】`NsisConfig` 的全部可配项只有：`template, headerImage, sidebarImage, installerIcon, uninstallerIcon, uninstallerHeaderImage, installMode, languages, customLanguageFiles, displayLanguageSelector, compression, startMenuFolder, installerHooks, minimumWebview2Version`。顶层另有 `mainBinaryName`，但它**只改 exe 文件名**，不影响安装目录。

【2｜两个中文都来自同一个字段】`productName`（当前 `三维模型查看器`）决定：① 安装包文件名 `三维模型查看器_0.1.0_x64-setup.exe`；② 安装目录名。另注 `installMode` **默认 `currentUser`**，所以实际装到 `%LOCALAPPDATA%\三维模型查看器\`，**不是** Program Files；改成 `perMachine` 才会变 `C:\Program Files\三维模型查看器\`。

【3｜两条改法及取舍】
- **方案 A（推荐）**：`productName` 改成 ASCII（如 `ModelViewer`）→ 安装包名与目录一并变英文。`app.windows[].title` 独立控制窗口标题，可保持中文不变。**代价**：开始菜单快捷方式名、以及「设置 → 应用 → 已安装的应用」里的显示名都跟着变英文；`startMenuFolder` 只能把快捷方式放进一个中文**文件夹**（多一层），改不了快捷方式本身的名字。
- **方案 B**：只改目录、保留全部中文显示名 —— 用 `bundle.windows.nsis.template` 指向自定义 `installer.nsi`（从 Tauri 仓库对应版本复制，改 `InstallDir` 里的应用名）。**代价**：要跟随 Tauri 版本维护这份模板（官方模板变了得同步）。只在"显示名必须中文且目录必须英文"这个组合下才值得。

【4｜附带发现（可能更值得注意）】`bundle.windows.nsis.languages` **默认 `["English"]`** —— 当前**安装向导界面是英文的**。想改中文需显式配 `"languages": ["SimpChinese", "English"]`。

【5｜改 `productName` 的副作用】安装目录会变，旧的 `%LOCALAPPDATA%\三维模型查看器\` 会残留，需手动卸载一次；`identifier` 与数据目录（固定 `~/.model-viewer/app`）**不受影响**。

【待用户决定】① 改文件名、安装目录、还是两者；② 应用显示名能否变英文（这是选 A 还是 B 的唯一分界）；③ 是否顺手把安装向导语言改中文。
- [2026-10-05 09:38] [经验教训] 处理 HDR 素材：Pillow 读不了 RGBE；ImageMagick 必须 HDRI 构建；缩放禁用默认 Lanczos；用 mean/max 验证未截断 — 处理 Radiance HDR（.hdr / RGBE）图像素材时确认的六条结论，都在这轮实际踩过或验证过：

【1｜Pillow **不支持** Radiance HDR】`Image.registered_extensions()` 里没有任何 hdr 扩展名。bundled Python 只带 Pillow（无 OpenCV/imageio），所以**别指望用 Python 直接缩 HDR**。可行工具：**ImageMagick**（本机已装）、OpenCV、imageio。先查 `magick` 是否可用，比急着装依赖划算。

【2｜ImageMagick 必须是 **HDRI 构建**】用 `magick -version` 看是否为 `Q16-HDRI`。**普通 Q16 会把 HDR 的动态范围截断到整数**，环境贴图的高光直接毁掉。本项目机器上的是 `ImageMagick 7.1.2-31 Q16-HDRI` ✓。**适用范围**：任何浮点图像（.hdr/.exr，以及需要负值/超范围中间结果的合成）。

【3｜缩放 HDR **不要用 ImageMagick 的默认滤镜**】默认是 Lanczos，会产生 overshoot（负值 / 超亮），在环境贴图上表现为异常亮点。改用无 ringing 的滤镜：`-filter triangle`（本轮采用）或 `box`/`Mitchell`。

【4｜验证"动态范围没被截断"的方法】对比缩放前后的统计量：
`magick identify -format "%f mean=%[mean] max=%[max] min=%[min]\n" <原图> <结果>`
判据：**`max` 基本不变**即没截断（本轮两张图的 `max` 完全一致）；`mean` 轻微下降是降采样的正常平滑，不是问题；`max` 若掉到 1.0 量级则说明被归一化/截断了。

【5｜Windows 上的 `convert` 不是 ImageMagick】`C:\Windows\system32\convert.exe` 是 NTFS 磁盘转换工具，**同名易误用**。ImageMagick 7 的命令行是 **`magick`**。

【6｜尺寸用 `-resize WxH`，不要用 `WxH!`】`WxH` 是"装入该框、保持比例、只缩不放"——已是目标尺寸的图不会被放大，2:1 的等距柱状全景正好落成 1600×800。加 `!` 是强制拉伸，会破坏比例。另注：`-Y H +X W` 是 Radiance 头部的写法的**高在前**，读头部时别把宽高读反。
- [2026-10-05 09:57] [经验教训] 新增资源来源：处理流程相同而前提条件不同时，复用流程但分开类型；复用会暴露缓存键语义变化（测试抓住正是好事） — model-viewer 给"新增一种资源来源"确认的可复用设计模式（内置全景图接进环境贴图系统时验证）：

【1｜判据：处理流程相同、前提条件不同 → 复用流程，分开类型】内置贴图与用户导入的**后续处理完全一样**（读文件 → 登记纹理 → PMREM），但**前提条件不同**：内置是应用资源，不需要 asset 协议重新授权、也没有应用数据目录里的副本路径。
- 于是**流程复用**：只抽出变化的那一层 —— `resolveEnvironmentTextureUrl(environment)`（imported 取 `customHdrUrl`、builtin 按 id 推导），其余读取/登记/PMREM 一行不改；
- 但**类型不硬塞**：用独立的持久化字段 `builtinId`，而不是借 `customHdrUrl/customHdrPath` 造假数据。否则所有"按来源类型判断"的逻辑（如 `degradeStaleImportedEnvironment` 里"没有副本路径就退回渐变"）都会被迫加例外分支，越改越别扭。

【2｜复用会暴露一处"可见成本"，那是好事】因为两条来源共用同一条纹理缓存，`resolveEnvironmentPlan` 的缓存键前缀必须从 `imported|` 改成 `texture|`（否则键名与实际语义不符）。这**直接导致一个既有单测失败**——这正是想要的效果：测试抓住了"共用缓存"这个语义变化，迫使作者显式确认它。**不要为了让旧测试变绿而保留名不副实的键名。**

【3｜技术标识与用户可见名分层】随应用分发的静态文件用 **ASCII 文件名**（`stone-forest.hdr`），界面用清单里的**中文 label**（`石林`）。理由：文件名要经 URL/自定义协议层，非 ASCII 路径在这类环境里出过问题；而显示名完全可控，不该为技术限制牺牲可读性。清单里同时存 `id`（持久化用，改名等于破坏用户设置）与 `file`，职责分明。

【4｜体积换功能的决策必须先量化再问】这类"内置大资源"的功能，代价是安装包直接变大（本例 4.29 MB → 约 23 MB，约 5 倍）。做法：**先算出前后数字、给出"全部内置 / 精选几张 / 只做入口"的选项让用户选**，再动手 —— 而不是先实现完再说"顺便它变大了"。

**适用范围**：任何"给已有系统新增一种来源/后端/格式"的改造（导入 vs 内置、本地 vs 远端、程序化 vs 文件）。
- [2026-10-05 10:06] [经验教训] 不要把函数内部已知的中间结果做成布尔值参数交给调用方（会重复推导且静默失效）；测试要断言"传给依赖的中间输入" — model-viewer 修掉一个静默功能失效后提炼的 API 设计教训（是对 d5838c434600"复用流程、分开类型"的**实践补充**，不是替代）：

【1｜核心原则：纯函数内部已经算出的中间结果，不要以"算好的判断"（布尔值）形式再要求调用方提供】
案例：`resolveEnvironmentPlan(environment, { importedReady })` —— 它**内部**就会用 `resolveEnvironmentTextureUrl(environment)` 推出目标 URL，却把"这个 URL 的贴图登记了没有"做成布尔值参数丢给调用方。调用方看不到那个中间 URL，只能**自己重新推导一遍**；结果 `EnvironmentManager.apply` 里只写了 `environment.customHdrUrl`，而内置来源该字段为 `null` → 永远 `importedReady = false` → 每次都退化渐变，用户看到的就是"切了没反应"。
**修法**：把参数换成回调 `{ hasTexture: (url) => boolean }`，让纯函数用它自己算出的 URL 去问。收敛后"用哪个 URL 判断"只有一个答案，这类不一致在结构上消失。

【2｜识别信号】当你发现**调用方需要重复计算被调函数内部已知的东西**（重新解析同一个 URL、重新推导同一个默认值、重新统计同一个集合），就说明这个参数设计错了 —— 应该把回调（或原始输入）传进去，而不是把算好的结论传进去。**"把结论传给函数"看似更简单，实则把知识复制到了调用方。**

【3｜为什么这类 bug 是静默的】因为它走的是一条**合法的降级路径**：`importedReady=false` 是完全正常的状态（"贴图还没加载完"），函数据此正确退化为渐变、不抛错、不打日志。于是**配置错误伪装成了正常状态**。教训：**凡是"未准备好就降级"的设计，都要额外检查"判断自身是否可能永远为假"** —— 降级路径越优雅，它的失效越难察觉。

【4｜测试护栏的写法：断言"传给依赖的中间输入"，而不只是最终结果】本轮补的两条用例是照 bug 写的：① 内置来源必须拿**推导出的** URL 去查询（断言回调收到的参数匹配 `/hdr/mountain.hdr$/`），而不是那个不存在的 `customHdrUrl`；② 推不出 URL 时**不应发起查询**（避免拿 `null` 去问）。只看 `kind`/`cacheKey` 的断言**测不出**这个 bug（退化后返回的也是合法值）；**必须断言"它用什么输入去问了谁"**。

**适用范围**：任何"把状态/结论作为参数传给纯函数或工具函数"的地方，典型是缓存命中判断、能力探测结果、开关状态、依赖是否就绪。
- [2026-10-05 10:16] [经验教训] 修"重复推导"bug 必须 grep 全部同类用法；three 的 scene.environment 对 Standard/Lambert/Phong 生效；"效果弱"与"没生效"要用无关观察点二分 — model-viewer 修"内置环境贴图不生效"时得到的三条可复用结论（第 1 条是对上一轮 41cdae30ac22 的必要补充）：

【1｜修"重复推导"类 bug 时，必须 grep **全部**同类用法，而不是只修被发现的那一处】同一个文件里有两处犯同一个错：判断"贴图登记了没"用了 `environment.customHdrUrl`、取纹理也用了 `environment.customHdrUrl`。上一轮只修了前者并加了护栏，结果是**看起来修好了、功能却完全没生效**（后者把 `null` 传给生成函数，`scene.environment` 被设成 null）。用户反馈"还是不起作用"时才找到第二处。
**做法**：定位到"某字段被误用"之后，立刻 `grep <该字段名>` 扫全仓，逐处判定它该不该换成统一解析的结果；**不要修完一处就认为完事**。这类"同一根因多处实例"的缺陷在重构（尤其"新增一种类型/来源"）时特别常见。

【2｜three 的 `scene.environment` 对哪些材质生效（查源码确认，别凭印象）】`WebGLRenderer.js:2173`：
```js
materialProperties.environment = ( material.isMeshStandardMaterial || material.isMeshLambertMaterial || material.isMeshPhongMaterial ) ? scene.environment : null;
```
即 **Standard / Lambert / Phong 都自动生效**；`MeshBasicMaterial` / `MeshNormalMaterial` / `LineBasicMaterial` **不生效**。
**差点出错**：我原本准备答复"FBX 的 Phong 材质不支持 scene.environment"，查了源码才发现是错的（Phong 支持）。**"某功能对哪些类型/变体生效"属于框架能力边界，必须读源码或官方实现，不能凭印象**（本项目已因此栽过不止一次）。

【3｜"效果弱"与"完全没生效"必须分开判断 —— 找一个与可变因素无关的观察点做二分】用户说"感觉不起作用"时，先别急着修：本例里既可能是 bug（链路断），也可能是**物理上就弱**（默认黏土材质 `metalness: 0.1 / roughness: 0.65`，环境贴图只贡献柔和间接光，几乎没有可见反射）。
**判别手法**：挑一个**绕开所有可变因素**的观察点来二分 —— 这里就是"**把背景设为环境贴图**"：它直接显示全景图本身，与模型材质、金属度、着色模式全都无关。若这一步能看到图 → 链路是通的，剩下的只是"效果强弱"问题；若看不到 → 才是链路/资源问题。**给用户排查建议时，优先给这种"一次就能分出方向"的验证步骤**，而不是罗列一堆可能原因。

【适用范围】第 1 条适用于任何缺陷修复与重构；第 2 条适用于 three 材质与环境贴图相关的判断；第 3 条适用于任何"用户报告某功能没效果"的场景（渲染、动画、样式、快捷键）。
- [2026-10-05 10:26] [经验教训] "偶发"先查竞态；异步路径上不要用提前 return 跳过状态同步；判定异步结果要比对"请求目标 vs 当前目标"；修好一层会露出下一层 — model-viewer 修掉一次"偶发切换失效"后提炼的四条可复用结论（异步竞态通用，不限于本项目）：

【1｜"偶发"这个词本身就是线索：先按竞态查】**只在某些时机出问题、慢操作永远复现不了**，几乎总是竞态，而不是逻辑错误。本项目案例：用户连着切两张环境贴图 → 偶尔界面停在旧图上；**只要每张都等加载完再切，就永远复现不出来**。所以复现步骤要写"不等加载完就切下一张"。
**适用范围**：任何"异步加载 + 用户可连续操作"的功能（图片/模型/路由/搜索建议/切换主题）。

【2｜在异步路径上，不要用"提前 return"跳过状态同步】反面案例：调用方为了"等文件读完再应用"，在需要读文件时**直接 `return`、不更新引擎状态** —— 结果是**被调用方持有的状态停留在旧值**；等异步完成时，它拿旧状态去套用，于是**后完成的旧请求覆盖了用户最新的意图**。
**正确做法**：无论要不要异步加载，**先把当前状态同步下去**（未就绪时走降级路径），等资源好了再由内部切过去。状态同步不该是"等条件满足才做"的事。

【3｜判断"异步结果是否还该应用"，必须比对"请求时的目标 vs 当前的目标"】不能相信"谁最后完成谁赢"（那正是"晚期旧请求覆盖新选择"）。做法：应用前用当前状态重新解析出目标，与本次结果比对，不一致就**只缓存不应用**（缓存总是有益的 —— 下次切回来即命中，不浪费这次读取）。
**实现建议**：把这个判定抽成**纯函数**（本项目即 `shouldApplyLoadedTexture(currentEnvironment, loadedUrl)`），因为它是这条竞态唯一可单测的表达形式；否则只能靠人工快速点击复现。

【4｜修好一层缺陷后，要预期下一层会露出来】本例的时序缺陷**一直存在**，只是在"内置贴图完全不生效"那个 bug 修好之前，根本走不到"切换"这一步，所以无从暴露。**排查时不要把"刚修过的地方又出问题"当作修复无效** —— 先确认这次的失败模式是否与上次不同（这次是"多数正常偶尔失败"，上次是"从不生效"），往往说明修对了、只是更上层的缺陷现形了。
- [2026-10-05 10:37] [经验教训] 弃用类可能只是新类的薄包装（读源码再换）；"本该出现的警告没出现"是强诊断信号；动态 import 路径构建不校验需单独验 — 处理"上游弃用警告"时确认的四条可复用结论：

【1｜遇到弃用警告，先读被弃用的那个类本身，再决定替换风险】three 的常见做法是**保留旧名作为新类的薄包装**，只在构造函数打一条警告。本例 `RGBELoader` 全文就是 `class RGBELoader extends HDRLoader { constructor(m){ console.warn(...); super(m) } }` —— 唯一区别是那条警告，所以替换**行为完全一致、零风险**。（若旧类里还有真正的实现差异，就必须逐项比对 API 后再换。）
**适用范围**：任何库的 `@deprecated` 类/函数/参数。**别凭"名字变了"就假设行为也变了**，也别因为"有警告"就以为要大改。

【2｜"本该出现的日志/警告却没有出现"是强诊断信号：说明那段代码路径从未被执行】本例最有用的一条观察：`RGBELoader has been deprecated` 这条警告**此前一直没出现**，而它出现的时机恰好是——修好前面两个 bug、内置贴图**第一次真正开始加载**之后。于是这条警告反而成了"链路已通"的证据。
**用法**：排查"功能没反应"时，可以主动问一句"这条路径上应该有什么日志/警告/网络请求？它出现了吗？"；**没有出现**往往比出现更能定位问题（说明根本没走到那里）。**适用范围**：渲染管线、异步加载、事件回调等一切"静默执行"的路径。

【3｜跟随弃用时顺手检查兄弟模块，不要只改被报的那一个】同一个文件里 `EXRLoader` 与被弃用的 `RGBELoader` 是并列分支，替换时顺手确认了 `EXRLoader` **没有**弃用（它唯一那条 `console.warn` 是"跳过未知头部格式"的正常运行时提示，不是弃用）。**只修控制台报出来的那一个，会留下同类问题下次再报一遍**。

【4｜动态 `import()` 的路径不会被构建静态校验，必须单独验证】本项目大量用 `await import('three/addons/loaders/xxx.js')` 做按需加载，而打包器**不会**（也无法）静态检查这类路径 —— 写错文件名时 `pnpm build` 照样成功，只在运行到那一行才失败。**做法**：改完用 `node -e "import('three/addons/loaders/HDRLoader.js').then(m => console.log(Object.keys(m)))"` 直接验一次路径与导出名。
- [2026-10-05 14:33] [经验教训] 加 .gitignore 规则要双向验证（目标被忽略 + 相似路径未误伤），用 git check-ignore -v 看命中规则；相似命名是误伤高发区 — 给 `.gitignore` 加规则时的可复用手法（本轮通过 `assets/hdr/` 与 `public/hdr/` 这对高危相似路径验证）：

【1｜加完规则必须**双向验证**：目标确实被忽略 + 相邻相似路径没被误伤】只验证"目标不出现了"是不够的 —— Git 的忽略是模式匹配，**容易连带命中你没打算忽略的路径**，而这类错误是**静默**的：文件从 `git status` 里消失、看起来"干净了"，直到很久以后"产物里少东西"（本例会是"安装包里没有环境贴图"）才暴露。
**验证命令**（两条都要跑）：
- 目标：`git check-ignore -v assets/hdr/` → 输出 `.gitignore:33:assets/hdr/  assets/hdr/`（**带规则行号**，能确认是哪条命中）
- 相邻：`git check-ignore -v public/hdr/studio-1.hdr` → **应无输出且退出码为 1**（= 未被忽略）。用 `if ($LASTEXITCODE -ne 0)` 判成功，别把"无输出"当命令失败。

【2｜相似命名是误伤高发区，规则要写得更精确】本例 `assets/hdr/`（原始素材，119 MB，该忽略）与 `public/hdr/`（应用内置资源，22 MB，**必须入库**）名字只差一级目录。做法：
- 规则用 **`assets/hdr/`**（带前导路径 + **结尾斜杠**）：斜杠把它锚定到 `.gitignore` 所在目录且只匹配目录，避免 `**/assets/hdr` 这类宽松写法；
- **在 `.gitignore` 里写注释说明为什么不能忽略那条相似路径** —— 忽略文件的维护者往往不是作者，一句注释能挡住一次误操作。

【3｜"忽略掉了本该入库的东西"属于最难自查的一类错误】因为它不报错、不影响本地运行（文件还在磁盘上），只影响**别人 clone 之后的仓库**与**打包产物**。所以：① 对"只差一级目录/只差后缀"的路径组格外小心；② 用 `git status` 之外的手段（`check-ignore`）确认；③ 提交前顺带看一眼 `git status` 里"该出现的新目录出现了没有"（本例 `?? public/hdr/` 必须出现）。

**适用范围**：任何 `.gitignore` / `.dockerignore` / `.npmignore` / 打包排除清单的修改。
- [2026-10-14 11:09] [经验教训] 回归竞态修复时：最终状态是主判据，防护日志只是旁证，没打印不能判失败 — 验证"异步竞态防护"是否有效时，**以最终状态为主判据，防护日志只能当旁证**——日志没打印不能判失败。

【适用场景】修完竞态后回归：代码里加了一条"晚到结果被丢弃"的日志（如 model-viewer 的 `环境贴图已就绪但用户已切换，暂不应用`），验证时想靠"日志有没有出现"证明防护生效。

【为什么不能只看日志】这类日志的触发条件是"旧请求**确实晚于**用户的下一次切换才完成"，它取决于文件加载耗时与用户手速的**相对关系**，不是每次连切都必然发生：切得不够快、或缓存已命中，旧请求就先完成了，走的是正常路径，不打印任何日志而结果同样正确。

【正确判据】主证据 = **最终状态是否与"最后一次操作"一致**（model-viewer 实例：连切多张内置全景图，背景最终停在最后选中那张 → 通过）。启用条件也要写清：必须**不等加载完成就连切**，每张都等加载完再切则永远无法触发（这正是当初"慢操作复现不出来"的原因）。

【衍生的诊断价值】反过来，若日志出现了、最终状态却仍是旧的，那才是真缺陷——说明判定逻辑（请求目标 vs 当前目标）写错了。
- [2026-10-14 11:18] [经验教训] Windows"类型"列文本=ProgID默认值，对应Tauri的 description 字段（不是 name）；改配置不等于改已安装环境 — Windows 资源管理器"类型"列的文本来自**注册表 ProgID 的默认值**，在 Tauri 项目里由 `bundle.fileAssociations[].description` 生成——定位这类"显示文本不对"的问题，先分清 Tauri 的 `name` 与 `description` 两个字段，别混淆。

【两条可复用结论】
1. **字段分工**：`description` = Windows-only，正是资源管理器 `Type` 列文本；`name` = macOS `CFBundleTypeName` + Windows 上的 **ProgID 键名**。因此"只想改显示文本"时**只改 `description`**：ProgID 键名不变，不产生需要手动清理的注册表残留键（对比改 `productName` 会留下旧 ProgID/安装目录残留）。权威依据在 `node_modules/@tauri-apps/cli/config.schema.json` 的 `FileAssociation` 定义里，读它比猜快。
2. **改配置 ≠ 改已安装环境**：文件关联由**安装器**写注册表，改完 `tauri.conf.json` 对当前已安装版本**毫无影响**，必须重新打包安装才刷新。所以验证分两层——配置层可用 `cargo test`（tauri-build 解析 conf，等于编译期校验）确认合法；生效层只能等装包。

【无需提权的取证手法】用只读方式查 `HKCU:\Software\Classes\<ProgID>` 即可看到实际显示的描述、`shell\open\command`、`DefaultIcon`，以及各扩展名指向哪个 ProgID —— 据此判断"是 ProGID 名还是默认值供给显示"，再决定改哪个字段，避免盲改。

【环境约束（本轮实测）】沙箱 read-only 模式下，pwsh 处于 ConstrainedLanguage：[pscustomobject]、.NET 静态方法、COM 均不可用，取中文字符串会显示乱码——**用字符码（如「三维」=19977,22411；全角括号=65288/65289）判断内容**，比读乱码可靠。
- [2026-10-14 11:26] [经验教训] 可选链消费的回调漏接是静默失败："操作时能动、运行时不动"指向常驻链路断裂；用三集合差集找全 + 源码扫描守卫（附反向验证） — 「回调经 options 传入、用 `this.onXxx?.()` 可选链消费」的架构里，**漏接一个回调是静默失败**——可选链正是掩盖它的元凶。

【1｜症状分辨：功能"完全失效"但"某些操作下又正常"，要去找那条没死的路径】model-viewer 案例：播放动画时时间轴不动，但**点击/拖动时时间轴能动**。原因是 UI 有两条更新路径：① 每帧回写（`onAnimationTick`，已断）② 操作后**用返回值**回写（`emitAnimationState()` 的返回 → `applyAnimationResult`，仍通）。所以"操作时能动、运行时不动"这种反差，直接指向"常驻链路断了、离散链路还活着"。别被"能动"误导成"功能没坏"。

【2｜修"漏接"类 bug 必须全量对照，而不是只补被发现的那一处】把这个类别的两个集合列全再求差集：**消费方**（grep `this\.on[A-Z]\w*\?\.\(`）与**供给方**（grep `this\.on[A-Z]\w*\s*=\s*options\.`），再加第三个集合**传入方**（组件里传给构造函数的 `onXxx:`）。三集合两两求差就能一次找全 —— 本例构造函数接了 onFps/onContextLost/onRenderError 却漏 onAnimationTick，只补一处即可，但**必须靠全量对照才能确认"只此一处"**。

【3｜`?.()` 的代价：把"接线错误"降级成"无错误"】可选链适合"调用方可能没提供"，但**不适合**"组件一定会提供、只是忘了接线"（本例 ModelCanvas 一定会传）。此时静默失败比崩溃更难查——建议在新增任何回调时，同时加一条"三集合包含关系"的守卫测试。

【4｜无法实例化的模块，用源码扫描做守卫测试】本项目 vitest 为 `node` 环境（无 WebGL），引擎无法实例化。可行的替代：读源文件 + 正则抽取上述三集合，断言包含关系。**必须做反向验证**（临时撤掉修复，确认测试变红）——否则守卫可能空转（例如正则没匹配到任何东西，测试照样绿）。本例撤掉修复后 2 例变红，证明守卫真的能抓。
- [2026-10-14 11:34] [经验教训] PowerShell 下 git commit -m 传含引号的长中文信息会误报 pathspec；改用 git commit -F 文件 — 在 Windows + PowerShell 下用 `git commit -m` 传**含引号的长中文提交信息会失败**，且报错极具误导性。

【现象】`git commit -m "...描述的文本来自注册表 ProgID..."`（内嵌中文引号「」""）→ 报 `error: pathspec '类型列显示的文本来自注册表 ProgID 的默认值，在 Tauri 里由' did not match any file(s) known to git`。原因：PowerShell 把信息里的引号当成**结束/开始引号**，于是后半截被当作路径参数交给 git，git 就按 pathspec 解析。注意报错说的是"路径不存在"，**完全看不出是引号问题**，容易误判成"暂存区状态不对"。

【可复用做法】长中文 + 含引号的提交信息，**写成临时文件后用 `git commit -F <文件>`**（消息文件放 `.git/` 下避免污染工作区，提交完删除）。短信息、无引号时 `-m` 才安全。

【本次拆分提交的配套手法】同一文件跨两个主题时按 hunk 拆：`git checkout -- <文件>` 整体还原到 HEAD，再按主题逐行重新写入、分别 `git add`；用 `git show <commit> -- <文件>` 与 `git diff --cached -- <文件>` 核对两个提交各只含自己那一行。**不要因为"文件级交叉"就放弃拆分——hunk 级交叉能拆干净。**
- [2026-12-04 17:10] [经验教训] 整理参考代码包的经验：保持原目录结构 + 注明依赖边界 — 把代码整理成"提交给另一个 agent 复用"的参考包时：① 按原目录结构复制，import 路径才不会破坏，README 里给文件清单+职责表；② 明确标注依赖边界——哪些文件依赖本项目特有层（如 storage/error-messages）、哪些仅作接线参考（依赖未包含模块），避免接收方误以为可直接运行；③ 提示词与代码放同一文件夹，agent 先读提示词再读实现；④ three 版本差异要提醒（OutputPass 需 r152+、HDRLoader r180+ 替代 RGBELoader）。
- [2026-12-09 15:26] [经验教训] "还有哪些没完成"的体检方法：承诺条款转 grep 词、记忆项回代码复核、文档用 git 对账 — 给 model-viewer（或同类 Tauri+Vue+three 项目）做"还有哪些没完成"的体检时，这套判据可复用：

【1｜"文档说了"不等于"代码做了"：承诺类条款要 grep 关键词实证】本项目最靠得住的线索不是 TODO 注释（全项目 src 与 src-tauri 里 TODO/FIXME **零匹配**），而是设计文档里写成**承诺**的句子。做法：把 §8 边界情况表、§5.x 接口契约、里程碑表里的动词短语变成 grep 词（如 `warnFileSizeMB`、`scan_supported_files`、`授权该目录`），命中数为 0 即缺口。本轮 4 个代码缺口全部靠这种方式挖出来，纯读文档看不出来。

【2｜"已记录为待办"的项要回到代码复核，不能信记忆】PROJECT_MEMORY 里挂着"ModelInfoPanel/DisplayPanel 尚缺 flex-shrink"，我没有直接采信，而是逐面板比对四件套（height:100% / overflow-y:auto / max-height 兜底 / `> * {flex-shrink:0}`），结论确实是缺——**记忆记载 + 代码复核两步都要做**，否则可能报已经修好的旧账。

【3｜判断"缺 flex-shrink 会有什么后果"要看子元素是否有 overflow:hidden】不是所有缺 flex-shrink 的容器都会出问题，风险条件 = **固定高度 flex 列容器 + 子项自带 overflow:hidden**。本项目实测 `el-alert{overflow:hidden}`、`el-card{overflow:hidden}`（从 `node_modules/element-plus/dist/index.css` 里查证），所以这两个面板风险成立；若子项只是纯文本则不会静默裁切。

【4｜文档"待用户决定"的条目会随时间自行过期，要拿 git 历史对账】§45.6 说 assets/hdr 未被跟踪、等确认加 .gitignore，实测 `.gitignore:33` 已有该规则，且与文档同属提交 b4bda58——**同一次提交里既做了又写了"还没做"**。查法：`git show <commit> --stat` + `git check-ignore -v <path>` 双向确认，别只看文档文字。

【5｜改名类变更会连带过期一批文档引用】productName 改 ASCII 后，文档与 README 里的安装包路径/体积共 4 处过期（`三维模型查看器_0.1.0_x64-setup.exe` → `ModelViewer_0.1.0_x64-setup.exe`，4.3/5.72 MiB → 16.26 MB）。可复用检查项：**凡是"具体产物文件名 + 体积"写进文档的地方，改名或加内置资源后都要重扫**。

【6｜验证基线先跑再下结论】本轮先跑 pnpm test / cargo test / diagnose-sfc / pnpm build 四项全绿，才敢说"不是坏了而是没做"。注意环境约束：vitest 与 vite build 在受限沙箱下 `spawn EPERM`（esbuild 启动子进程被拒），需 danger-full-access；受限沙箱下只能跑纯 node 脚本（如 diagnose-sfc.cjs）。

【适用范围】任何"接手旧项目/阶段性体检"的清点任务；不适用于只需回答单一 bug 的场景。
- [2026-12-09 15:39] [经验教训] 异步编排里的"换手"必须晚于"确认要换"；守卫测试要断言顺序与分支归属并做反向验证 — 在前端编排层修「资源生命周期」类缺陷时确认的可复用判据（model-viewer 的 `openFromSources` 换手顺序那次）：

【1｜"换手"必须晚于"确认要换"】持有资源的句柄（blob URL、file handle、连接、订阅）切换时，正确顺序是：
```
const ok = await 真正开始的操作()   // 返回"是否真的开始了"
if (!ok) { 释放新句柄; return }      // 旧句柄与当前状态原样保留
旧句柄的引用 = ok ? 旧句柄 : (不换)
currentHandle = 新句柄; 旧句柄.release()
```
**反面写法**（本项目踩过的）：`currentHandle = 新句柄` 写在 `await` 之前，随后无条件 `旧句柄.dispose()` —— 一旦被 await 的操作提前返回（用户取消、前置校验失败），旧资源照样被释放，而界面还在用它。
**识别信号**：看到一个 `await` 两侧夹着"换手"与"释放旧资源"，就要问"如果 await 的这条路径提前 return 会怎样"。这类"提前 return 分支"往往不是错误路径（用户取消、未就绪），所以平时手工测试根本碰不到。

【2｜把"是否真的开始"做成返回值，而不是让调用方猜】让 `openSource` 返回 `boolean`（true = 这次操作确实开始了），调用方据此决定后续动作。**不要**让调用方自己判断（比如比对 `model.status`），那是把内部知识复制出去 —— 与本项目既有教训"不要把函数内部已知的中间结果做成参数交给调用方"同源。

【3｜"失败/取消"与"没开始"是两回事】加载失败、加载被取消，**都算"开始了"**（该换的手必须继续换、该释放的旧资源要继续释放）；只有"根本没进入流程"（引擎未就绪、用户在确认框点取消）才算没开始。混淆这两者会导致要么资源泄漏、要么旧模型被误释放。

【4｜守卫测试要断言"顺序"与"分支归属"，不要断言返回值】这类缺陷的返回值在两种写法下都可能正确（只测返回值测不出来）。有效做法：读源码、剥掉注释，断言
- `确认调用` 的位置 **在** `beginLoading` **之前**；
- `currentHandle = handle` 的位置 **在** `const started = await openSource()` **之后**；
- `!started` 分支体内**包含**新句柄的 dispose、**不包含**旧句柄的 dispose。

【5｜守卫必须做反向验证，否则可能空转】把修复临时改回旧写法，确认**精确的那几条**用例变红，再还原复绿。本轮撤掉修复后红 2 例，证明守卫真的能抓。（这是本项目既有惯例，`ViewerEngine.wiring.test.js` 那次也是靠它。）

【6｜断言含数字文案时要用足够长的上下文】本轮两次踩到子串包含：`expect(msg).not.toContain('0 MB')` 被 `300.0 MB` 命中；改成 `'0 MB 的提醒阈值'` 又被 `200 MB 的提醒阈值` 命中（"200"末尾就是"0"）。**做法**：断言包含完整的语义短语（`超过 200 MB 的提醒阈值`）而不是裸数字片段。

【适用范围】任何持有资源句柄的异步编排（打开文件、上传、订阅、连接池、缓存切换）；`[4][5]` 适用于无 WebGL/DOM 的纯 Node 测试环境里验证编排逻辑。
- [2026-12-09 15:45] [经验教训] 源码扫描守卫：断言位置要限定在函数体内，并用反向验证确认不是空转 — 写"源码扫描守卫测试"（用正则断言源码结构，代替无法实例化的模块测试）时，本轮又踩到并解决的两类问题，补进本项目已验证的手法：

【1｜断言"某调用在某调用之后"必须限定在目标任务函数体内】
`CODE.search(/openFromSources\(/)` 找的是**全文件首次出现**。而 `openFromSources` 在文件前部的 `openPath`、`openViaDialog` 里也用过，于是"重开之后必须调用 openFromSources"这条断言拿到的是前一个位置，位置比较完全错乱，报出 `expected 5213 to be greater than 6588` 这种看似矛盾的结果。
**做法**：
```js
const body = CODE.slice(
  indexOfOrFail(/async function retryMissingResources/),   // 起点
  indexOfOrFail(/function fitView/),                        // 结束（下一个函数）
)
const a = body.search(/openModelAtPath\(model\.filePath\)/)
const b = body.search(/await openFromSources\(/)
expect(b).toBeGreaterThan(a)
```
**识别信号**：位置断言的结果与肉眼读代码的结论相反 —— 八成是 search 跨出了函数边界。

【2｜守卫要能抓住"看起来做了、其实没做"的坏实现】
本轮守卫真正锁住的两条，都不是"有没有调用"，而是**调用关系与分支归属**：
- 补授权失败时**不**继续重开（不能拿没权限的路径硬 load）→ 断言 `if (!result.granted) { ... return { granted: false } }` 这个块的存在；
- 必须真正重载（只补权限不重载 → 界面不会变好）→ 断言 `await openFromSources(...)` 的位置在 `openModelAtPath` **之后**。
**反向验证**：临时把实现改成"只补权限不重载"，确认**精确的那 1 条**变红，再还原复绿。不做反向验证的守卫有相当概率是空转（正则没匹配到任何东西、断言照样通过）。

【3｜"面板不得内联编排细节"可以用 not.toContain 断言】
`expect(PANEL_SOURCE).not.toContain('grantModelDirectory')` / `not.toContain('openModelAtPath')` —— 用来防止以后有人图省事把授权与加载链路复制进组件，与 composable 里的那份分叉。这类"否定式结构断言"成本极低，但能长期防止架构漂移。

【4｜这条守卫测试的文件依赖】`useModelOpen.wiring.test.js` 同时读取 `useModelOpen.js` 与 `ModelInfoPanel.vue` 的源码（`readFileSync` + `fileURLToPath(new URL(...))`）。跨文件断言"面板只发事件"时必须把两个文件都读进来，否则只能验证一半。

【适用范围】vitest 为 node 环境、目标模块依赖 WebGL/DOM/Element Plus 而无法实例化时的编排逻辑验证（本项目 `ViewerEngine.wiring.test.js` 是同一套手法的先例）。
- [2026-12-09 16:05] [经验教训] 用户交回的基准数据要先核对工具：三角面=1 这类自相矛盾值指向统计缺陷而非性能 — 处理"用户交回的基准/统计数据"时的判据（model-viewer 首份性能快照那次）：

【1｜先怀疑工具，再怀疑被测对象】用户贴回一份格式完整、字段齐全的数据时，第一反应不该是"分析这些数字"，而是**核对其中有没有自相矛盾的量**。本轮 `三角面=1｜drawCall=1` 就是那种一眼不对的值：任何真实模型都不可能 1 个三角面。顺藤摸瓜查出的是 three 的 `info.autoReset` 语义陷阱，而不是性能问题。**如果不核对就写进基准，后续所有"优化前后对比"都建立在错数据上。**

【2｜可复用的核对清单（看一份渲染性能数据时）】
- `三角面` 是否等于模型的真实面数？（不等于就是统计口径问题）
- `drawCall` 是否小到不可能？（1~5 次通常意味着只统计到了全屏 quad）
- 名称类字段（pass 名、通道名、模块名）是否是**可读字符串**？（压缩后的类名如 `Ml`/`e`/`jl` 说明靠了 `constructor.name`）
- 文档里承诺要打印的字段，实际打印了吗？（`getPerfSnapshot` 返回了 `shadow`，`formatPerfSnapshot` 却没输出）
- 计数型数据（FPS、累计帧）与"循环状态"是否自洽？

【3｜three 的 `info.autoReset`：多 render pass 场景必须手动管理】默认 `true`，且 three 在**每次 `render()` 开始时**重置——不是结束时。因此"一帧内调用多次 render"（后处理、多相机、shadow map）后，`info` 里只剩**最后一次**的数字。正确做法（three 文档原话）：`renderer.info.autoReset = false` + 在整帧开始处自己调 `info.reset()`。

【4｜`constructor.name` 永远不能用作展示名或持久化标识】生产构建会压缩类名。可靠做法：在**构造/组装时**写下稳定字符串（`pass.name = 'mv-postfx-xxx'`），或用一个 `Map<instance, label>` 旁挂；读取时"实例自身 name → 旁挂标签 → constructor.name"三级回退。**劣势侧证**：three 自带的 `RenderPass`/`ShaderPass`/`OutputPass` 都不设 `name`，所以内置 pass 必须由使用方补标签。

【5｜守卫类修复必须验产物，不能只跑单测】单测跑的是**未压缩源码**，`constructor.name` 在测试里天然正确，根本测不出生产环境的问题。做法：修复后 `pnpm build`，再 `Get-Content dist/assets/*.js -Raw` + `IndexOf` 抽取片段，确认关键字符串（如 `mv-postfx-`）在压缩后仍是字面量。

【6｜为让测试变绿而改断言，只在"语义确实变了"时成立】本轮把 `describe().passes` 的断言从 `['RenderPass','ShaderPass','OutputPass']` 改成 `['RenderPass','mv-postfx-saturation','OutputPass']` —— 这是"不再依赖 constructor.name"这一修复的**直接体现**，属于预期变化。判断标准：改动后的断言是否**更能描述正确行为**；若只是为了迁就实现，那就是在掩盖问题。

【适用范围】任何"用户/外部系统回传的基准数据、监控指标、统计报表"的首次接入；尤其当数据来源与测量工具是本项目自己写的代码时。
- [2026-12-09 16:14] [经验教训] 浏览器帧率基准四条判据：FPS 字段被 vsync 钳制、恒定偏移要能解释、选与面数无关的确定量、先确认通道真在跑 — 在浏览器 / WebGL 环境里采信"帧率"类数据时确认的四条判据（model-viewer 首次有效基准采集后提炼）：

【1｜`FPS` 字段几乎必然是 vsync 钳制值，不能用来比较优化效果】
本例四次快照 `FPS` **全是 75**，而用相邻快照的「累计帧差 ÷ 真实时间」算出的是 **81.0 / 76.0 / 74.7**。原因：渲染一帧的真实耗时低于刷新周期（约 13.3 ms @75Hz），`requestAnimationFrame` 被显示器刷新率节流，所以 **FPS 只在"掉到 vsync 以下"时才有信息量**。
**做法**：采集数据时**同时记录 `累计帧数` 与 `时间戳`**，用 `Δ帧 / Δ秒` 算真实吞吐；单看 `FPS` 会得出"优化前后都是 75、毫无变化"的错误结论。
**反过来说**：如果基线已经顶到 vsync，想量出优化收益必须**换更重的场景**（更大模型、开满重通道、拉高分辨率/像素比），否则天花板效应会淹没一切差异。

【2｜固定偏移的计数要能解释，否则会误判为泄漏或统计错误】
两档模型的 `三角面` 都恰好 = 真实面数 **+16**（100,368 / 399,634）。恒定偏移意味着**与模型无关的常驻场景对象**在贡献：本例是阴影接收面 `PlaneGeometry(1,1)`（2 面）+ 地面网格、坐标轴等辅助物。
**判据**：偏移**随模型规模变化** → 可能是模型处理问题（如 ghost/重复几何）；偏移**恒定** → 场景常驻开销，接受它，比对时看增量。**别把 +16 当成 bug 去查。**

【3｜跨版本比对要选"与面数无关的确定量"】本例 `drawCall=6`、`几何体=18`、`贴图=10` 在 10 万与 40 万面下完全一致（模型只是一块几何），这三项对"有没有引入多余的绘制"极其敏感，且不受 GPU 负载波动影响，是比 FPS 可靠得多的回归指标。

【4｜采集前先确认"要测的通道真的在跑"】本例 `效果通道=调色`，而 `defaultEnabled: true` 的 GTAO **没出现在生效 pass 里**。如果没核对就直接回填，会把"没开 GTAO 的帧率"当成"GTAO 默认开时的帧率"写进基准 —— 而这恰恰是设计文档里最关心的那笔固定开销。**做法**：回填前把「生效 pass / 效果通道」与"以为开着的配置"逐项对一遍，不一致就标为待确认，不要沉默地当成正常。

【适用范围】任何浏览器渲染（three.js / WebGL / Canvas）的性能基准；`[1][2]` 也适用于 vsync 钳制的原生游戏循环与 Electron/Tauri 桌面壳。
- [2026-12-09 16:25] [经验教训] 判断渲染特性是否生效：先查持久化库定性，"没生效"要分成用户关了/判恒等/真缺陷三类 — 判断"某个后处理/渲染特性到底有没有生效"时，本项目已验证的判据与取证路径（GTAO 那次）：

【1｜优先查持久化库，比读代码推测快且确定】
`~/.model-viewer/app/app.db` 是 SQLite，可用 Node 内置 `node:sqlite` 只读打开（Node 22 已有，无需装依赖）：
```js
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(path, { readOnly: true });
const rows = db.prepare('SELECT key, value, updated_at FROM viewer_settings').all();
```
关键表：`viewer_settings`（KV，值为 JSON 字符串，**注意要二次 `JSON.parse`**）、`recent_files`、`granted_dirs`；`lighting.state` 与 `postfx.channels` 都在 `viewer_settings` 里。
**这次一行就定了性**：`gtao enabled=false`，省掉了在所有源码里猜"为什么没跑"。

【2｜"没生效"要先分三类，别直接当 bug】
- **A 用户关了**（持久化里 enabled=false）→ 正常，不是 bug；
- **B 开着但被判恒等**（`isIdentity` 返回 true，如 intensity/strength = 0）→ 正常，管线主动跳过；
- **C 开着也不恒等却没跑** → 才是真缺陷。
本项目的身份判据都写在通道定义里（`postfx/*.js` 的 `isIdentity`），gtao/bloom 都是 `!(settings.X > 0)` 形式。

【3｜用快照两个字段交叉判断，不要只看一个】
- `生效 pass`（来自 `composer.passes` 过滤 `enabled !== false`）= **实际执行**；
- `效果通道`（来自 `describeChannels` 过滤 `enabled && !identity`）= **实际出效果**。
两者都出现才是"真的在跑"。只看 `生效 pass` 会把"强度为 0、白跑一趟"误判成生效。

【4｜持久化只在"变更时写入"，所以库时间戳可能落后于当前会话】
本项目 `postfx.channels` 的 `updated_at` 停在 `2026-11-26`，而快照采于 `12-09`。**内存状态与库可能不一致**，查库只能说明"上次保存的状态"。要去歧义：让用户**先动一下对应滑杆**触发一次写入，再采数据。

【5｜一次误导性的"库与快照矛盾"要如实保留为待确认】
本次库里 `bloom enabled=true strength=0.3`（不该被判恒等）却也没出现在快照 `效果通道` 里。按 [4] 的机制这可以解释（库落后），但**未核实**，因此记为待确认，不写成"已查明"。**不要把"能自圆其说的解释"当成"已验证的结论"。**

【适用范围】本项目所有"某功能是否真的在跑"的排查；`[1]` 的 node:sqlite 只读查库手法适用于任何 SQLite 状态文件；`[2][3]` 适用于任何可插拔渲染通道/中间件式的特性开关判定。
- [2026-12-09 16:31] [经验教训] 长文档插节：先列既有编号防撞号，改号后必须扫全库引用，收工前复核编号唯一 — 在已有编号的文档里"插一节"，最容易犯的错误是**新编号与原有编号撞车**。本轮实际踩到并修正，可复用做法如下：

【1｜插入前先列出既有编号，别直接顺着写】
我新增三节时顺手用了 `29.4.3 / 29.4.4 / 29.4.5`，但文档里**原本就有** 29.4.4（安装包验收）和 29.4.5（复核方法）—— 于是出现两个 `#### 29.4.4`。这种重复在 Markdown 里不报错、目录也不显示，**只有人去 grep 才会发现**。
**做法**：插入前先跑一次
```
Select-String -Path docs/设计文档.md -Pattern '^#### 29\.4\.'
```
看清已占用的编号，再决定新节用哪几个号，并把被顶掉的旧节**一起改号**。

【2｜改号后必须扫全库引用，不能只改标题】
顺延两节后，指向旧号的地方还有三处（§29.4.2 的交叉引用、§46.6 表格、README 的一行）。**只改标题、不改引用，等于把读者指向错误的小节**，而且这种错误是静默的。
**做法**：改号后跑
```
Select-String -Path docs/设计文档.md,README.md -Pattern '§29\.4\.[0-9]'
```
逐条核对每个引用指向的内容是否仍是它要表达的那一节。本轮就把 §46.6 里的"§29.4.4 全部四项"改成了 §29.4.6、"§29.4.3"改成了"§29.4.4 判断法、§29.4.5 采集步骤"。

【3｜动手前先确认编号唯一性再收工】
改完再跑一次 `^#### 29\.4\.` 的列表，确认 1~7 连续无重号，才算完成。**这一步花十秒，能避免文档里长期藏着两个同号小节。**

【4｜一个顺带发现：项目内相对路径不要写成 Markdown 链接】
本轮我把 `[gtao.js:67](src/core/three/postfx/gtao.js#L67)` 写进了设计文档的反引号代码片段里，后又改成纯文本 `src/core/three/postfx/gtao.js:67`。**在 .md 正文里给项目内文件加 `[..](相对路径)` 链接是可行的，但一旦被包进行内代码块就失效** —— 两种写法别混用，宁可写成"路径:行号"的纯文本，稳定且不会随目录调整而断。

【适用范围】任何带 `x.y.z` 三级编号的长文档（设计文档、规范、ADRs）在增删改小节时；`[1][2][3]` 是同一套"先列后改再复核"的三步，缺任一步都会留下静默的编号/引用错误。
- [2026-12-09 16:32] [经验教训] 盘点"还需确认什么"：关键词扫描后按所属小节回溯，再用记忆双向对账，最后分三类输出 — 回答"还有哪些需要确认的"这类问题时，本项目验证有效的一套清点方法（不是凭记忆罗列，而是把"待办清单"和"代码/文档事实"对齐）：

【1｜先做全量关键词扫描，再逐条判真伪】
```powershell
Select-String -Path docs/设计文档.md -Pattern '仍需人工确认|仍需真机|待确认|留待|未核实|尚无数据|仍未测到'
```
本项目这一扫命中 20+ 处。**不能直接把命中的条目当成待办** —— 其中大量是"历史遗留的表述"而非真实待确认。

【2｜关键动作：为每条找出它所属的小节】
```powershell
# 从目标行向上回溯到最近的标题
for($i=$ln-1; $i -ge 0; $i--){ if($c[$i] -match '^#{2,3} '){ ...; break } }
```
只有知道它属于 §23.3 / §31.3 / §44 等哪一节，才能判断"这一节后来有没有被整体验收过"。本轮靠这一步发现：**约 15 条 `仍需人工确认` 所属的 §31/§33/§34/§38~§43 都已被 §44 的"清单整体通过"覆盖**。

【3｜用"记忆 + 文档"双向对账，别只查一边】
文档写"待确认"不等于真的没确认过 —— 用户可能在对话里确认过、只记进了记忆。本轮即如此：**§45.5 第 1 条（内置全景图能否取到 `/hdr/*.hdr`）在文档里永远没有勾掉，但记忆 `4e5e703a5a17` 明确记录 2026-10-14 用户确认"切内置，背景整幅变化"**。反过来说，记忆里确认"四项通过"也不必等于那一节全部条目都过 —— 该项确认的是四条特定的东西，其中只有第 1 条属于 §45.5。
**结论：对账要精确到"条目级"，不能"这一批过了"就整节划掉。**

【4｜分三类输出，避免把"说明性缺口"和"真缺陷风险"混在一起】
- A 真机待验（本轮 5 项）；
- B 未核实的文档矛盾（本轮 1 项）；
- C 只是"已覆盖、缺标注"的说明性条目（本轮约 15 条）。
**这个分类直接决定了用户该做什么**：A 要动手、B 要顺带确认、C 只需要一次标注。混在一起会让用户以为有 20 件事要做。

【5｜"新写且动了资源生命周期"的功能排最前】
本轮把「大文件确认」「一步重试」列为最高优先，理由是它们都改动了"取消/换手/重载"这类容易在真机交互中出错的路径，而单元测试与源码扫描守卫只能证明结构正确、证不了时序与观感。**判据：改动是否触及异步编排或资源持有 —— 是，则必须真机验。**

【适用范围】任何"项目还剩多少要确认"的盘点；`[3]` 的双向对账尤其适用于长期协作、确认记录分散在对话与文档两处的项目。
- [2026-12-09 16:36] [经验教训] 批量标注历史待确认条目的纪律：核实"整体通过"的真实范围、三档标记、时间戳交叉验证、库滞后只降级为"已解释" — 给"仍需人工确认"这类历史条目做批量标注时，本项目验证有效的一套纪律（2026-12-09，10 条条目全部分档）：

【1｜绝不用"整体通过"去划掉不在其范围内的条目】
本项目 §44 写的是"用户收到 **§38~§43** 各节清单后回复已确认"。我上一轮据此说"§31/§33/§34 也随 §44 覆盖了"—— **这是错的**，那三节根本不在 §44 范围内。
**做法**：标注前先读那条"整体通过"记录的**原始措辞**，把被覆盖的小节号逐个点名核对。只覆盖一部分时，在记录处补一句**范围声明**（已在 §44 开头补："本节只覆盖 §38~§43；§31/§33/§34 不在其中"），防止下一个读者继续误读。

【2｜"没验证过" / "验证失败" / "已验证"必须是三个不同标记，不能用 ✅ 一锅端】
本轮分档：✅ 已过 8 条、🟡 部分过 2 条、⏳ 未专项验证 4 条，并在每条形原文里写清依据。**关键表述纪律**：⏳ 后面必须跟一句"不等于有缺陷，只是没有实测样本"——否则后来人会把它当成 bug 排。
🟡 的典型例子：§28 HDR 导入，库里 `customHdrPath` 指向的副本确实已被删除、应用也确实正常启动，但**当前 `source=builtin`，根本没在用那张 imported 贴图**，所以"删副本退化渐变"这条路径没被走到 —— 现象吻合但**因果不成立，不能算通过**。**判据：只有"被验证的路径确实被执行了"才算过。**

【3｜用日志时间戳做交叉验证，比"看看有没有报错"硬得多】
§35 那条能从 🟡 里切出确定结论，靠的是**同一秒对齐**：`07:31:44` 打开 `Shoved Reaction With Spin.fbx`，库内 `display.sourceUnit` 的 `updated_at` 也正是 `2026-12-09 07:31:44`，值 `"cm"` —— 这就直接证明了"FBX 声明单位 → 自动预选模型单位"生效过。
**可复用手法**：把 `app.log` 的 `probe_model_file 开始` 时间戳与状态库各键的 `updated_at` 对齐，能定位"某个设置到底是哪次操作写入的"，不用问用户。

【4｜"库里的值是旧的"能解释很多矛盾，但要降级为"已解释"而非"已解决"】
本轮查库发现 `postfx.channels` 的 `updated_at` 已从 11-26 变为 `2026-12-09 08:28:59`，`gtao` 由 false 变 true。
- 之前"快照无 GTAO"→ 完全解释（当时库里确实是关的，时间线自洽）；
- 之前"`bloom=true` 但快照无泛光"→ 这次写入证明**快照之后设置被改动过**，即"库记录的是上次保存的状态，与采样时刻可不同步"→ 从"未核实"降级为**"已解释，建议重采时顺手确认"**。
**纪律**：能自圆其说 ≠ 已验证。措辞要停在"已解释 / 仍建议确认"，不能写成"已解决"。

【5｜标注时顺手记录"依据"，让结论可复核】
每条形原文里都写了"（2026-12-09 核）：<依据>"，如"日志里从未打开过 .obj（14×glb / 11×stl / 2×fbx）"、"`display.showLightGizmos` 从未被持久化 ⇒ 该开关从未开过"。**没有依据的标注等于又一条需要被核查的断言。**

【适用范围】任何长期项目里"历史遗留的待确认清单"的批量清理；`[3]` 的时间戳对齐手法适用于所有同时有运行日志与状态库的应用。
- [2026-12-09 16:41] [经验教训] "提交并推送"先核对工作区再动手，如实报告实际推了几个提交；推送后必须双向哈希核对 — 用户说"提交并推送"时，**先核对再动手**，并如实报告"实际推了几个"，不要按用户话语的数量暗示去凑提交数量。

【1｜先看工作区，再决定有几件事要做】
```powershell
git status --porcelain -uno    # 只看已跟踪文件的改动
git status -sb                 # 看是否 already up to date / 有无 ahead
git log --oneline -5           # 确认哪些内容其实已经提交过
```
本轮用户在连续几轮里都已让我"提交并推送"过，所以当他说"先提交并推送"时，**只有 `PROJECT_MEMORY.md`（memoir 收尾写入）还是脏的**，其余三个提交早已在远端。若不核对就直接做，很容易把"再推一次"理解成"又有三笔要推"，然后在汇报里暗示推了三笔 —— 那是虚假陈述。

【2｜"受控文件单独提交"是仓库既定惯例，别顺手合并】
`PROJECT_MEMORY.md` 在本仓库历来单独一个 `chore(memory):` 提交（前例 `400c670`、`b972be4`、`5cf1ad5`）。理由：它由 memoir 自动写入、与代码/文档的回滚面完全不同，混进功能提交会让 `git revert` 变得不可控。

【3｜推送后必须做双向哈希核对，不能只看 push 输出】
```powershell
git rev-parse HEAD
git ls-remote origin refs/heads/main   # 两者必须完全一致
git status -sb                         # 应为 main...origin/main，无 ahead/behind
```
push 打印成功不等于远端真的收到（尤其网络瞬断时）。本轮两个哈希完全一致、状态行无领先/落后，才算完成。

【4｜环境约束（本项目已验证）】
- 会话策略为 danger-full-access 时 `git push` 直接成功，**不需要也不应请求 sandbox 升级**（若审批策略为 never，这类请求会被自动拒绝）；
- 预设 `GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 避免 SSH 交互挂住；
- 长中文提交信息用 `git commit -F <文件>`，消息文件放 `.git/` 下（不进工作区）、提交后删除 —— 规避 PowerShell 下 `-m` 把引号内容解析成 pathspec 的坑。

【适用范围】所有"提交并推送"请求，尤其是**同一会话内已经被授权推过多次**的场景：此时最容易把"再推一次"误读成"又有新内容要推"。
- [2026-12-09 16:48] [经验教训] 桌面应用升版本：三处声明职责不同必全改、界面版本改构建期注入、必须验产物、旧版记录不回改、改号≠出包 — 给桌面应用升版本号时，本项目确认的可复用做法（Tauri + Vite 组合，2026-12-09 从 0.1.0 升到 1.0.0）：

【1｜先全量定位版本号出现的位置，别只改 package.json】
```powershell
Select-String -Path package.json,src-tauri/tauri.conf.json,src-tauri/Cargo.toml -Pattern '"version"|^version'
# 再扫界面与文档里有没有硬编码
Select-String -Path src/**/*.vue,README.md,docs/*.md -Pattern '0\.1\.0'
```
本项目共 **5 处**：三处声明 + `Settings.vue` 的界面硬编码 + README 的安装包文件名。**漏掉任何一处都会出现"装的是 1.0.0、界面显示 0.1.0"这类不一致。**

【2｜三处声明的职责不同，必须都改】
| 位置 | 决定什么 | 漏改的后果 |
|---|---|---|
| `package.json` | 前端事实源 | 若界面从它取值，会显示旧版本 |
| `src-tauri/tauri.conf.json` | **安装包文件名** + 「设置→应用」显示版本 | 产出的包名仍是旧版 |
| `src-tauri/Cargo.toml` | 可执行文件内嵌版本 | exe 属性里的版本旧 |
改 `Cargo.toml` 后 **`Cargo.lock` 会自动跟着变**（`model-viewer` 条目），这是正常的，不是依赖漂移 —— 提交前用 `git diff src-tauri/Cargo.lock` 确认只有那一行。

【3｜界面里的版本号一律用构建期注入，禁止硬编码】
```js
// vite.config.js
const appVersion = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version
export default defineConfig({ define: { __APP_VERSION__: JSON.stringify(appVersion) } })
```
```vue
const appVersion = __APP_VERSION__
```
**为什么不用 Tauri 的 `getVersion()`**：它是 `Promise<string>`（异步），桌面端为一个显示字符串要引入 loading 态不值；且 **Web 预览下根本没有 Tauri API**，还需再写降级分支。构建期注入两端一致，且版本号从此只有 `package.json` 一处要改。
**注意**：`__APP_VERSION__` 是 vite define 的全局常量，项目的 `diagnose-sfc.cjs` 这类"检查未声明名字"的脚本可能误报 —— 本轮实测未误报（它只检查模板绑定），但换工具时要留意。

【4｜改完必须验证"注入真的进了产物"】
```powershell
pnpm build
Select-String -Path dist/assets/*.js -Pattern '1\.0\.0' -AllMatches
```
只改源码不验证产物，很可能 `define` 没生效却以为改好了（本轮实测 `dist/assets/Settings-*.js` 命中 `1.0.0`）。

【5｜历史文档里的旧版本号不要回改】
设计文档里"产出过 `ModelViewer_0.1.0_x64-setup.exe`"这类记录是**当时的事实**，回改成 1.0.0 会变成假记录。**做法**：新增一个「版本」小节写明当前版本，旧记录保持原样。

【6｜"改了版本号"≠"打出了新版安装包"】
`tauri.conf.json` 的 `version` 只影响**下次打包**。不改版本直接重跑 `pnpm tauri build` 才会产出新包；只改配置而不打包，`target/release/bundle/nsis/` 下仍是旧包。**汇报时必须把这两件事分开说**，否则用户会以为拿到了新版本。

【适用范围】Tauri / Electron 等"配置 + 前端 + 原生工程三处都有版本号"的桌面应用；`[3][4]` 也适用于任何用 Vite define 注入构建期常量的场景。

## 行动指南 Action Guide

- [2026-09-17 08:46] [行动指南] 侧栏布局定案（单列 + 面板自滚 + 子项不收缩）—— 四个面板已全部对齐，待办已关闭 — model-viewer 侧栏布局的**已定决策**（用户通过选项明确，后续不要自行扩大或改变方向）：

【已定决策】
- 侧栏保持**单列**布局，不加宽、不做两列平铺、不改为全屏抽屉/独立设置页。
- 内容超出时**由面板自身滚动**（不是页面滚动）。
- flex 容器约定：**子项不参与收缩**（`.panel > * { flex-shrink: 0 }`），溢出只由面板这一个滚动容器负责。
- 每个面板自带与祖先无关的兜底：`height:100%` + `max-height: calc(100vh - 130px)`（顶栏 52 + 状态栏 30 + 标签页头约 48）+ `overflow-y:auto`。

【演进（compose 顺序即修复历史）】
1. `Viewer.vue`：`.el-tab-pane{height:100%}` + `.el-tabs__content{overflow-y:auto}`（c3c4227）；
2. `LightingPanel.vue`：`height:100% + max-height + overflow-y:auto`（2343ce8）；
3. `LightingPanel.vue`：`> * { flex-shrink: 0 }` + `LightSourceEditor.vue` 卡片 `flex-shrink: 0`（512ced8，修三张光源卡片被压缩的静默裁切）；
4. **`ModelInfoPanel.vue` 与 `DisplayPanel.vue` 已补齐同样两件**（`max-height` 兜底 + `> * { flex-shrink: 0 }`），见设计文档 §46.1。**至此四个面板全部对齐，原待办已关闭。**

【为什么子项必须不收缩（判据，可复用）】风险条件 = 固定高度 flex 列容器 + **子项自带 `overflow:hidden`**。本项目实证 `.el-alert{overflow:hidden}`、`.el-card{overflow:hidden}`（查 `node_modules/element-plus/dist/index.css`）。子项被压缩后超出部分会被组件自己的 overflow 静默裁切，既看不到也滚不到。

【排查顺序（再报"内容缺失/看不到"时）】
1. 先让用户 `Ctrl+F5` 强刷 —— 旧 bundle 会看到修复前状态；
2. 判断是 A（高度链断了，百分比高度退化成 auto）还是 B（子项被 flex 压缩）—— A 看 `max-height` 兜底是否生效，B 看 `flex-shrink: 0` 是否存在。

【仅剩的验收项（只能真机）】矮窗口（800×600 或更小）下模型信息页 / 显示页能否滚到最后一行；出现滚动条后拖滑块不应撑出横向滚动条。
- [2026-09-17 09:40] [行动指南] 界面布局与控件定案：动画控制条悬浮底部（图标按钮并排）、信息 HUD 悬浮左上角（透明度 0.3、无模型不渲染、快捷键 I） — model-viewer 界面布局与控件的用户定案（2026-09，按用户明确要求调整，后续不要改回）：

【动画控制】悬浮在渲染区底部的控制条（components/viewer/AnimationBar.vue）：片段选择 + 播放·暂停 + 停止 + 时间轴 + 倍速 + 循环模式 + "已播完"标记；**仅在模型含动画时出现**；事件名与原侧栏面板一致，所以 Viewer.vue 处理函数无需改动。**原「动画」标签页已删除**（AnimationPanel.vue 已删）。

【播放/停止按钮】用户要求**纯图标、两个独立按钮并排**（commit f8dec99）：
- 图标用**内联 SVG + `currentColor`**，**不引入 `@element-plus/icons-vue`**（本项目一直避免图标依赖包）；
- 图标随状态切换（播放中显示暂停图标），播放态保持主题色高亮；
- 文字去掉后必须补 `title` 与 `aria-label`；
- 控制条内 `:deep(.el-button + .el-button) { margin-left: 0 }`，间距只由容器 gap 负责（EP 自带 12px 会与 gap 叠加，见 lessons 的 C 家族）。

【模型信息 HUD】渲染区左上角浮动浮层（components/viewer/InfoHud.vue）：文件名/格式/大小/三角面/顶点/尺寸（按声明单位换算，三轴各自带单位）/帧数/FPS/渲染模式/运行环境 + 渲染异常文案。用户明确的两点（commit 87dd347）：
- **背景透明度 0.3**（面板与折叠圆点一致；原为 0.72）——以便直接观察模型；
- **未打开模型时完全不渲染**（根节点 `v-if="model.hasModel"`），不再显示"未打开模型"的空面板；
- 有模型时：`visible` 为真显示面板，为假只留一个小圆点按钮（可点开）；**快捷键 I** 切换（会话级未持久化）。
- 待确认项：若用户反馈浅色模型上 0.3 导致文字发虚，可改为 0.4 或加轻量文字阴影 —— 未获反馈前不要改。
**原底部状态栏已删除**（ViewerStatusBar.vue 已删）。

【相关约束】① 浮层都放在 `.viewer__stage` 内（`position:absolute` + `z-index:3`），必须留在 `ModelCanvas` 的兄弟位置而非插槽内，避免被 canvas/CSS2D 层影响交互；② 快捷键 `I` 的 enabled 恒真，其余快捷键各自做空值保护。

【待用户确认（不要提前改）】用户曾反馈"播放与停止按钮之间异常"，我判断为**间距叠加**并已修（commit 0920a01）；若其实指**图标辨识度**（暂停两条竖线与停止方块在 14px 下易混）／**两按钮宽度或风格不统一**／**播放态 primary 高亮让两者不协调**／**窄窗口折行导致位置异常**，这四个方向都尚未改，等用户一句话点明再动。

【验证手段】这类纯 UI 结构调整**构建不报错、单测覆盖不到**，固定用 `node scripts/diagnose-sfc.cjs` 做组件绑定静态检查（14 个组件）+ 人工在浏览器确认。
- [2026-09-17 10:01] [行动指南] 明暗主题现状：固定暗色（dark 类写死、无外观设置）；已给出低成本实施方案与 5 处待抽变量的硬编码颜色，等用户确认是否实施 — model-viewer 的明暗主题现状与待实施方案（已查证，**尚未实现**，不要当成已有功能）：

【现状：不具备明暗切换，当前是固定暗色】
- `index.html` 第 2 行是 `<html lang="zh-CN" class="dark">` —— `dark` 类**写死**；
- `src/main.js` 已引入 `element-plus/theme-chalk/dark/css-vars.css`（所以 EP 组件的暗色变量是可用的）；
- `settingsStore` 的设置项只有 autoRotate / autoRotateSpeed / grantMode / maxPixelRatio 等，**没有外观项**；全库搜 `prefers-color-scheme` 零命中；
- 注意：代码里大量 `theme` 命中指的是**「光照主题」**（用户保存的打光快照，存 lighting_themes 表），与 UI 明暗无关，别混淆。

【成本评估：低，因为 EP 暗色机制就是加减 `<html>` 上的 `dark` 类】
1. `settingsStore` 增加 `appearance: 'dark' | 'light' | 'system'`（写入 viewer_settings，默认沿用暗色）；
2. 新增应用函数：按设置给 `document.documentElement` 加/去 `dark`；`system` 走 `matchMedia('(prefers-color-scheme: dark)')` 并监听变化；
3. 「设置」页加三选（暗色/亮色/跟随系统）+ 工具栏快捷切换按钮；
4. **必须同时处理 5 处硬编码颜色**，否则亮色下浮层仍是深色块（已定位）：`Viewer.vue` 画布底 `#1b1e24`；`ModelCanvas.vue` 透明棋盘格 `#22262d`/`#333941`；`InfoHud.vue` `rgba(15,17,21,0.3)`（两处）；`AnimationBar.vue` `rgba(15,17,21,0.78)`；`LoadingOverlay.vue` `rgba(15,17,21,0.72)` → 抽成 CSS 变量（如 `--viewer-canvas-bg`、`--viewer-overlay-bg`）。

【我给用户的建议取舍（待其确认，未拍板）】**UI 跟随明暗、3D 视口背景不跟随**（视口背景仍由「显示 → 背景」控制、默认深色）——理由：Blender/Maya 等主流三维软件即使 UI 是亮色，视口也常保持深色，更利于判断形体与材质；跟随会破坏用户已调好的观感。

【行动约束】提出该方案时沙箱处于**只读**模式，实施需要用户批准写权限（用 sandbox_permissions 申请）。下一步动作：等用户回答"是否按此方案实施 / 是否只做跟随系统"，再动手。
- [2026-09-17 10:24] [行动指南] M6 完成（除真机验收）：7 项全部有结论，NSIS 安装包已产出，远端 881c4d7 — E:\AI-Coding\model-viewer 的 M6 收尾状态与交接。**M6 七项全部有结论：第 1~6 项完成，第 7 项已完成可自动化验证的全部内容**。远端 origin/main = **881c4d7**（本地与远端一致）。

【本轮 8 个提交，对应设计文档 §23~§29】
- 66a4994 文案修正；54abf35 M6-1 最近文件；5620a3c M6-2 手动轴向覆盖；ccdb45a M6-3 MTL 绝对路径接线；0d89ba6 M6-4 截图导出；82fd7c8 M6-6 文件关联+单实例；3e4804b M6-5 HDR/EXR 导入；949b614+881c4d7 M6-7 打包与基准。
- 关键教训已单独入库：0decba8645bc（MTLLoader 会把 baseUrl 拼在绝对贴图路径前，必须多一层 extractEmbeddedLocalPath）、867a37b1853a（WebGL 截图"渲染+读像素"必须同一同步任务；Tauri capability 漏 dialog:allow-save 只在运行时炸）。

【M6-7 最终结论（重要，此前"打不出安装包"的记录已作废）】
- **NSIS 安装包已成功产出**：`src-tauri/target/release/bundle/nsis/三维模型查看器_0.1.0_x64-setup.exe`（5.72 MiB）。前两次 `timeout: global` 是 GitHub 下载**瞬时**不通（当时 curl 复测 github.com:443 确实连不上），第三次重试即成功 —— **遇此报错先重试，别急着判定环境不可用**。
- **已按用户决定改配置**：`bundle.targets` 由 "all" 改为只打 **nsis**（避开 WiX3 的 .NET Framework 3.5 依赖；中文产品名在 NSIS 下没问题）；`identifier` 由 `com.model-viewer.app` 改为 `com.shinezer0.modelviewer`（消除 `.app` 结尾告警）。数据目录不受 identifier 影响（固定用 `~/.model-viewer/app`）。
- MSI 不用了：`light.exe` 失败已用「ASCII productName」A/B 试验排除中文名因素，属 WiX 运行时/安全策略问题。
- 基准：`scripts/make-benchmark-model.mjs`（默认 100,352 面 / 4.8MiB，传参可到 399,618 面）+ `tests/make-benchmark-model.test.js`（9 例自检）。**FPS 数值必须真机读**：打开 STL → `F` 适配 → `I` 显示 HUD → 记静止 5s 稳定 FPS 与转盘（`T`）FPS。

【验证基线】vitest **381/381（35 文件）**、cargo **47/47**、diagnose-sfc **15 组件**、pnpm build 成功、`pnpm tauri build` 成功出包。

【仅剩的用户侧验收（自动化测不到，建议装包后一次走完）】
① 双击关联文件直接打开、程序已运行时再双击应复用同一窗口（单实例）；② 最近文件重开（含中文路径）与失效路径提示；③ 切换模型轴向；④ 绝对路径 map_Kd 的 OBJ 贴图；⑤ 截图另存后画面完整；⑥ 导入 HDR → 存为主题 → 重启仍能复现（副本在 `~/.model-viewer/app/env/`）；⑦ 十万级三角面模型的 FPS。

【环境约束（仍有效）】vitest / vite / cargo 拉新依赖 / `pnpm tauri build` / git push 一律需 `sandbox_permissions: danger-full-access`；纯本地 git 命令不需要。安装包工具链走 github.com:443，本环境时通时不通（SSH 22 与 crates.io 稳定）。协作硬规约：**同一文件禁止在同一条消息里并发编辑**；PowerShell 里 git commit 的 `-m` 消息不要含双引号（会被拆成 pathspec）。
- [2026-09-17 14:19] [行动指南] 交接：远端 0115ac8（含光源开关 BUG 修复与诊断工具扩展），FBX 上轴/动画诊断与若干 UI 决策待办 — model-viewer 交接（远端 origin/main = **0115ac8**，本地与远端一致；工作区仅剩 memoir 的 PROJECT_MEMORY.md）。

【当前位置】M6 七项全部有结论（§23~§29）；此后陆续补齐：图标、视角切换平滑过渡、模型入场动画、两个侧栏布局修复、光源可视化、FBX 兼容性四项、以及一个开关遗漏实例化的启动级 BUG 修复。逐条细节与教训见记忆 3c567b7a6f86、87fd214ee38c、290801e17e4a、2813da304363、15ddd639a187、09c07c422deb、fc6adc9eaa2f、d2978e7e18b0、172dab5fa415（本轮）。
**验证基线**：vitest **434/434（38 文件）**、cargo **48/48**、`scripts/diagnose-sfc.cjs` 15 组件（已扩展"未声明名字"检查）、pnpm build 成功、`pnpm tauri build` 可产出 NSIS 安装包（含图标与文件关联）。

【FBX 后续（用户确认过症状，但本轮只做了四项：告警接管/单位识别/材质兜底/报错翻译，见 §35）】
1. 上轴：`UpAxisSign = -1` 与 X-up 不处理；且 loader 已自动转 Z-up 后用户再手动选「按 Z-up 处理」会**反向躺倒**（手动模式语义要相对"是否已转过"计算）。
2. 动画：three 只认标准 `AnimStack → AnimLayer → AnimCurveNode`，缺失时应用无提示；可做"加载诊断摘要"（版本/编码/蒙皮网格数/动画源节点数）来定位。
3. 若用户给出具体出问题的 FBX，优先精准修那一个文件。

【其它待用户确认】① 光源可视化是否改成"切到光照页自动显示"、标签是否加方位角/仰角、环境光要不要示意；② 适配视图 `F` 与层级树聚焦仍是瞬移（§31.4）；③ 设置页头部是否 sticky、`public/favicon.svg` 是否删除、图标源图是否移回 `public/`；④ 入场动画进阶项（§33.4）；⑤ 已知但刻意未改：`ViewerEngine.fitToObject` 返回的 `box` 取入参而非实算 `targetBox`。

【真机验收（自动化测不到）】启动正常 + 设置/最近文件读写；双击关联打开与单实例转交；最近文件重开与失效路径提示；切换模型轴向；截图另存；导入 HDR→存主题→重启复现；十万级三角面 FPS；视角过渡与入场动画观感；层级行按钮右对齐、滑块到底无横向滚动条；光源可视化开关；FBX 新提示（单位预选、降级告警、PBR 不再发黑、6.x 友好报错）。

【环境与流程约束】vitest / vite / cargo 拉新依赖 / `pnpm tauri build` / git push 需 `sandbox_permissions: danger-full-access`。**只读文件策略是逐次判定的**：每次写文件都要单独升级+授权，多文件改动前先请用户把会话切到 `workspace-write`（本会话已两次遇到）；策略切换后需重新 read 再 edit。`git commit -m` 消息不要含 ASCII 双引号。同一文件禁止在同一条消息里并发编辑。**上游行为/布局数值/框架内部实现类事实，动手前先读源码或 grep 核对，别凭记忆**（已因此踩过两次：误记 DisplayPanel 有 320px 滑块、漏一次 store 实例化）。
- [2026-09-21 18:17] [行动指南] 收尾状态：远端 5cf1ad5；PROJECT_MEMORY.md 受控导致每次记录后需再提交（两个方案待定）；push 需放宽沙箱 — model-viewer 本轮收尾状态：**远端 origin/main = 5cf1ad5**（本地与远端一致，工作区干净）。5cf1ad5 是 `chore(memory): 同步项目记忆（c06e4f0 提交推送状态与推送环境约束）`，只含 PROJECT_MEMORY.md 的 13 行更新；承载功能的提交是前一条 **c06e4f0**（34 文件：§36 性能优化 + §37 阴影与后处理 + §37.7 阴影 bug 修复）。

【环境约束｜每次收尾都会遇到】PROJECT_MEMORY.md **受版本控制**，而它由 dsh-memoir 自动维护 → **每次 memoir 记录后该文件都会变脏、需要再提交一次**；若这次提交动作又被记入记忆，就会再来一轮（本会话实际发生：c06e4f0 之后为补记该次提交又产生了 5cf1ad5）。两个候选方案**均未实施、待用户决定**：① 把 PROJECT_MEMORY.md 加入 .gitignore 并 `git rm --cached`，改为只在本地维护；② 保持现状，接受每次会话尾声多一个 `chore(memory)` 提交。属版本控制策略变更，不要擅自改。

【推送约束（已两次验证）】`git push` 必须 `sandbox_permissions: danger-full-access`：受限沙箱下 ssh 经 sh.exe 包装会报 `couldn't create signal pipe, Win32 error 5` / `Could not read from remote repository`（不是密钥问题）。用 `$env:GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20'` 加 `git push` 可一次成功。git commit 的 -m 消息避开 ASCII 双引号（PowerShell 会拆成 pathspec），多段内容用多个 -m 传；`git add/commit/log/status` 等纯本地命令不需要放宽。

【验证基线】vitest **498/498（42 文件）**、`scripts/diagnose-sfc.cjs` 15/15、`pnpm build` 成功；未跑 cargo test（零 Rust 改动）。

【仍未做（用户侧真机验收）】① 阴影是否真的出现（刚修的 bug，需用户确认；快照 shadow 段的 lightCasts / catcher 应为 true）；② 五个后处理通道的实际画面与兼容性（AO/泛光在半透明背景与「仅线框」下是否异常）；③ 用 §29.4 基准测 GTAO 默认开带来的性能代价 —— 数字仍缺。
- [2026-10-03 16:51] [行动指南] pnpm add 被目录 Windows 文件权限挡住（grantWrite/Win32 5）：用 diagnose-windows-sandbox-acl 脚本一次不受限修复后重跑 — 环境约束（Windows）：`pnpm add` 可能被**工作区目录的 Windows 文件权限**挡住，而不是网络或 pnpm 配置问题。

【现象】`pnpm add -D <packages>` 报 `SetNamedSecurityInfoW failed (Win32 5): grantWrite(E:\AI-Coding\model-viewer)`，进程直接退出、包没装。根因是该目录缺少 `WRITE_OWNER`（脚本观测：`writeDac=true, writeOwner=false`），pnpm 无法给自己配置工作区授权。

【处理路径（已走通一次）】用技能 `diagnose-windows-sandbox-acl` 的脚本，**一次不受限运行**（脚本要写权限，受限令牌下跑它只会把沙箱限制误报成缺权限）：
`& '<skill-dir>\scripts\diagnose-windows-sandbox-acl.ps1' -Path '<失败的目录>' -AllowRoot '<授权目录>' -Out '<持久的恢复目录>'`
它先备份、再给该目录补上当前登录用户的完全控制，并在同一轮自校验（本次 `writeOwner` false→true，verification=verified），最后打印逐条撤销的恢复命令。**随后重跑同一条 `pnpm add` 即成功**。
报告与备份落在 `E:\AI-Coding\dsh-acl-recovery\`（`acl-report-*.jsonl` + `acl-backup-*.json` 及其 `.ps1`）；恢复命令**未执行**（那次权限改动正是安装成功的前提）。注意该目录在工作区之外。

【复用要点】① 见到 `grantWrite(<workspace>)` / `SetNamedSecurityInfoW failed` 先想到**目录权限**，别去折腾 registry 或代理；② 脚本必须不受限运行，且**一次调用**即完成诊断+修复，不要拆成两次；③ 本项目的 `-Out` 不要放在技能资源目录（技能卸载即删）。

【同类经验（本会话已确认）】vitest / vite / cargo 拉新依赖 / `pnpm tauri build` / `git push` 在受限沙箱下都需 `sandbox_permissions: danger-full-access`：vitest 与 vite 是子进程命名管道限制（`spawn EPERM`），git push 是 ssh 经 `sh.exe` 包装（`couldn't create signal pipe`）。纯本地 git 命令与 `node scripts/diagnose-sfc.cjs` 不需要放宽。
- [2026-12-09 15:26] [行动指南] model-viewer v1.0.0（远端 3374224）：版本已升级，唯一明确未做的是重新打包出 1.0.0 安装包 — model-viewer**代码侧全部完成，版本已升到 1.0.0**（2026-12-09，远端 **3374224**）。

【当前版本与打包状态（重要）】
- 版本号 **1.0.0**，三处同步：`package.json` / `src-tauri/tauri.conf.json` / `src-tauri/Cargo.toml`（+ `Cargo.lock` 自动跟随）。
- 界面「关于 → 应用版本」已改为 **vite 构建期注入**（`__APP_VERSION__` 从 `package.json` 读），不再硬编码。
- **⚠️ 尚未重新打包**：`src-tauri/target/release/bundle/nsis/` 下现存的仍是 `ModelViewer_0.1.0_x64-setup.exe`（16.26 MB）。**要拿 1.0.0 的包必须重跑 `pnpm tauri build`**，预期产出 `ModelViewer_1.0.0_x64-setup.exe`。已装的是 0.1.0，与 1.0.0 属不同版本。

【已完整收口，不要重做】
- A1 ✅ 四侧栏面板布局对齐（§46.1）；A2 ✅ 文档漂移 5 处；A3 ✅ §46
- B1 ✅ 超大文件事前确认（§47）+ 顺带修掉"取消打开大文件把当前模型贴图弄花"
- B2 ✅ 缺失资源一步重试（§48）：零 Rust 改动、必须重载、结果三态
- ✅ 性能快照三处采集缺陷已修（§49）
- ✅ 性能基准已回填（§29.4.1）：10 万面 **81 fps** / 40 万面 **74.7 fps**。**判据必须用累计帧差，`FPS` 被 vsync 钳在 75**
- ✅ 装包验收四项全过（§29.4.6）
- ✅ §29.4.3~29.4.5（GTAO 根因 / 通道判断三步法 / 去歧义采集）
- ✅ 10 条「仍需人工确认」已分档：✅ 已过 8 / 🟡 部分过 2 / ⏳ 未专项验证 4
- ✅ **§50 版本更新记录 + README 版本小节**

【❌ 决定不做】① 四格式字节级进度；② `scan_supported_files`（拖入目录）

【⏳ 仍待补的（都不阻塞交付）】
1. **重新打包出 1.0.0 安装包**（`pnpm tauri build`）—— 本轮唯一明确没做的事
2. **GTAO+泛光同开的帧率**：GTAO 现已开启（`postfx.channels` 于 08:28:59 更新为 gtao=开/bloom=开/dof=关），按 §29.4.5 重采即可
3. 4 条未专项验证：§24 轴向切换、§25 MTL 绝对路径（**从未打开过 .obj**）、§26 截图、§34 光源可视化（开关从未开过）
4. 2 条部分过：§35 FBX（单位预选已证实）、§28 HDR（当前 source=builtin，退化路径没走到）

【环境与仓库】`threejs-reference/`（24 文件参考包）仍 untracked —— **唯一未决事项**。main 与 origin/main 一致（3374224）。验证基线：vitest **577/577（49 文件）**、cargo **48/48**、cargo check 通过、diagnose-sfc 15/15、build 成功且产物含 `1.0.0`。

【发布判定依据】1.0.0 = M0~M6 七项里程碑完成 + 装包验收四项通过 + 性能达标 + 无阻塞缺陷。

## 备注 Notes

- [2026-09-17 10:18] [备注] 远端已建立：origin=git@github.com:shiNeZer0/model-viewer.git；push 需 danger-full-access；gc 已把 pack 从 47.79MiB 清到 2.87MiB — model-viewer 的远端仓库与环境约束（2026-09 建立，已验证推送成功）：

- **远端**：`origin` = `git@github.com:shiNeZer0/model-viewer.git`（SSH 协议），主分支 `main` 已 `-u` 跟踪 `origin/main`。
- **推送命令需要放宽沙箱**：`git push` 走 ssh 时 Git 会经 `sh.exe` 包装，在受限沙箱下报
  `sh.exe: *** fatal error - couldn't create signal pipe, Win32 error 5`，随后 git 报
  `Could not read from remote repository`。**这不是 SSH/密钥/权限问题**，是沙箱命名管道限制——
  用 `sandbox_permissions: danger-full-access` 重试同一条命令即可成功（本次即如此）。
  建议的 ssh 选项（避免交互卡住）：`GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=20"`。
  注意：`git add/commit/log/status/gc/fsck` 等纯本地命令**不需要**放宽，只有 push/pull 这类走 ssh 的才需要。
- **推送前体检结论（可复用）**：140 个受控文件，无 `node_modules/`、`src-tauri/target/`、`.env`、`.db`、密钥类文件入库；
  `.gitignore` 覆盖 node_modules/dist/target。
- **仓库体积已清理（已完成，2026-09）**：清理前 `in-pack: 12146 / size-pack: 47.79 MiB`，
  而可达对象合计只有约 4 MiB —— pack 里混着大量**不可达历史**（早期 `git add -A` 留下的悬空对象）。
  执行 `git gc --prune=now` 后：**pack 47.79 MiB → 2.87 MiB，对象 12146 → 424**，
  `git fsck` 无 error/missing，HEAD 未变且与 `origin/main` 一致、提交数仍为 24。
  **结论：以后遇到"可达文件很少但 pack 很大"，先用 `git rev-list --objects --all` 对比最大可达对象，
  确认是悬空对象后直接 `git gc --prune=now` 即可**（推送本来只传可达对象，所以清理纯属本地瘦身）。
- 注意：仓库根目录的 `PROJECT_MEMORY.md` 是 dsh-memoir 维护的记忆文件，**受版本控制**，记忆更新后需要一并提交再推送。
