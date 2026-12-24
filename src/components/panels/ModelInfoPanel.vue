<template>
  <div class="info-panel">
    <el-descriptions title="文件" :column="1" size="small" border>
      <el-descriptions-item label="文件名">
        {{ model.fileName || '—' }}
      </el-descriptions-item>
      <el-descriptions-item label="格式">{{ formatLabel }}</el-descriptions-item>
      <el-descriptions-item label="大小">{{ sizeText }}</el-descriptions-item>
      <el-descriptions-item :label="sourceLabel">{{ model.filePath || '—' }}</el-descriptions-item>
    </el-descriptions>

    <el-descriptions title="模型统计" :column="2" size="small" border class="info-panel__section">
      <el-descriptions-item label="网格">{{ stats.meshCount }}</el-descriptions-item>
      <el-descriptions-item label="三角面">{{ triangleText }}</el-descriptions-item>
      <el-descriptions-item label="顶点">{{ vertexText }}</el-descriptions-item>
      <el-descriptions-item label="材质/贴图">
        {{ stats.materialCount }} / {{ stats.textureCount }}
      </el-descriptions-item>
      <el-descriptions-item label="点/线">
        {{ stats.pointCount }} / {{ stats.lineCount }}
      </el-descriptions-item>
      <el-descriptions-item label="骨骼蒙皮">{{ stats.hasSkin ? '有' : '无' }}</el-descriptions-item>
      <el-descriptions-item label="骨骼数">{{ stats.boneCount }}</el-descriptions-item>
    </el-descriptions>

    <el-alert
      v-for="warning in model.warnings"
      :key="warning"
      class="info-panel__alert"
      type="warning"
      :title="warning"
      :closable="false"
      show-icon
    />

    <el-alert
      v-if="model.status === 'error'"
      class="info-panel__alert"
      type="error"
      :title="model.errorMessage"
      :closable="false"
      show-icon
    />

    <el-alert
      v-if="model.missingResources.length"
      class="info-panel__alert"
      type="error"
      :closable="false"
      show-icon
      :title="`有 ${model.missingResources.length} 个外部资源加载失败`"
    >
      <ul class="info-panel__list">
        <li v-for="resource in model.missingResources" :key="resource">{{ resource }}</li>
      </ul>
      <!--
        一步重试（设计文档 §8 #3）：最常见的失败原因就是打开时选了「仅文件本身」，
        于是同目录/子目录里的 .mtl、.bin、贴图全在授权范围之外。
        给一个按钮把目录补上并重开，比让用户自己去设置页猜要授权哪个目录好得多。
      -->
      <el-button
        v-if="canRetry"
        class="info-panel__retry"
        type="primary"
        size="small"
        :loading="retrying"
        @click="onRetryMissing"
      >
        授权所在目录并重试
      </el-button>
      <p v-else-if="!pathAccess" class="info-panel__retry-hint">
        Web 预览无法按目录授权：请一次全选模型与它的贴图 / .bin / .mtl 文件后重新打开
      </p>
    </el-alert>

    <el-divider content-position="left">尺寸与单位</el-divider>

    <el-form label-width="76px" label-position="left" size="small">
      <el-form-item label="边界框">
        <el-switch
          :model-value="display.showBoundingBox"
          @update:model-value="display.update('showBoundingBox', $event)"
        />
        <span class="info-panel__hint">在视图里显示包围盒与长宽高标注（快捷键 B）</span>
      </el-form-item>

      <el-form-item label="骨架显示">
        <el-switch
          :model-value="display.showBones"
          :disabled="!stats.boneCount"
          @update:model-value="display.update('showBones', $event)"
        />
        <span class="info-panel__hint">
          把骨骼画成连线与关节标记；只有骨骼没有网格的模型会自动打开
        </span>
      </el-form-item>

      <el-form-item label="模型单位">
        <el-select
          :model-value="display.sourceUnit"
          style="width: 100%"
          @update:model-value="display.update('sourceUnit', $event)"
        >
          <el-option v-for="unit in LENGTH_UNITS" :key="unit.id" :label="unit.label" :value="unit.id" />
        </el-select>
      </el-form-item>

      <el-form-item label="显示单位">
        <el-select
          :model-value="display.displayUnit"
          :disabled="display.sourceUnit === 'raw'"
          style="width: 100%"
          @update:model-value="display.update('displayUnit', $event)"
        >
          <el-option
            v-for="unitId in DISPLAY_UNIT_IDS"
            :key="unitId"
            :label="unitId === 'auto' ? '自动（按数值挑）' : unitId"
            :value="unitId"
          />
        </el-select>
      </el-form-item>
    </el-form>

    <p v-if="display.sourceUnit === 'raw'" class="info-panel__hint info-panel__hint--block">
      三维格式大多不带单位信息，默认按文件里的原始数值显示。知道模型单位时（例如 STL 通常是毫米）
      可在上面声明，尺寸会换算成易读单位。
    </p>

    <el-descriptions v-if="dimensions.length" :column="1" size="small" border>
      <el-descriptions-item v-for="dimension in dimensions" :key="dimension.axis" :label="dimension.name">
        {{ dimension.text }}
      </el-descriptions-item>
      <el-descriptions-item label="最小角">
        <span class="info-panel__mono">{{ corner.min }}</span>
      </el-descriptions-item>
      <el-descriptions-item label="最大角">
        <span class="info-panel__mono">{{ corner.max }}</span>
      </el-descriptions-item>
    </el-descriptions>
    <p v-else class="info-panel__hint info-panel__hint--block">
      加载模型后在这里显示外部尺寸；勾选「边界框」可在 3D 视图中看到标注。
    </p>

    <p class="info-panel__note">
      含动画的模型会在视口底部出现动画控制条（片段选择 / 播放 / 时间轴 / 倍速 / 循环）。
    </p>
  </div>
</template>

<script setup>
import { Box3, Vector3 } from 'three'
import { computed, ref } from 'vue'

import { resolveFormatById } from '../../constants/formats.js'
import { canRetryMissingResources } from '../../core/missingResources.js'
import { describeCorner, describeDimensions } from '../../core/three/boundingBox.js'
import { emptyStats } from '../../core/three/stats.js'
import { DISPLAY_UNIT_IDS, LENGTH_UNITS } from '../../core/three/units.js'
import { capabilities, isTauri } from '../../platform/index.js'
import { useDisplayStore } from '../../stores/displayStore.js'
import { useModelStore } from '../../stores/modelStore.js'
import { formatBytes, formatCount } from '../../utils/format.js'

const model = useModelStore()
const display = useDisplayStore()

/**
 * 重试交给上层编排（`useModelOpen.retryMissingResources`）：
 * 面板只负责"要不要显示按钮"，不持有打开流程 ——
 * 否则这里就得再拼一遍授权、加载、统计、提示的完整链路，与 Viewer 里那份重复。
 */
const emit = defineEmits(['retry-missing'])

const stats = computed(() => model.stats ?? emptyStats())
// Web 端拿不到绝对路径，只有「文件名::大小」的合成标识，标签需相应调整
const sourceLabel = computed(() => (isTauri ? '路径' : '标识'))

/* ----------------------- 缺失外部资源的一步重试（§8 #3） ----------------------- */
/** 进行中的状态由上层回传（`retrying` prop），避免两处各存一份真相 */
const props = defineProps({
  retrying: { type: Boolean, default: false },
})

const pathAccess = computed(() => capabilities.pathAccess)

const canRetry = computed(() =>
  canRetryMissingResources({
    pathAccess: pathAccess.value,
    filePath: model.filePath,
    missingCount: model.missingResources.length,
    busy: props.retrying,
  }),
)

function onRetryMissing() {
  emit('retry-missing')
}

const unitOptions = computed(() => ({
  sourceUnit: display.sourceUnit,
  displayUnit: display.displayUnit,
}))
/** store 里存的是纯数字快照，这里临时拼一个 Box3 复用已验证的格式化函数 */
const boundsBox = computed(() => {
  const snapshot = model.bounds
  if (!snapshot) return null
  return new Box3(
    new Vector3(snapshot.min.x, snapshot.min.y, snapshot.min.z),
    new Vector3(snapshot.max.x, snapshot.max.y, snapshot.max.z),
  )
})
const dimensions = computed(() =>
  boundsBox.value ? describeDimensions(boundsBox.value, unitOptions.value) : [],
)
const corner = computed(() =>
  boundsBox.value ? describeCorner(boundsBox.value, unitOptions.value) : { min: '—', max: '—' },
)
const formatLabel = computed(() => {
  const format = resolveFormatById(model.formatId)
  return format ? `${format.label}（.${format.id}）` : '—'
})
const sizeText = computed(() => formatBytes(model.sizeBytes))
const triangleText = computed(() => formatCount(stats.value.triangleCount))
const vertexText = computed(() => formatCount(stats.value.vertexCount))
</script>

<style scoped>
.info-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 12px;
  /* 双保险，确保这个面板**自己**能滚动，不依赖祖先的高度链：
     1) height:100% —— 祖先高度链完整时精确填满标签页内容区；
     2) max-height 由视口推导（顶栏 52 + 状态栏 30 + 标签页头约 48），
        任何一层祖先高度退化成 auto 时，面板仍能拿到确定高度，
        overflow-y 才会生效（否则百分比高度静默退化、内容被裁掉够不到）。 */
  overflow-y: auto;
  height: 100%;
  max-height: calc(100vh - 130px);
}

/*
 * 子项一律不参与收缩：面板是固定高度的 flex 列容器，若子项可被压缩，
 * flex 会把它们挤到低于内容高度；而 el-alert 自带 overflow:hidden，
 * 被挤掉的部分会**静默裁切、既看不到也滚不到**（与光照页光源卡片同因）。
 * 约定：子项永远保持自然高度，溢出全部交给面板这一个滚动容器。
 */
.info-panel > * {
  flex-shrink: 0;
}

.info-panel__section {
  margin-top: 4px;
}

.info-panel__alert {
  margin: 0;
}

.info-panel__list {
  margin: 4px 0 0;
  padding-left: 16px;
  font-size: 12px;
  word-break: break-all;
}

.info-panel__retry {
  margin-top: 8px;
}

.info-panel__retry-hint {
  margin: 8px 0 0;
  font-size: 12px;
  line-height: 1.6;
}

.info-panel__note {
  margin: 0;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.info-panel__hint {
  margin-left: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.info-panel__hint--block {
  margin: 0;
  line-height: 1.6;
}

.info-panel__mono {
  font-family: ui-monospace, Consolas, monospace;
  font-size: 12px;
}
</style>
