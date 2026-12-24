<template>
  <el-card shadow="never" class="changelog">
    <template #header>
      <div class="changelog__header">
        <span>更新日志</span>
        <el-tag size="small" type="info" effect="plain">当前 v{{ currentVersion }}</el-tag>
      </div>
    </template>

    <!--
      默认折叠：更新日志是"偶尔想看一眼"的内容，展开会把关于页推得很长。
      折叠标题直接显示"有 N 个版本比当前运行版本更新"，用户不展开也知道自己落后了。
    -->
    <el-collapse :model-value="expanded" @update:model-value="onToggle">
      <el-collapse-item name="log">
        <template #title>
          <div class="changelog__title">
            <span>查看各版本变化</span>
            <el-tag v-if="newerCount" size="small" type="success" effect="dark">
              有 {{ newerCount }} 个更新版本
            </el-tag>
            <span v-else class="changelog__hint">已是最新</span>
          </div>
        </template>

        <div v-for="entry in CHANGELOG" :key="entry.version ?? 'unreleased'" class="changelog__entry">
          <div class="changelog__entry-head">
            <span class="changelog__version">{{ entry.unreleased ? '未发布' : `v${entry.version}` }}</span>
            <span v-if="entry.date" class="changelog__date">{{ entry.date }}</span>
            <el-tag v-if="entry.unreleased" size="small" type="info" effect="plain">
              开发中
            </el-tag>
            <el-tag
              v-else-if="isNewerVersion(entry.version, currentVersion)"
              size="small"
              type="success"
            >
              未使用
            </el-tag>
            <el-tag v-else-if="entry.version === currentVersion" size="small" effect="plain">
              当前版本
            </el-tag>
          </div>

          <p v-if="entry.highlight" class="changelog__highlight">{{ entry.highlight }}</p>

          <div v-for="group in describeChangelogGroups(entry)" :key="group.id" class="changelog__group">
            <el-tag size="small" :type="group.type" effect="plain">{{ group.label }}</el-tag>
            <ul class="changelog__list">
              <li v-for="item in group.items" :key="item">{{ item }}</li>
            </ul>
          </div>

          <div v-if="entry.notes?.length" class="changelog__notes">
            <p v-for="note in entry.notes" :key="note" class="changelog__note">{{ note }}</p>
          </div>
        </div>
      </el-collapse-item>
    </el-collapse>
  </el-card>
</template>

<script setup>
import { computed, ref } from 'vue'

import {
  CHANGELOG,
  describeChangelogGroups,
  isNewerVersion,
} from '../../constants/changelog.js'

const props = defineProps({
  /** 当前运行版本（由 vite 构建期注入，见 Settings.vue） */
  currentVersion: { type: String, default: '' },
})

const expanded = ref([])

/**
 * 比当前运行版本更新的条目数：用于折叠标题上的一眼提示。
 * 跳过「未发布」条目 —— 它还没有版本号，也不该算作"你可以升级到的新版本"。
 */
const newerCount = computed(
  () =>
    CHANGELOG.filter(
      (entry) => !entry.unreleased && isNewerVersion(entry.version, props.currentVersion),
    ).length,
)

function onToggle(value) {
  // el-collapse 单选场景给的是字符串，多选给数组，两种都归一成数组
  expanded.value = Array.isArray(value) ? value : value ? [value] : []
}
</script>

<style scoped>
.changelog__header {
  display: flex;
  align-items: center;
  gap: 8px;
}

.changelog__title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.changelog__hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.changelog__entry {
  padding: 10px 0;
  border-top: 1px solid var(--el-border-color-lighter);
}

.changelog__entry:first-child {
  border-top: none;
  padding-top: 0;
}

.changelog__entry-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.changelog__version {
  font-size: 14px;
  font-weight: 600;
}

.changelog__date {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.changelog__highlight {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.changelog__group {
  margin-top: 8px;
}

.changelog__list {
  margin: 4px 0 0;
  padding-left: 18px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--el-text-color-regular);
}

.changelog__notes {
  margin-top: 8px;
}

.changelog__note {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--el-text-color-secondary);
}
</style>
