/**
 * 更新日志的守卫测试。
 *
 * 存在的理由：更新日志天然是"两份内容"——仓库里的 `CHANGELOG.md` 面向 GitHub，
 * `src/constants/changelog.js` 面向应用内展示。这类重复最容易出现的失效方式不是报错，
 * 而是**静默分叉**：发版时只改了其中一份，于是用户看到的与应用内展示的不一致，
 * 而且没有任何地方会报警。
 *
 * 这里把"两份必须一致"变成可断言的失败：比对版本号序列、每版本的条目数量。
 * 只比对数量而不比对文案全等，是为了允许两边措辞略有差异（Markdown 有列表符号、
 * 应用内是纯文本），同时仍然能抓住"漏了一整条"这类真正的疏漏。
 */

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import {
  CHANGELOG,
  CHANGELOG_GROUPS,
  LATEST_CHANGELOG_VERSION,
  describeChangelogGroups,
  isNewerVersion,
} from './changelog.js'

const MARKDOWN = readFileSync(fileURLToPath(new URL('../../CHANGELOG.md', import.meta.url)), 'utf8')
const PACKAGE_VERSION = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8'),
).version

/** Markdown 里出现的版本标题，如 `## [1.2.0] - 2026-12-24` → `1.2.0`（「未发布」不计） */
function markdownVersions(source) {
  return [...source.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((match) => match[1])
}

/**
 * 取 Markdown 中某个版本段落的文本（到下一个 `## [` 标题为止）。
 *
 * 用「先按标题切分再挑」而不是一条惰性量词正则：后者在"后面没有更多标题"时
 * 很容易把结束条件写错（本测试的第一版就因此拿到空段落）。
 */
function markdownSection(source, version) {
  const lines = source.split(/\r?\n/)
  const startIndex = lines.findIndex((line) => line.startsWith(`## [${version}]`))
  if (startIndex < 0) return ''

  const rest = lines.slice(startIndex + 1)
  const endIndex = rest.findIndex((line) => /^## \[/.test(line))
  return (endIndex < 0 ? rest : rest.slice(0, endIndex)).join('\n')
}

/**
 * 统计某个版本段里**只属于新增/改进/修复**的列表项数量。
 *
 * 刻意排除「### 说明」段：它对应应用内数据里的 `notes`（发版附带的使用提示），
 * 不是变更条目。把提示也算进条目数会让两边永远差几条，守卫就失去意义了。
 */
function markdownItemCount(section) {
  const GROUP_TITLES = new Set(['### 新增', '### 改进', '### 修复'])
  let counting = false
  let count = 0

  for (const line of section.split(/\r?\n/)) {
    if (/^### /.test(line)) {
      counting = GROUP_TITLES.has(line.trim())
      continue
    }
    if (counting && line.startsWith('- ')) count += 1
  }
  return count
}

describe('CHANGELOG 数据结构', () => {
  it('版本号按从新到旧排列，已发布条目都有版本与日期', () => {
    expect(CHANGELOG.length).toBeGreaterThan(0)
    for (const entry of CHANGELOG) {
      // 「未发布」条目不写版本号与日期：它还没有对应的发行版本
      if (entry.unreleased) continue
      expect(entry.version).toMatch(/^\d+\.\d+\.\d+$/)
      expect(entry.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }

    // 严格降序：排错顺序会让界面把旧版本标成"更新"（未发布条目恒在最前，跳过）
    const released = CHANGELOG.filter((entry) => !entry.unreleased)
    for (let index = 1; index < released.length; index += 1) {
      expect(isNewerVersion(released[index - 1].version, released[index].version)).toBe(true)
    }
  })

  it('「未发布」条目最多一条且必须在最前（否则发版时容易漏改）', () => {
    const unreleasedIndices = CHANGELOG.map((entry, index) => (entry.unreleased ? index : -1)).filter(
      (index) => index >= 0,
    )
    expect(unreleasedIndices.length).toBeLessThanOrEqual(1)
    if (unreleasedIndices.length) expect(unreleasedIndices[0]).toBe(0)
  })

  it('只使用约定内的分类，且分类下确有条目', () => {
    const allowed = new Set(CHANGELOG_GROUPS.map((group) => group.id))
    for (const entry of CHANGELOG) {
      const keys = Object.keys(entry.groups ?? {})
      expect(keys.length).toBeGreaterThan(0)
      for (const key of keys) {
        expect(allowed.has(key)).toBe(true)
        expect(Array.isArray(entry.groups[key])).toBe(true)
        expect(entry.groups[key].length).toBeGreaterThan(0)
      }
    }
  })

  it('最新**已发布**版本与 package.json 一致（未发布段的累积不应影响这条）', () => {
    expect(LATEST_CHANGELOG_VERSION).toBe(PACKAGE_VERSION)
  })
})

describe('CHANGELOG.md 与应用内数据保持一致', () => {
  it('已发布版本序列完全相同', () => {
    const appVersions = CHANGELOG.filter((entry) => !entry.unreleased).map((entry) => entry.version)
    expect(markdownVersions(MARKDOWN)).toEqual(appVersions)
  })

  it('每个版本的条目数量与 Markdown 一致（防止只改一份而静默分叉）', () => {
    for (const entry of CHANGELOG.filter((item) => !item.unreleased)) {
      const section = markdownSection(MARKDOWN, entry.version)
      expect(section, `CHANGELOG.md 缺少 ${entry.version} 的段落`).not.toBe('')

      const appCount = Object.values(entry.groups).reduce((total, list) => total + list.length, 0)
      expect(
        markdownItemCount(section),
        `${entry.version} 的条目数量不一致：CHANGELOG.md 与 changelog.js`,
      ).toBe(appCount)
    }
  })

  it('「未发布」段两边一致（否则未发版的改动会悄悄漏进发布说明）', () => {
    const unreleased = CHANGELOG.find((entry) => entry.unreleased)
    if (!unreleased) return

    const section = markdownSection(MARKDOWN, '未发布')
    expect(section, 'CHANGELOG.md 缺少 [未发布] 段落').not.toBe('')

    const appCount = Object.values(unreleased.groups).reduce(
      (total, list) => total + list.length,
      0,
    )
    expect(markdownItemCount(section), '[未发布] 的条目数量不一致').toBe(appCount)
  })
})

describe('describeChangelogGroups', () => {
  it('按固定顺序返回非空分类，空分类被过滤', () => {
    const groups = describeChangelogGroups({
      groups: { fixed: ['修了一个问题'], added: ['加了一个功能'] },
    })
    expect(groups.map((group) => group.id)).toEqual(['added', 'fixed'])
    expect(groups[0]).toMatchObject({ label: '新增', type: 'success' })
  })

  it('缺字段时返回空数组，不抛错', () => {
    expect(describeChangelogGroups(null)).toEqual([])
    expect(describeChangelogGroups({})).toEqual([])
    expect(describeChangelogGroups({ groups: { added: [] } })).toEqual([])
  })
})

describe('isNewerVersion', () => {
  it('按数字比较而不按字符串比较', () => {
    // 字符串比较会把 "1.10.0" 判成小于 "1.9.0"
    expect(isNewerVersion('1.10.0', '1.9.0')).toBe(true)
    expect(isNewerVersion('1.9.0', '1.10.0')).toBe(false)
  })

  it('相同版本不算更新', () => {
    expect(isNewerVersion('1.2.0', '1.2.0')).toBe(false)
  })

  it('补位到相同段数后再比较', () => {
    expect(isNewerVersion('1.2', '1.1.9')).toBe(true)
    expect(isNewerVersion('2', '1.99.99')).toBe(true)
  })

  it('非法输入不抛错，按 0 处理', () => {
    expect(isNewerVersion('abc', '1.0.0')).toBe(false)
    expect(isNewerVersion('1.0.0', '')).toBe(true)
  })
})
