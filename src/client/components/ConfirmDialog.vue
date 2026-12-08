<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title: string
    message: string
    confirmText?: string
    confirmColor?: string
    loading?: boolean
  }>(),
  {
    confirmText: '删除',
    confirmColor: 'error',
    loading: false,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: []
}>()

function update(value: boolean): void {
  emit('update:modelValue', value)
}

/** Element Plus 的按钮类型只认语义名，这里把旧的颜色名映射过去。 */
function buttonType(): 'danger' | 'primary' | 'warning' {
  if (props.confirmColor === 'error' || props.confirmColor === 'danger') {
    return 'danger'
  }
  if (props.confirmColor === 'warning') {
    return 'warning'
  }
  return 'primary'
}
</script>

<template>
  <el-dialog
    :model-value="props.modelValue"
    :title="props.title"
    width="440px"
    :close-on-click-modal="!props.loading"
    :close-on-press-escape="!props.loading"
    :show-close="!props.loading"
    align-center
    data-testid="confirm-dialog"
    @update:model-value="update"
  >
    <p class="confirm-message">{{ props.message }}</p>
    <template #footer>
      <el-button :disabled="props.loading" @click="update(false)">取消</el-button>
      <el-button
        :type="buttonType()"
        :loading="props.loading"
        data-testid="confirm-submit"
        @click="emit('confirm')"
      >
        {{ props.confirmText }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.confirm-message {
  font-size: 14px;
  line-height: 1.7;
  color: var(--text-2);
}
</style>
