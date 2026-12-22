#!/usr/bin/env node
/**
 * 构建 Windows 资源管理器缩略图扩展，并把 DLL 复制到一个**打包能引用的固定位置**。
 *
 * 为什么需要这一步：扩展是一个独立的 Rust crate（`src-tauri/crates/model-thumb-shell`），
 * 它不在主程序的依赖树里（主程序只是通过注册表 + 缓存目录与它协作），
 * 因此 `cargo build` 主程序**不会**产出这个 DLL。而安装器需要把 DLL 一起打进去，
 * 于是这里显式构建一次并复制到 `src-tauri/resources/`（打包配置引用那个路径）。
 *
 * 非 Windows 平台直接跳过：这个扩展在 Linux/macOS 上没有意义，
 * 让 `pnpm build` 在那些平台因为缺 MSVC 工具链而失败是不可接受的。
 */

import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const crateDir = join(root, 'src-tauri', 'crates', 'model-thumb-shell')
const targetDir = join(crateDir, 'target', 'release')
const dllName = 'model_thumb_shell.dll'
const resourcesDir = join(root, 'src-tauri', 'resources')
const destination = join(resourcesDir, dllName)

if (process.platform !== 'win32') {
  console.log('[build-thumbnail-shell] 非 Windows 平台，跳过缩略图扩展构建')
  process.exit(0)
}

if (!existsSync(crateDir)) {
  // 不当作错误：某些裁剪过的工作区可能没有这个 crate，主程序功能不受影响
  console.log(`[build-thumbnail-shell] 未找到 ${crateDir}，跳过`)
  process.exit(0)
}

console.log('[build-thumbnail-shell] 构建缩略图扩展（release）…')
const result = spawnSync('cargo', ['build', '--release', '--manifest-path', join(crateDir, 'Cargo.toml')], {
  stdio: 'inherit',
  // Windows 上 cargo 是 .exe，Node 需要 shell 才能找到它（PATHEXT 不参与 spawn 解析）
  shell: process.platform === 'win32',
})

if (result.status !== 0) {
  console.error('[build-thumbnail-shell] 构建失败：资源管理器缩略图将不可用（主程序不受影响）')
  process.exit(result.status ?? 1)
}

const builtDll = join(targetDir, dllName)
if (!existsSync(builtDll)) {
  console.error(`[build-thumbnail-shell] 构建成功但没找到 ${builtDll}`)
  process.exit(1)
}

mkdirSync(resourcesDir, { recursive: true })
copyFileSync(builtDll, destination)

const sizeKb = Math.round(statSync(destination).size / 1024)
console.log(`[build-thumbnail-shell] 已复制到 src-tauri/resources/${dllName}（${sizeKb} KB）`)
