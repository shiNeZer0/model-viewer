// 把 three 自带的 Draco / Basis(KTX2) 解码器复制到 public/，
// 供 DRACOLoader('/draco/') 与 KTX2Loader('/basis/') 以 URL 方式加载（完全离线）。
// 仅用 Node 自带 fs 实现，跨平台，且不引入额外构建插件。
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const threeLibsDir = join(projectRoot, 'node_modules', 'three', 'examples', 'jsm', 'libs')

/*
 * 只复制运行时会真正请求的那几个文件，**不用 `cp -r` 整个目录**。
 *
 * 理由：three 的 libs/draco 下还有一份 `gltf/` 子目录（500 KB 的 draco_decoder.js +
 * 188 KB wasm + 57 KB wrapper），它只服务于 DRACOLoader 导出的 `DRACO_GLTF_CONFIG`
 * 常量 —— 本项目从不使用该 export，运行时代码只按 setDecoderPath('draco/') 取文件。
 * 整目录复制会让这 745 KB 白进安装包。
 *
 * 注意：文件名被 three 的加载器写死，不能改名。
 *   DRACOLoader: draco_wasm_wrapper.js / draco_decoder.wasm，JS 回退时还需 draco_decoder.js
 *   KTX2Loader:  basis_transcoder.js / basis_transcoder.wasm
 */
const jobs = [
  {
    // 目标目录名被运行时代码写死（/draco/ 与 /basis/），不要随意改名
    to: join(projectRoot, 'public', 'draco'),
    // three libs 下对应的子目录名
    from: 'draco',
    files: ['draco_wasm_wrapper.js', 'draco_decoder.wasm', 'draco_decoder.js', 'README.md'],
  },
  {
    to: join(projectRoot, 'public', 'basis'),
    from: 'basis',
    files: ['basis_transcoder.js', 'basis_transcoder.wasm'],
  },
]

async function main() {
  if (!existsSync(threeLibsDir)) {
    console.error(`[copy-decoders] 未找到 ${threeLibsDir}，请先安装依赖（pnpm install）`)
    process.exitCode = 1
    return
  }

  for (const { to, from, files } of jobs) {
    // 先删后拷，保证 public/ 下的产物与当前 three 版本一致（也顺手清掉旧的 gltf/ 残留）
    await rm(to, { recursive: true, force: true })
    await mkdir(to, { recursive: true })

    const copied = []
    for (const name of files) {
      const source = join(threeLibsDir, from, name)
      if (!existsSync(source)) {
        // 缺文件必须让构建失败：静默跳过会导致"模型能开、Draco 压缩的打不开"这种难查的运行时故障
        console.error(`[copy-decoders] 缺少 ${source}`)
        process.exitCode = 1
        return
      }
      await cp(source, join(to, name))
      copied.push(name)
    }
    console.log(`[copy-decoders] -> ${to}（${copied.length} 个文件: ${copied.join(', ')}）`)
  }
}

await main()
